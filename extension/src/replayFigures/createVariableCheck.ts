import {
  BASH_SHELL_SCOPE_NAME,
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  REDACTION_MASK,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
} from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { functionBodiesOf } from '../utils/functionBodiesOf'
import { lineStartsOf } from '../utils/maskedSource'
import { rootsOf, type FrameVariable } from '../utils/snapshotPaths'
import { sourceTokensOf } from '../utils/sourceTokens'
import { textRegionsOf } from '../utils/textRegionsOf'

import { isBoundAroundBoth } from './isBoundAroundBoth'
import { isInOneFunction, type ReadSource } from './isInOneFunction'
import type { RecordedStop } from './recordedStops'

/** Where the variable a path begins with is bound at a stop. */
type Home =
  /** `function`: in the function itself or around it, where a name means one variable wherever the function stops. `block`: in a part of the function, of which another part can hold a variable of the same name. */
  | { kind: 'function' | 'block'; scope: string }
  /** In one of the blocks around the stop or outside them: their variables were not all recorded. */
  | { kind: 'untold' }

/** The name a debugger gives a function that has none: `<anonymous>` for JavaScript, also behind an object's name, `{{closure}}` for Rust. */
const NO_NAME = /^$|(?:^|[.\s<(])anonymous(?:$|[\s>)])|\{\{closure\}\}/
/** The languages whose debugger, LLDB, lists the variables of every open block in one scope. */
const LLDB_SOURCE = /\.(?:rs|swift)$/i
/** PHP has no blocks: every variable belongs to its function. */
const PHP_SOURCE = /\.php$/i
/** What a JavaScript debugger adds to the name of a scope for its function: `: poll` in `Block: poll`. */
const SCOPE_OF_FUNCTION = /: .*$/s

/** Says whether two stops stand at the same place of a file. @example isOnePlace(stopAt(9, 5), stopAt(9, 5)) // => true */
const isOnePlace = (above: RecordedStop, here: RecordedStop): boolean =>
  above.line === here.line && above.column === here.column
/**
 * Says whether two stops prove to stand in one function of one running program; the page and the worker of a Chrome extension can both run a function, each with variables of its own.
 * Called by {@link createVariableCheck}. Two functions without a name in one file cannot be told apart, nor can two whose names are masked, so only the same place proves theirs.
 * @example isOneFunction(stopIn('poll', 'src/poll.ts', 9), stopIn('poll', 'src/poll.ts', 12)) // => true
 * @example isOneFunction(stopIn('<anonymous>', 'src/poll.ts', 9), stopIn('<anonymous>', 'src/poll.ts', 12)) // => false
 */
const isOneFunction = (above: RecordedStop, here: RecordedStop): boolean =>
  above.context === here.context &&
  above.functionName === here.functionName &&
  above.path === here.path &&
  (isOnePlace(above, here) ||
    !(
      NO_NAME.test(here.functionName) ||
      here.functionName.includes(REDACTION_MASK)
    ))

/** Gives the scopes of the stopped frame, innermost first. @example scopesOf(stop.snapshot).map(({ name }) => name) // => ['Block: poll', 'Local: poll', 'Global'] */
const scopesOf = ({ frames }: ReplayDebugSnapshot) => frames[0]?.scopes ?? []
/**
 * Counts the scopes of blocks a JavaScript stop stands in: those before the scope of the function itself. The scopes of one function carry its name, and so tell themselves from those around it, of which a test runner's can be blocks too.
 * Called by {@link javaScriptHomeOf}.
 * @example blockCountOf(snapshot) // => 2 for ['Block: poll', 'Block: poll', 'Local: poll', 'Block', 'Global']
 */
