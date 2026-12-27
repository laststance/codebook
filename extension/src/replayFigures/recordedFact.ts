import { isReplayValueStandIn } from '../utils/isReplayValueStandIn'
import {
  frameVariablesOf,
  isFound,
  membersOf,
  openedOf,
  variablesAt,
  waysTo,
  type SnapshotVariable,
  type Way,
} from '../utils/snapshotPaths'
import { stripTerminalControls } from '../utils/stripTerminalControls'

import {
  insideOf,
  isUnrecorded,
  readingsOf,
  type FactReadings,
  type RecordedMember,
} from './compareValues'
import type { RecordedStop } from './recordedStops'

/** A value a stop holds. */
type RecordedValue = {
  status: 'recorded'
  text: string
  type?: string
  /** The scope the variable stands in, or that the run inspected the path itself. */
  scope: string
  /** The value as each record of the stop writes it, for a comparison with another stop ({@link compareReadings}). */
  readings: FactReadings
}
/** What a stop holds at a path. */
export type RecordedFact =
  | RecordedValue
  /** Several values stand at the path; `names` tells them apart, where they can be. */
  | { status: 'ambiguous'; names: string[] }
  /** No value stands at the path; `isNamed` when the stop names it and says that its value was not recorded ({@link isReplayValueStandIn}). */
  | { status: 'missing'; isNamed?: true }

/** Writes a path one way: a test names an element `times.[0]`, a chat often `times[0]`. @example plainPathOf('times.[0]') // => 'times[0]' */
const plainPathOf = (path: string): string => path.replaceAll('.[', '[')
/** Finds what the run inspected at a path. Called by {@link recordedFactAt}. @example inspectedAt(stop, 'v', 'value').map(({ display }) => display) // => ['1'] */
const inspectedAt = (
  stop: RecordedStop,
  path: string,
  mode: 'value' | 'type',
) =>
  stop.facts.filter(
    (fact) =>
      fact.mode === mode && plainPathOf(fact.path) === plainPathOf(path),
  )

/** The scope {@link recordedFactAt} names for a path the run inspected in the stopped frame. */
const INSPECTED_SCOPE = 'inspected'

/** Lists the values the run inspected at a path, without what only stands for one. @example inspectedValuesAt(stop, 'v') // => ['1'] */
const inspectedValuesAt = (stop: RecordedStop, path: string): string[] =>
  inspectedAt(stop, path, 'value').flatMap(({ display, type }) =>
    isReplayValueStandIn({ value: display, type }) ? [] : [display],
  )

/** Reads the value of a path the run inspected. Called by {@link recordedFactAt}. @returns The value; two different ones are ambiguous; undefined when the run inspected no such path. @example inspectedFactAt(stop, 'v') // => { status: 'recorded', text: '1', scope: 'inspected', readings: { inspected: '1' } } */
function inspectedFactAt(
  stop: RecordedStop,
  path: string,
): RecordedFact | undefined {
  const texts = new Set(inspectedValuesAt(stop, path))
  const [text] = texts
  if (text === undefined) return undefined
  if (texts.size > 1) return { status: 'ambiguous', names: [] }
  const type = inspectedAt(stop, path, 'type')[0]?.display
  return {
    status: 'recorded',
    text,
    ...(type === undefined ? {} : { type }),
    scope: INSPECTED_SCOPE,
    readings: { inspected: text, ...(type === undefined ? {} : { type }) },
  }
}

/**
 * Reads what a stop recorded at a path: the value the run inspected there, else the variable of the stopped frame. No other frame is read, and nothing is evaluated.
 * Called by {@link resolveExplainer} for every value a figure names, at the save and at each drawing.
 * @param stop - A stop {@link recordedStopsOf} read, so its values are masked already, an inspected one by its place too ({@link maskInspections}); a variable's text is masked once more after its controls are gone.
 * @param path - The path as the record writes it, such as `card.origin.x`, `times[0]` or `reading (line 361)`.
 * @returns
 * - `recorded` with the text, its type where one is recorded, and its scope
 * - `ambiguous` when several variables stand at the path
 * - `missing` when the stop holds none, or only a text that stands for one
 * @example recordedFactAt(stop, 'card.origin.x') // => { status: 'recorded', text: '900', type: 'Double', scope: 'Locals', readings: { variables: '900' } }
 */
