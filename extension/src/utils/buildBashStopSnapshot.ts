import type { DebugProtocol } from '@vscode/debugprotocol'

import type { ShownBashVariable } from '../bashStopValues'
import { REPLAY_DEBUG_TEXT_LIMIT_CHARS } from '../constants'
import {
  type ReplayDebugSnapshot,
  replayDebugSnapshotSchema,
} from '../replayDebugSchemas'

import { callerFrameOf, shownText } from './buildRustStopSnapshot'
import { cutTextToLength } from './cutTextToLength'
import { recordedPath } from './recordedPath'
import { RecordedStopVariables } from './recordedStopVariables'

/** The snapshot's note when it holds calling functions. */
const CALLER_LOCALS_NOT_KEPT =
  'Values were recorded for the paused function only: Bash does not keep the variables of a calling function apart.'
const STACK_BELOW_NOT_RECORDED =
  'The stack below these frames was not recorded.'

/** `items[1]`: the array and the element's name in it. */
const ELEMENT_PATH = /^([^[]+)(\[.+)$/

/** A scope of the paused function as the editor shows it. */
type ShownScope = { name: string; variables: readonly ShownBashVariable[] }

/** Records the first elements of recorded arrays. */
function addElements(
  recorded: RecordedStopVariables,
  variables: readonly ShownBashVariable[],
): void {
  for (const variable of variables) {
    const { children } = variable
    recorded.addChildren(
      variable,
      children,
      (kept) => `${kept} of ${children.length} elements were recorded.`,
    )
  }
}

/** The variable or element the open scopes show under a declared path. */
function shownUnder(
  path: string,
  shown: readonly ShownBashVariable[],
): ShownBashVariable | undefined {
  const whole = shown.find(({ name }) => name === path)
  if (whole) return whole
  const [, array, element] = ELEMENT_PATH.exec(path) ?? []
  return shown
    .find(({ name }) => name === array)
    ?.children.find(({ name }) => name === element)
}

/**
 * Records what the article asks for, then what else stood open, as far as there is room.
 * What the article asks for is always kept: ten inspections with sixteen elements each take 170 of the 256 places, ten values take a third of the characters, and nothing else gets either before them.
 */
function recordScopes(
  open: readonly ShownScope[],
  declared: readonly ShownBashVariable[],
): {
  scopes: ReplayDebugSnapshot['frames'][number]['scopes']
  variables: ReplayDebugSnapshot['variables']
} {
  const shown = open.flatMap(({ variables }) => variables)
  const wanted = declared.map((variable) => ({
    variable,
    shown: shownUnder(variable.name, shown),
  }))
  const isElement = ({ name }: ShownBashVariable): boolean =>
    ELEMENT_PATH.test(name)
  // An element is recorded with its array when the array gets that far; until then its place is kept.
  const recorded = new RecordedStopVariables(
    wanted
      .filter(({ variable }) => isElement(variable))
      .map((one) => one.shown ?? one.variable),
  )
  const first = wanted
    .filter(({ variable }) => !isElement(variable))
    .map((one) => one.shown ?? one.variable)
  recorded.add(first)
  addElements(recorded, first)
  // Short scopes first: the long list of a script's variables must not take the place of its arguments and state.
  const byLength = open.toSorted(
    (left, right) => left.variables.length - right.variables.length,
  )
  for (const { variables } of byLength) recorded.add(variables)
  addElements(recorded, shown)
  // An element behind the recorded ones of its array, or of an array that found no place, stands by itself.
  const beside = wanted
    .filter((one) => !one.shown || !recorded.has(one.shown))
    .map(({ variable, shown: element }) =>
      element ? { ...element, name: variable.name } : variable,
    )
  recorded.release()
  recorded.add(beside)
  const scopes = open.map((scope) => recorded.scope(scope))
  if (beside.length > 0)
    scopes.push(recorded.scope({ name: 'Declared values', variables: beside }))
  return { scopes, variables: recorded.list }
}

/**
 * Builds the replay of a declared stop from what the paused shell already told.
 * Called by {@link readBashStop} while a history records the run.
 * @param input - The stack, the scopes as Codebook shows them, the cited text the line belongs to, and the hiders of private folders.
 * @returns A snapshot that passes {@link replayDebugSnapshotSchema}, or `undefined` without a frame; the stop is then stored without one.
 * @example buildBashStopSnapshot(input)?.frames[0]?.scopes.map(({ name }) => name) // => ['Locals', 'Arguments', 'Shell']
 */
export function buildBashStopSnapshot(input: {
  frames: readonly DebugProtocol.StackFrame[]
  /** Whether Bash named more frames below these. */
  moreFrames: boolean
  scopes: readonly ShownScope[]
  /** What the article asks for; recorded in any case, in a scope of its own when no recorded scope shows it. */
  declared: readonly ShownBashVariable[]
  source: { path: string; hash: string; text: string }
  /** The required facts without a value, each with why. */
  missing: ReadonlyArray<{ fact: string; why: string }>
  workspaceRoot: string
  hideRoots: (text: string) => string
  hidePathRoots: (text: string) => string
}): ReplayDebugSnapshot | undefined {
  const [top, ...callers] = input.frames
  if (!top) return undefined
  const { scopes, variables } = recordScopes(input.scopes, input.declared)
  const { path, hash, text } = input.source
  const snapshot = replayDebugSnapshotSchema.safeParse({
    version: 1,
    frames: [
      {
        name: shownText(top.name, input.hideRoots),
        line: top.line,
        column: 1,
        source: {
          text,
          hash,
          line: top.line,
          name: recordedPath(path, input.hidePathRoots),
        },
        scopes,
      },
      ...callers.map((frame) => callerFrameOf(frame, input)),
    ],
    variables,
    limitations: [
      ...(callers.length > 0 ? [CALLER_LOCALS_NOT_KEPT] : []),
      ...(input.moreFrames ? [STACK_BELOW_NOT_RECORDED] : []),
      ...input.missing.map(({ fact, why }) =>
        cutTextToLength(
          `Required fact ${fact} ${why}.`,
          REPLAY_DEBUG_TEXT_LIMIT_CHARS,
        ),
      ),
    ],
  })
  return snapshot.data
}