function blockCountOf(snapshot: ReplayDebugSnapshot): number {
  const scopes = scopesOf(snapshot)
  const functionOf = (name = ''): string | undefined =>
    SCOPE_OF_FUNCTION.exec(name)?.[0]
  const own = functionOf(scopes[0]?.name)
  const end = scopes.findIndex(
    ({ name, unavailable }) =>
      functionOf(name) !== own ||
      (own === undefined && unavailable === REPLAY_SCOPE_NOT_CAPTURED_TEXT),
  )
  const count = end === -1 ? scopes.length : end
  // Bun names the function's own scope as it names a closure, so only blocks stand before it.
  return snapshot.limitations.includes(BUN_SCOPES_NOT_SAVED_LIMITATION)
    ? count
    : Math.max(0, count - 1)
}
/** Finds where a variable of a JavaScript stop is bound. Called by {@link homeOf}. @param root - The recorded variable, where the recording holds it. @example javaScriptHomeOf(stop, undefined) // => { kind: 'function', scope: '' } for a name that no block around the stop holds */
function javaScriptHomeOf(
  { snapshot }: RecordedStop,
  root: FrameVariable | undefined,
): Home {
  // More scopes than Codebook records: the function's own one can be among the rest.
  if (snapshot.frames[0]?.unavailable !== undefined) return { kind: 'untold' }
  const scopes = scopesOf(snapshot)
  const blocks = scopes.slice(0, blockCountOf(snapshot))
  // A block that was not recorded whole can hold a variable of the name, also in front of one that was found further out.
  const isTold = blocks
    .slice(0, root?.scopeIndex)
    .every(
      ({ unavailable, variables }) =>
        unavailable === undefined &&
        variables.every(
          (index) => !snapshot.variables[index]?.name.includes(REDACTION_MASK),
        ),
    )
  if (!isTold) return { kind: 'untold' }
  const block = root && blocks[root.scopeIndex]
  // Counted from the outside, so that a block inside it does not move its place.
  return block
    ? {
        kind: 'block',
        scope: `${scopes.length - root.scopeIndex} ${block.name}`,
      }
    : { kind: 'function', scope: '' }
}
/**
 * Finds where the variable a path begins with is bound at a stop, by the scopes the recording names.
 * Called by {@link createVariableCheck}.
 * @returns `undefined` for a Bash, PHP, Rust or Swift stop whose scopes do not hold the variable: there a name alone does not say which one it is.
 * @example homeOf(stop, 'i') // => { kind: 'block', scope: '3 Block: poll' }
 */
function homeOf(stop: RecordedStop, path: string): Home | undefined {
  const roots = rootsOf(stop.snapshot, path)
  const [root] = roots
  if (LLDB_SOURCE.test(stop.path))
    return (
      root && {
        kind: 'block',
        // Names that stand twice carry their lines, which tell one list of variables from another.
        scope: roots.map(({ variable }) => variable.name).join(', '),
      }
    )
  // Which part of the Variables view a name stands in says nothing: one the article asks for stands apart from the other locals.
  if (PHP_SOURCE.test(stop.path)) return root && { kind: 'function', scope: '' }
  const isBash = scopesOf(stop.snapshot).some(
    ({ name }) => name === BASH_SHELL_SCOPE_NAME,
  )
  // Bash has no blocks: a variable is a local of the function or stands outside it, as its scope says.
  if (isBash) return root && { kind: 'function', scope: root.scope }
  return javaScriptHomeOf(stop, root)
}
/** Says whether the scopes prove two variables: both are told, and they differ. Called by {@link createVariableCheck}. @example isApart({ kind: 'function', scope: '' }, { kind: 'block', scope: '3 Block: poll' }) // => true */
const isApart = (one: Home | undefined, other: Home | undefined): boolean =>
  one !== undefined &&
  other !== undefined &&
  one.kind !== 'untold' &&
  other.kind !== 'untold' &&
  (one.kind !== other.kind || one.scope !== other.scope)

