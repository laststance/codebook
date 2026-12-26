import { REDACTION_MASK } from '../constants'
import { isReplayValueStandIn } from '../utils/isReplayValueStandIn'
import {
  frameVariablesOf,
  membersOf,
  shownTextOf,
  variablesAt,
  type SnapshotVariable,
  type Way,
} from '../utils/snapshotPaths'
import { stripTerminalControls } from '../utils/stripTerminalControls'

import type { RecordedStop } from './recordedStops'

/** One value as the run's inspection and as the debugger's variables write it; either can be missing, and the two can write the same value differently. */
export type FactReadings = { inspected?: string; variables?: string }
/** A value a stop holds. */
type RecordedValue = {
  status: 'recorded'
  text: string
  type?: string
  /** The scope the variable stands in, or that the run inspected the path itself. */
  scope: string
  /** The value as each record of the stop writes it, for a comparison with another stop ({@link isOtherValue}). */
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
    readings: { inspected: text },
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
  if (inspected?.status === 'recorded') return withVariable(inspected, reached)
  if (inspected) return inspected
  if (!first || reached.every(({ variable }) => isReplayValueStandIn(variable)))
    return first || inspectedAt(stop, path, 'value').length > 0
      ? { status: 'missing', isNamed: true }
      : { status: 'missing' }
  if (reached.length > 1)
    return {
      status: 'ambiguous',
      names: [...new Set(reached.map(({ from }) => from.ownName))],
    }
  return variableFactOf(first)
}
/** Reads a value as the debugger's variables hold it. Called by {@link recordedFactAt} and {@link withVariable}. @example variableFactOf(way) // => { status: 'recorded', text: '900', type: 'Double', scope: 'Locals', readings: { variables: '900' } } */
function variableFactOf({ from, variable }: Way): RecordedValue {
  const text = shownTextOf(variable)
  const { type } = variable
  return {
    status: 'recorded',
    text,
    ...(type === undefined ? {} : { type: stripTerminalControls(type) }),
    scope: stripTerminalControls(from.scope),
    readings: { variables: text },
  }
}
/** Adds what the debugger's variables hold at an inspected path, for a comparison with a stop that did not inspect it. Called by {@link recordedFactAt}. @example withVariable(inspected, variablesAt(stop.snapshot, 'x')).readings // => { inspected: '412', variables: '412' } */
function withVariable(
  inspected: RecordedValue,
  reached: readonly Way[],
): RecordedValue {
  const [only] = reached
  if (reached.length !== 1 || !only || isReplayValueStandIn(only.variable))
    return inspected
  const { readings } = variableFactOf(only)
  return { ...inspected, readings: { ...inspected.readings, ...readings } }
}

