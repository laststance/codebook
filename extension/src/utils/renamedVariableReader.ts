import type { Protocol } from 'devtools-protocol'
import { z } from 'zod'

import {
  mappedIdentifiersOf,
  type MappedIdentifier,
} from './mappedIdentifiersOf'
import { placesDeclaredAround } from './placesDeclaredAround'

/** The first name of an inspection path (`currentState` of `currentState.length`). */
const FIRST_NAME = /^[A-Za-z_$][\w$]*/

/** The part of a source map that says which variable stands for which name of the source. */
const namedMapSchema = z.object({
  names: z.array(z.string()),
  mappings: z.string(),
})

/** What the source map and the paused frame prove about an inspected name that the compiler gave another variable. */
export type RenamedVariable =
  /** The variable that stands for the name at this pause, with the rest of the path. */
  | { kind: 'renamed'; compiledPath: string }
  /** A variable was renamed from or to this name, and nothing proves which one the code at the pause means. */
  | { kind: 'uncertain' }

/** What {@link renamedVariableReader} reads: the script, its map and the paused frame. */
type PausedModule = {
  /** The text that ran. */
  script: string
  /** Its source map. */
  sourceMap: string
  /** The paused call frame. */
  frame: Pick<Protocol.Debugger.CallFrame, 'location' | 'scopeChain'>
  /** The paths the stop inspects. */
  paths: readonly string[]
  /** Asks the debugger for the own properties of a scope's object, which are its variables. */
  propertiesOf(
    objectId: string,
  ): Promise<Protocol.Runtime.GetPropertiesResponse>
}

/** One scope of the paused frame: the variables V8 lists in it, and whether it lists all of them. */
type FrameScope = { variables: ReadonlySet<string>; isComplete: boolean }

/** The scope types that hold the paused function's own variables, and end the scopes V8 lists whole. */
const FUNCTION_SCOPE_TYPES: readonly Protocol.Debugger.Scope['type'][] = [
  'local',
  'module',
  'script',
  'eval',
]

/**
 * Reads which variables stand in each scope of a paused frame, innermost first; the global scope is left out.
 * V8 lists every variable of the paused function and its blocks, also one that is not initialized yet, and of an outer function only those an inner one uses (measured on Node 22, 24 and 26).
 * Called by {@link renamedVariableReader} and {@link compiledNameReader}.
 * @param module - The paused module.
 * @returns The scopes; `undefined` when the debugger did not answer for one.
 * @example await frameScopesOf(module) // => [{ variables: Set { 'title2' }, isComplete: true }, { variables: Set { 'title' }, isComplete: false }]
 */
export async function frameScopesOf(
  module: Pick<PausedModule, 'frame' | 'propertiesOf'>,
): Promise<FrameScope[] | undefined> {
  const { scopeChain } = module.frame
  const functionIndex = scopeChain.findIndex(({ type }) =>
    FUNCTION_SCOPE_TYPES.includes(type),
  )
  try {
    return await Promise.all(
      scopeChain
        .filter(({ type }) => type !== 'global')
        .map(async ({ object }, index) => {
          const { result } = await module.propertiesOf(object.objectId ?? '')
          return {
            variables: new Set(result.map(({ name }) => name)),
            isComplete: index <= functionIndex,
          }
        }),
    )
  } catch {
    // The names of the scopes are the proof: without them no variable is certain.
    return undefined
  }
}

/** Finds the offset of a place of the script. @example offsetOf('a\nb', { scriptId: '1', lineNumber: 1, columnNumber: 0 }) // => 2 */
function offsetOf(
  script: string,
  { lineNumber, columnNumber = 0 }: Protocol.Debugger.Location,
): number {
  let lineStart = 0
  for (let line = 0; line < lineNumber; line++)
    lineStart = script.indexOf('\n', lineStart) + 1
  return lineStart + columnNumber
}

/** Builds the test of whether a place lies in the paused function, whose variables V8 lists whole. Called by {@link renamedVariableReader}. @example pausedFunctionTest(module)(40) // => true */
function pausedFunctionTest(module: PausedModule): (offset: number) => boolean {
  const own = module.frame.scopeChain.find(({ type }) =>
    FUNCTION_SCOPE_TYPES.includes(type),
  )
  if (!own?.startLocation || !own.endLocation) return () => false
  const start = offsetOf(module.script, own.startLocation)
  const end = offsetOf(module.script, own.endLocation)
  return (offset) => offset >= start && offset < end
}

/** What the map and the frame say around a pause. */
type PauseEvidence = {
  /** The renamed variables at places the paused code can see. */
  renamed: readonly MappedIdentifier[]
  /** The frame's scopes, innermost first. */
  scopes: readonly FrameScope[]
  /** Tells whether a place lies in the paused function. */
  isInPausedFunction(offset: number): boolean
}

/**
 * Tells whether a variable for a name is declared around the pause and V8 does not list it, because it lies in an outer function whose inner ones do not use it.
 * Called by {@link variableFor}.
 * @param standing - The variables that stand for the name.
 * @param evidence - What is known around the pause.
 * @returns `true` when the paused code may mean a variable nobody can read.
 * @example hasUnlisted([title2], evidence) // => true for a `title2` of an outer function that the paused one does not use
 */
function hasUnlisted(
  standing: readonly MappedIdentifier[],
  { scopes, isInPausedFunction }: PauseEvidence,
): boolean {
  return standing.some(
    ({ identifier, offset }) =>
      !isInPausedFunction(offset) &&
      !scopes.some(({ variables }) => variables.has(identifier)),
  )
}