export function recordedFactAt(stop: RecordedStop, path: string): RecordedFact {
  const inspected = inspectedFactAt(stop, path)
  const reached = variablesAt(stop.snapshot, path)
  const [first] = reached
  if (inspected?.status === 'recorded')
    return withVariable(inspected, reached, stop)
  if (inspected) return inspected
  if (!first || reached.every(({ variable }) => isUnrecorded(variable)))
    return first || inspectedAt(stop, path, 'value').length > 0
      ? { status: 'missing', isNamed: true }
      : { status: 'missing' }
  if (reached.length > 1)
    return {
      status: 'ambiguous',
      names: [...new Set(reached.map(({ from }) => from.ownName))],
    }
  return variableFactOf(first, stop)
}
/** Reads a value as the debugger's variables hold it. Called by {@link recordedFactAt} and {@link withVariable}. @example variableFactOf(way, stop).text // => '900' */
function variableFactOf(
  { from, variable }: Way,
  { snapshot }: RecordedStop,
): RecordedValue {
  const readings = readingsOf({ variable, snapshot })
  const { variables: text = '', type } = readings
  return {
    status: 'recorded',
    text,
    ...(type === undefined ? {} : { type }),
    scope: stripTerminalControls(from.scope),
    readings,
  }
}
/** Adds what the debugger's variables hold at an inspected path, for a comparison with a stop that did not inspect it. Called by {@link recordedFactAt}. @example withVariable(inspected, variablesAt(stop.snapshot, 'x'), stop).readings.variables // => '412' */
function withVariable(
  inspected: RecordedValue,
  reached: readonly Way[],
  stop: RecordedStop,
): RecordedValue {
  const [only] = reached
  if (reached.length !== 1 || !only || isUnrecorded(only.variable))
    return inspected
  const { readings } = variableFactOf(only, stop)
  return { ...inspected, readings: { ...inspected.readings, ...readings } }
}