/** A text that is a whole value and no preview of one: a number, a name such as `true` or `nil`, or a quoted text. Its quotation marks are taken off, since the inspection and the variables can use different ones. Called by {@link isOtherValue}. @example wholeValueOf("'ada'") // => 'ada' */
function wholeValueOf(text: string): string | undefined {
  if (/^-?[\w.]+$/.test(text)) return text
  return /^(["'`])([^"'`\\…]*)\1$/.exec(text)?.[2]
}
/**
 * Says whether two stops hold different values at a path, only where their records prove it: two texts of the same kind of record that differ, else two whole values. A masked text proves nothing, and neither do two equal texts, which can be previews: a Bash array reads `(3)` as a variable and `([0]="3" …)` where it was inspected, so one equal record never outweighs the other.
 * Called for a cell of a Trace Table and the one above it.
 * @example isOtherValue({ variables: '900' }, { inspected: '412', variables: '412' }) // => true
 * @example isOtherValue({ variables: '(3)', inspected: '([0]="3")' }, { variables: '(3)', inspected: '([0]="1")' }) // => true
 * @example isOtherValue({ variables: "'ada'" }, { inspected: '"ada"' }) // => false
 */
export function isOtherValue(above: FactReadings, here: FactReadings): boolean {
  const texts = [above, here].flatMap((readings) => Object.values(readings))
  if (texts.some((text) => text.includes(REDACTION_MASK))) return false
  const shared = (['variables', 'inspected'] as const).filter(
    (record) => above[record] !== undefined && here[record] !== undefined,
  )
  if (shared.length > 0)
    return shared.some((record) => above[record] !== here[record])
  const [one, other] = texts.map(wholeValueOf)
  return one !== undefined && other !== undefined && one !== other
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

/** One member of a list or an object as the debugger recorded it. */
export type RecordedMember = {
  name: string
  text: string
  /** Set for an element of a list, whose name is its place. */
  isElement?: true
}
/** What a debugger lists beside the members of a value: `[[Prototype]]`, `[[Entries]]`, `__proto__`. */
const DEBUGGER_ENTRY = /^(?:\[\[.*\]\]|__proto__)$/
/** The name of a list's element: `0` in JavaScript, `[0]` in LLDB. */
const ELEMENT_NAME = /^(?:\d+|\[\d+\])$/
/**
 * Reads the members of the one list or object a stop holds at a path, each masked as {@link recordedFactAt} masks a value.
 * Called by {@link resolveOperationStateChain}.
 * @returns The members, none for an empty list; undefined when the recording does not hold all of them, or the path leads to no such value.
 * @example recordedMembersAt(stop, 'history') // => [{ name: '0', text: "'/'", isElement: true }]
 */
export function recordedMembersAt(
  stop: RecordedStop,
  path: string,
): RecordedMember[] | undefined {
  const [only, ...others] = variablesAt(stop.snapshot, path)
  if (!only || others.length > 0) return undefined
  const { children, unavailable, value } = only.variable
  if (unavailable !== undefined || value === REDACTION_MASK) return undefined
  const members = membersOf(only.variable, stop.snapshot)
    .map(({ variable }) => variable)
    .filter(({ name }) => !DEBUGGER_ENTRY.test(name))
  if (members.some((member) => isReplayValueStandIn(member))) return undefined
  const isList =
    members.every(({ name }) => ELEMENT_NAME.test(name) || name === 'length') &&
    children.length > 0
  return children.length === 0
    ? undefined
    : members
        .filter(({ name }) => !isList || name !== 'length')
        .map((member) => ({
          name: stripTerminalControls(member.name),
          text: shownTextOf(member),
          ...(isList ? { isElement: true } : {}),
        }))
}

/** Takes the quotation marks off a text: a test's inspection writes a text without them. Called by {@link isSameValue}. @example withoutQuotes("'open'") // => 'open' */
const withoutQuotes = (text: string | undefined): string | undefined =>
  text === undefined ? undefined : (/^(["'`])(.*)\1$/s.exec(text)?.[2] ?? text)
/**
 * Says whether two stops hold one value at a path, for values that stand for themselves ({@link shortValueOf}): by the records both stops have, else by their texts without quotation marks.
 * Called for the states of a State Machine Replay.
 * @example isSameValue({ variables: "'open'" }, { inspected: 'open' }) // => true
 * @example isSameValue({ variables: "'1'", inspected: '1' }, { variables: '1', inspected: '1' }) // => false
 */
export function isSameValue(one: FactReadings, other: FactReadings): boolean {
  const shared = (['variables', 'inspected'] as const).filter(
    (record) => one[record] !== undefined && other[record] !== undefined,
  )
  if (shared.length > 0)
    return shared.every((record) => one[record] === other[record])
  return (
    withoutQuotes(one.variables ?? one.inspected) ===
    withoutQuotes(other.variables ?? other.inspected)
  )
}

/** Finds the deepest variable a path does go through, for the names inside it. Called by {@link namesHeldBy}. @example holderOf(stop, 'card.orign.x')?.name // => 'card' */
function holderOf(
  stop: RecordedStop,
  path: string,
): SnapshotVariable | undefined {
  const outer = path.replace(/(?:\.[^.[]*|\.?\[[^\]]*\]?)$/, '')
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
      isReplayValueStandIn(variable) ? [] : [variable.name],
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
      isReplayValueStandIn(variable) ? [] : [ownName],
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
