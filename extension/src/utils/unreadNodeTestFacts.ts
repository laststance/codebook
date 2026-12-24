import {
  DEBUGGER_PROXY_TARGET_NAME,
  REPOSITORY_LITERAL_LIMIT_CHARS,
} from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import type { RepositoryInspection } from '../repositoryConfigSchemas'

import {
  declaredInspectionsByStop,
  type DeclaredStopInspections,
} from './declaredInspectionsByStop'
import type { NodeTestFact } from './inspectNodeTestVariables'

/** What {@link unreadNodeTestFacts} reads of a stop, live or saved. */
type InspectedStop = {
  index: number
  facts: readonly NodeTestFact[]
  debuggerSnapshot: ReplayDebugSnapshot
}

/**
 * Finds a declared path among the variables the snapshot recorded for the stopped frame.
 * @param snapshot - The stop's masked snapshot.
 * @param path - The declared path, its steps parted by dots.
 * @returns The recorded variable, or `undefined` when a step was not recorded.
 * @example recordedVariableAt(snapshot, 'config.schema')?.value.length // => 2_310
 */
function recordedVariableAt(snapshot: ReplayDebugSnapshot, path: string) {
  let candidates = (snapshot.frames[0]?.scopes ?? []).flatMap(
    (scope) => scope.variables,
  )
  let found: ReplayDebugSnapshot['variables'][number] | undefined
  for (const step of path.split('.')) {
    found = candidates
      .flatMap((index) => snapshot.variables[index] ?? [])
      .find((variable) => variable.name === step)
    if (!found) return undefined
    candidates = found.children
  }
  return found
}

/**
 * Says why a declared inspection has no fact, from what the stop recorded.
 * @param inspection - The declared inspection.
 * @param stop - The stop that lacks its fact.
 * @returns One sentence: the Proxy target's fact that stands beside it, the length that kept the value out of the facts, or that the debugger could not read it.
 * @example reasonUnread({ path: 'gone', mode: 'value', required: true }, stop) // => 'The debugger could not read this required value at the stop.'
 */
function reasonUnread(
  inspection: RepositoryInspection,
  stop: InspectedStop,
): string {
  const throughTarget = stop.facts.find(
    (fact) =>
      fact.mode === inspection.mode &&
      fact.path.replaceAll(`.${DEBUGGER_PROXY_TARGET_NAME}`, '') ===
        inspection.path,
  )
  if (throughTarget)
    return `Only the target of a Proxy could be read: see the fact ${throughTarget.path}. The program may read another value through the Proxy.`
  const recorded = recordedVariableAt(stop.debuggerSnapshot, inspection.path)
  // A fact keeps no value longer than its limit, while the recorded state keeps more of it.
  if (
    inspection.mode === 'value' &&
    recorded &&
    recorded.value.length > REPOSITORY_LITERAL_LIMIT_CHARS
  )
    return `Its text is longer than ${REPOSITORY_LITERAL_LIMIT_CHARS.toLocaleString('en-US')} characters: read it at debuggerSnapshotUri.`
  return `The debugger could not read this ${inspection.required ? 'required' : 'optional'} ${inspection.mode} at the stop.`
}

/**
 * Lists the declared inspections of a test stop that gave no fact, each with its reason, so a chat neither takes a missing value for a fact nor searches the whole recorded state for it.
 * Called by {@link readNodeStopResource} for a paused test and by {@link readTestEntryDetail} for a saved one.
 * @param configuration - The run's declaration.
 * @param stop - The stop with its masked facts and snapshot.
 * @returns One entry per missing fact, `path` written `<mode>:<path>` as the other profiles' stops name theirs; none when every inspection gave its fact.
 * @example unreadNodeTestFacts(configuration, stop) // => [{ path: 'value:gone', reason: 'The debugger could not read this required value at the stop.' }]
 */
export function unreadNodeTestFacts(
  configuration: DeclaredStopInspections,
  stop: InspectedStop,
): { path: string; reason: string }[] {
  return (declaredInspectionsByStop(configuration)[stop.index] ?? [])
    .filter(
      (inspection) =>
        !stop.facts.some(
          (fact) =>
            fact.path === inspection.path && fact.mode === inspection.mode,
        ),
    )
    .map((inspection) => ({
      path: `${inspection.mode}:${inspection.path}`,
      reason: reasonUnread(inspection, stop),
    }))
}
