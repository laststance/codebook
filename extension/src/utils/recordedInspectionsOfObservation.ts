import type { ConfiguredObservation } from '../configuredStudySchemas'
import type { ReplayRecordedInspection } from '../replayDebugAdapter'

import {
  parseInspectionIndexRef,
  type DeclaredInspectionSpec,
} from './format28Fields'
import { isPhpObservedSource } from './isPhpObservedSource'
import { maskSavedFacts } from './maskSavedFacts'
import { shownFactValue } from './shownFactValue'

/** The inspections already derived for an observation, keyed by the observation's own `values` record so the same stop keeps one array. */
const inspectionsByValues = new WeakMap<
  ConfiguredObservation['values'],
  readonly ReplayRecordedInspection[]
>()

/** Resolves display label and mode (`value` or `type`) for a canonical or Format 28 `inspection:<index>` key. */
function resolveFactKey(
  name: string,
  stopInspections?: readonly DeclaredInspectionSpec[],
): { mode: string; path: string } {
  const indexed = parseInspectionIndexRef(name)
  if (indexed !== undefined)
    return { mode: stopInspections?.[indexed]?.mode ?? 'value', path: name }
  const separator = name.indexOf(':')
  return { mode: name.slice(0, separator), path: name.slice(separator + 1) }
}

/** Formats one value-mode fact (scalar, null, or `{ type }` marker) into a replay inspection row. A value of PHP names no type of its own: `61` is an int there and `1.5` a float, and only the variables beside it say which. */
function valueRowOfFact(
  path: string,
  fact: ConfiguredObservation['values'][string],
  isPhp: boolean,
): ReplayRecordedInspection {
  // An object or function marker keeps no members, so only its type was recorded.
  if (typeof fact === 'object' && fact !== null)
    return fact.type === 'undefined'
      ? { path, mode: 'value', display: 'undefined', type: 'undefined' }
      : { path, mode: 'type', display: fact.type }
  // Strings are quoted, as the node histories display them, so a string is told from a number or a keyword.
  const display = shownFactValue(fact, isPhp) ?? String(fact)
  if (isPhp) return { path, mode: 'value', display }
  return {
    path,
    mode: 'value',
    display,
    type: fact === null ? 'null' : typeof fact,
  }
}

/**
 * Turns one recorded fact of a browser observation into the row native "Recorded inspections" lists.
 * @param name - The fact's key: `value:<path>`, `type:<path>`, or Format 28 `inspection:<index>`.
 * @param fact - The recorded fact, already masked.
 * @param isPhp - Whether the stop paused in PHP, whose values are written already ({@link shownFactValue}).
 * @param stopInspections - Optional declared inspections of the stop, used to distinguish `type:` from `value:` for `inspection:<index>` keys.
 * @returns The inspection row, or `undefined` for a key that names neither mode.
 */
function inspectionOfFact(
  name: string,
  fact: ConfiguredObservation['values'][string],
  isPhp: boolean,
  stopInspections?: readonly DeclaredInspectionSpec[],
): ReplayRecordedInspection | undefined {
  const { mode, path } = resolveFactKey(name, stopInspections)
  // A type inspection records only `typeof`, so the row holds the type and never a value.
  if (mode === 'type' && typeof fact === 'string')
    return { path, mode: 'type', display: fact }
  if (mode !== 'value') return undefined
  return valueRowOfFact(path, fact, isPhp)
}

/**
 * Lists the values a browser stop recorded, for the native debugger's "Recorded inspections" scope of a learning replay.
 * Why: a browser snapshot keeps only bounded scopes, so a declared inspection outside them (a closure value) was cited by the chat yet unreadable in the replay.
 * Called by {@link StudyWorkspace} replay presentation (`presentPlayback`) for the shown stop.
 * @param observation - The saved observation shown at the playhead, or `undefined` for a gap.
 * @param stopInspections - Optional declared inspections of the stop, so Format 28 `inspection:<index>` keys preserve `type` vs `value` display mode.
 * @returns The rows in recorded order; the same array for the same observation `values` record (the debugger treats a different array as a new selection); `undefined` for a gap, a stop without a recorded debugger snapshot, or a stop with no recorded value.
 * @example
 * recordedInspectionsOfObservation({ values: { 'value:timeApi.reducerPath': 'timeApi' } }) // => [{ path: 'timeApi.reducerPath', mode: 'value', display: '"timeApi"', type: 'string' }]
 */
export function recordedInspectionsOfObservation(
  observation:
    | (Pick<ConfiguredObservation, 'values' | 'debugger'> &
        Partial<Pick<ConfiguredObservation, 'source'>>)
    | undefined,
  stopInspections?: readonly DeclaredInspectionSpec[],
): readonly ReplayRecordedInspection[] | undefined {
  // Without a recorded debugger snapshot the stop shows no native values, so its inspections have no scope to join.
  if (!observation?.debugger) return undefined
  const hasIndexedKey = Object.keys(observation.values).some(
    (key) => parseInspectionIndexRef(key) !== undefined,
  )
  // Avoid caching a fallback `value` guess when `stopInspections` was omitted on an observation holding Format 28 `inspection:<index>` keys.
  const useCache = !(hasIndexedKey && stopInspections === undefined)
  if (useCache) {
    const known = inspectionsByValues.get(observation.values)
    if (known) return known.length ? known : undefined
  }
  const { source } = observation
  const isPhp = source !== undefined && isPhpObservedSource(source)
  const inspections = Object.entries(
    maskSavedFacts(observation.values),
  ).flatMap(
    ([name, fact]) =>
      inspectionOfFact(name, fact, isPhp, stopInspections) ?? [],
  )
  if (useCache) inspectionsByValues.set(observation.values, inspections)
  return inspections.length ? inspections : undefined
}