/** Cuts a source into its tokens without its comments, which blanks replace, so that each place stays where it is and a name follows the word that declares it, and reads what its braces open. Called by {@link createVariableCheck}. @example readCodeOf('let /* wide *\/ size', 'src/a.ts').tokens.kinds // => ['word', 'word'] */
function readCodeOf(source: string, path: string): ReadSource {
  const regions = textRegionsOf(source, path)
  const pieces: string[] = []
  let copiedUpTo = 0
  for (const { start, end, kind } of regions) {
    if (kind !== 'comment') continue
    pieces.push(
      source.slice(copiedUpTo, start),
      source.slice(start, end).replace(/[^\n]/g, ' '),
    )
    copiedUpTo = end
  }
  const text = [...pieces, source.slice(copiedUpTo)].join('')
  const tokens = sourceTokensOf(
    text,
    regions.filter(({ kind }) => kind !== 'comment'),
  )
  const code = { text, tokens, lineStarts: lineStartsOf(text) }
  return { ...code, braces: functionBodiesOf(code, path) }
}

/** Says whether two stops stand in the body of one function: LLDB names a function with what it stands in, and every other debugger gives two functions of one name the same name and scopes, so there the text decides. Called by {@link createVariableCheck}. @example isOneBody(source, stops[0], stops[1]) // => false for two nested functions `poll` */
const isOneBody = (
  source: ReadSource,
  above: RecordedStop,
  here: RecordedStop,
): boolean =>
  LLDB_SOURCE.test(here.path) || isInOneFunction(source, [above, here])

/** Says whether a path begins at two stops with one variable. */
export type VariableCheck = (
  above: RecordedStop,
  here: RecordedStop,
  path: string,
) => boolean
/**
 * Makes the check whether a path means the same variable at two stops; only then can its value have changed.
 *
 * Why: two blocks of a function, two functions, and the page and the worker of an extension can each have a variable of that name. The check uses what the recording holds: the program and the function a stop ran in, the scopes, and the executed text, which shows whether two stops stand in one block. Where none of it proves one variable the answer is no: a missing mark is true, a wrong one is not.
 * Called by {@link resolveTraceTable} and by {@link figureDraftOf}, once for all their stops, since it reads each source once.
 *
 * @returns The check; it takes the two stops, in any order, and the path as the record writes it.
 * @example
 * const isOneVariable = createVariableCheck()
 * isOneVariable(stops[0], stops[1], 'i') // => false for the `i` of two loops
 */
export function createVariableCheck(): VariableCheck {
  const sources = new Map<string, ReadSource>()
  /** Gives the text both stops ran in; none where it was not recorded, or is another one. */
  const sourceOfBoth = (
    above: RecordedStop,
    here: RecordedStop,
  ): ReadSource | undefined => {
    const text = here.sourceText
    if (text === undefined || above.sourceText !== text) return undefined
    const source = sources.get(text) ?? readCodeOf(text, here.path)
    sources.set(text, source)
    return source
  }
  const isBoundInText = (
    source: ReadSource,
    [above, here]: readonly [RecordedStop, RecordedStop],
    path: string,
    isSameScope: boolean,
  ): boolean =>
    isBoundAroundBoth(
      source,
      [above, here],
      rootsOf(here.snapshot, path)[0]?.variable.name ??
        path.replace(/[.[].*$/s, ''),
      // What LLDB lists twice carries its lines, so one name in both lists is no hidden one.
      { isSameScope, isJavaScript: !LLDB_SOURCE.test(here.path) },
    )
  return (above, here, path) => {
    if (!isOneFunction(above, here)) return false
    const homes = [homeOf(above, path), homeOf(here, path)] as const
    if (isApart(...homes)) return false
    if (isOnePlace(above, here)) return true
    const source = sourceOfBoth(above, here)
    if (homes.includes(undefined) || !source) return false
    if (!isOneBody(source, above, here)) return false
    if (homes.every((home) => home?.kind === 'function')) return true
    const isSameScope = homes.every((home) => home?.kind === 'block')
    return isBoundInText(source, [above, here], path, isSameScope)
  }
}