/**
 * Gives the one variable of a scope that stands for a name, when that is certain.
 * Called by {@link variableFor} for the first scope from the inside that holds a variable for the name.
 * @param scope - The scope.
 * @param candidates - The variables that can stand for the name.
 * @param name - The name of the source.
 * @param evidence - What is known around the pause.
 * @returns The variable; `undefined` when the scope holds two, or the variable stands for another name of the source too.
 * @example certainVariableIn(scope, new Set(['title2', 'title']), 'title', evidence) // => 'title2'
 */
function certainVariableIn(
  scope: FrameScope,
  candidates: ReadonlySet<string>,
  name: string,
  { renamed, isInPausedFunction }: PauseEvidence,
): string | undefined {
  const [variable, ...others] = [...candidates].filter((candidate) =>
    scope.variables.has(candidate),
  )
  const isAnother = renamed.some(
    ({ identifier, sourceName, offset }) =>
      identifier === variable &&
      sourceName !== name &&
      (!scope.isComplete || isInPausedFunction(offset)),
  )
  return others.length > 0 || isAnother ? undefined : variable
}

/**
 * Decides which variable an inspected name means at a pause.
 * The first scope from the inside that holds a variable for the name decides, as in the source ({@link certainVariableIn}); an outer one only when no variable for the name lies between it and the pause without being listed ({@link hasUnlisted}).
 * Called by {@link renamedVariableReader}.
 * @param name - The name of the source.
 * @param evidence - What is known around the pause.
 * @returns The variable's name in the script, which is the name itself where the compiler left it alone; `undefined` when nothing proves one.
 * @example variableFor('title', evidence) // => 'title2'
 */
function variableFor(
  name: string,
  evidence: PauseEvidence,
): string | undefined {
  const { renamed, scopes } = evidence
  const standing = renamed.filter(({ sourceName }) => sourceName === name)
  const isTaken = renamed.some(({ identifier }) => identifier === name)
  const candidates = new Set(standing.map(({ identifier }) => identifier))
  // A variable of this very name that stands for another one is not the one that is meant.
  if (!isTaken) candidates.add(name)
  const isUnlisted = hasUnlisted(standing, evidence)
  const deciding = scopes.find(({ variables }) =>
    [...candidates].some((candidate) => variables.has(candidate)),
  )
  // In no scope: the debugger is asked for the plain name, unless it is another variable's or the one that is meant is only not listed.
  if (!deciding) return isUnlisted || isTaken ? undefined : name
  return isUnlisted && !deciding.isComplete
    ? undefined
    : certainVariableIn(deciding, candidates, name, evidence)
}

/**
 * Prepares the reading of inspected names at a pause whose compiler renamed variables: which variable of the paused frame stands for a name of the source.
 *
 * Why it exists: a compiler writes `title2` for a `title` that hides an outer one (esbuild, in Vite 6 and 7 and in tsx), and a minifier writes `l` for `currentState`. Evaluating the source's name then reads another variable of that name, or none. The source map says which variable stands for which name, and the frame's scopes which of them the paused code sees; what the two do not prove is told as uncertain and never read. Called by {@link ConfiguredBrowserRun} once for each stop, before {@link inspectConfiguredValues}.
 * @param module - The script, its map, the paused frame and the inspected paths.
 * @returns A reader of one path: the variable that stands for its first name, `uncertain`, or `undefined` for a name the compiler left alone, which is read as written. Without a renamed name among the paths the debugger is asked nothing.
 * @example
 * const read = await renamedVariableReader({ script, sourceMap, frame, paths: ['title.length'], propertiesOf })
 * read('title.length') // => { kind: 'renamed', compiledPath: 'title2.length' }
 */
export async function renamedVariableReader(
  module: PausedModule,
): Promise<(path: string) => RenamedVariable | undefined> {
  const nameOf = (path: string): string => FIRST_NAME.exec(path)?.[0] ?? ''
  const inspected = new Set(module.paths.map(nameOf))
  const map = namedMapSchema.safeParse(JSON.parse(module.sourceMap)).data
  const identifiers =
    map && map.names.length > 0 ? mappedIdentifiersOf(module.script, map) : []
  const renamed = (identifiers ?? []).filter(
    ({ identifier, sourceName }) =>
      identifier !== sourceName &&
      (inspected.has(sourceName) || inspected.has(identifier)),
  )
  if (renamed.length === 0) return () => undefined
  const scopes = await frameScopesOf(module)
  const isAround = placesDeclaredAround(
    module.script,
    offsetOf(module.script, module.frame.location),
  )
  const evidence = scopes && {
    // A variable an inspected name stands for can stand for a name nobody inspects as well.
    renamed: (identifiers ?? []).filter(
      ({ identifier, sourceName, offset }) =>
        identifier !== sourceName && isAround(offset),
    ),
    scopes,
    isInPausedFunction: pausedFunctionTest(module),
  }
  return (path) => {
    const name = nameOf(path)
    const isRenamed = renamed.some(
      ({ identifier, sourceName }) =>
        sourceName === name || identifier === name,
    )
    if (!isRenamed) return undefined
    const variable = evidence && variableFor(name, evidence)
    if (variable === undefined) return { kind: 'uncertain' }
    return variable === name
      ? undefined
      : {
          kind: 'renamed',
          compiledPath: `${variable}${path.slice(name.length)}`,
        }
  }
}