/** Writes a path one way for a comparison with another: `stats["hits"]` as `stats.hits`. Called by {@link isOneValueAt}. @example comparablePathOf("stats['hits']") // => 'stats.hits' */
const comparablePathOf = (path: string): string =>
  plainPathOf(path).replace(/\[(["'`])([^"'`\]]+)\1\]/g, '.$2')
/**
 * Says whether two paths lead to one recorded value of a stop: a path can write a member, or the scope of a variable, in more than one way.
 * Called by {@link resolveFlowDots}, whose lines each need a count of their own.
 * @example isOneValueAt(stop, 'stats.hits', 'stats["hits"]') // => true
 */
export function isOneValueAt(
  stop: RecordedStop,
  path: string,
  other: string,
): boolean {
  const [one] = variablesAt(stop.snapshot, path)
  return (
    comparablePathOf(path) === comparablePathOf(other) ||
    (one !== undefined &&
      variablesAt(stop.snapshot, other).some(
        ({ variable }) => variable === one.variable,
      ))
  )
}

/**
 * Reads the members of the one list, object or collection a stop holds at a path, each masked as {@link recordedFactAt} masks a value.
 * Called by {@link resolveOperationStateChain}.
 * @returns The members, none for an empty list; undefined when the recording does not hold all of them, or the path leads to no such value.
 * @example recordedMembersAt(stop, 'history')?.map(({ text }) => text) // => ["'/'"]
 */
export function recordedMembersAt(
  stop: RecordedStop,
  path: string,
): readonly RecordedMember[] | undefined {
  const [only, ...others] = variablesAt(stop.snapshot, path)
  if (!only || others.length > 0) return undefined
  const inside = insideOf({ variable: only.variable, snapshot: stop.snapshot })
  return inside?.isWhole ? inside.members : undefined
}

/** What a stop can show of a value under its own name: every value that stands at the path, and the texts of those the path goes into and the recording did not open. */
type ShownValues = { readings: FactReadings[]; previews: string[] }
/**
 * Lists what the debugger can show at a path, also where {@link recordedFactAt} finds no one value: a name that stands for several, and a preview that holds the value although nothing was recorded inside it.
 * Called by {@link resolvePlaceYourBets}, whose replay must not open where the answer shows.
 * @example valuesShownAt(stop, 'cart.total').previews // => ['{total: 120}'] for a cart that was not opened
 */
export function valuesShownAt(stop: RecordedStop, path: string): ShownValues {
  const { snapshot } = stop
  const reached = variablesAt(snapshot, path).filter(isFound)
  const unopened = waysTo(snapshot, path).filter(
    ({ isWhole, variable }) =>
      !isWhole &&
      (variable.children.length === 0 || variable.unavailable !== undefined),
  )
  return {
    readings: [
      ...inspectedValuesAt(stop, path).map((inspected) => ({ inspected })),
      ...reached
        .filter(({ variable }) => !isUnrecorded(variable))
        .map(({ variable }) => readingsOf({ variable, snapshot })),
    ],
    previews: unopened.map(({ variable }) =>
      stripTerminalControls(variable.value),
    ),
  }
}

/** The last step of a path: `.name`, `[0]`, or `->name` of PHP. */
const LAST_STEP = /(?:(?:->|\.)(?:[^.[-]|-(?!>))*|\.?\[[^\]]*\]?)$/

/** Finds the deepest variable a path does go through, for the names inside it. Called by {@link namesHeldBy}. @example holderOf(stop, 'card.orign.x')?.name // => 'card' */
function holderOf(
  stop: RecordedStop,
  path: string,
): SnapshotVariable | undefined {
  const outer = path.replace(LAST_STEP, '')
  if (outer === path || outer === '') return undefined
  const reached = variablesAt(stop.snapshot, outer)
  return reached.length === 1 ? reached[0]?.variable : holderOf(stop, outer)
}
/** How many names a refusal gives of one stop, so that a frame with hundreds of variables answers in a few lines. */
const NAMED_FACTS = 40

/**
 * Names what a stop holds where a path was looked for, so an author corrects the path from one refusal: the members of the last variable the path does reach, else everything of the stopped frame. Names only, never a value, and none whose value was not recorded.
 * Called by {@link resolveExplainer} for a value a stop does not hold.
 * @param path - The path that leads nowhere.
 * @returns A sentence.
 * @example namesHeldBy(stop, 'card.orign.x') // => '“card” holds origin, size.'
 */
export function namesHeldBy(stop: RecordedStop, path: string): string {
  const holder = holderOf(stop, path)
  if (holder) {
    const members = membersOf(holder, stop.snapshot).flatMap(({ variable }) =>
      isUnrecorded(openedOf(variable, stop.snapshot)) ? [] : [variable.name],
    )
    // An array can have more elements than were recorded; its note says so.
    const note =
      holder.unavailable === undefined
        ? ''
        : ` (${holder.unavailable.replace(/\.$/, '')})`
    return members.length > 0
      ? `“${holder.name}” holds ${listed(members)}${note}.`
      : `What is inside “${holder.name}” is not recorded at stop ${stop.sequence}${note}.`
  }
  const names = [
    ...stop.facts.flatMap(({ mode, path: named, display, type }) =>
      mode === 'value' && !isReplayValueStandIn({ value: display, type })
        ? [named]
        : [],
    ),
    ...frameVariablesOf(stop.snapshot).flatMap(({ ownName, variable }) =>
      isUnrecorded(openedOf(variable, stop.snapshot)) ? [] : [ownName],
    ),
  ]
  return names.length > 0
    ? `Stop ${stop.sequence} holds ${listed(names)}.`
    : `Stop ${stop.sequence} holds no values.`
}
/** Lists names for a refusal, each once. @example listed(['a', 'b', 'a']) // => 'a, b' */
function listed(names: readonly string[]): string {
  const distinct = [...new Set(names)].map((name) =>
    stripTerminalControls(name),
  )
  const more = distinct.length - NAMED_FACTS
  return `${distinct.slice(0, NAMED_FACTS).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}
