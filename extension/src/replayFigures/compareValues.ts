import {
  REDACTION_MASK,
  REPLAY_DEBUG_ENGINE_INTERNAL_NAMES,
} from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { isReplayValueStandIn } from '../utils/isReplayValueStandIn'
import {
  GETTER_VALUE,
  membersOf,
  openedOf,
  shownTextOf,
  type SnapshotVariable,
} from '../utils/snapshotPaths'
import { stripTerminalControls } from '../utils/stripTerminalControls'

import {
  contentOf,
  isCutText,
  isEmptyPreview,
  isLiteral,
  isPlainValue,
  isPreview,
  isWrittenAlike,
} from './valueText'

/** A variable with the snapshot that holds what is inside it. */
type HeldVariable = {
  variable: SnapshotVariable
  snapshot: ReplayDebugSnapshot
}
/** One value as the run's inspection and as the debugger's variables write it; either can be missing, and the two can write the same value differently. */
export type FactReadings = {
  inspected?: string
  variables?: string
  type?: string
  /** The variable itself, for what is inside a value whose text is a preview. */
  held?: HeldVariable
}
/** The two records a stop can have of a value. */
const RECORDS = ['variables', 'inspected'] as const

/** One member of a list, an object or a collection as the debugger recorded it. */
export type RecordedMember = {
  /** The name of a field, the place of a list's element, the key of a Map's entry; for an element of a Set its own text, which is all that tells it from the others. */
  name: string
  text: string
  /** Set where the name says nothing beside the text: for an element of a list or a Set. */
  isElement?: true
  readings: FactReadings
}
/** What the recording holds inside a value. */
type Inside = {
  members: readonly RecordedMember[]
  /** Whether nothing else is inside. */
  isWhole: boolean
}

/** What a JavaScript debugger lists inside an object that is not the program's: its prototype and the scopes of a function. */
const ENGINE_NAMES: ReadonlySet<string> = new Set(
  REPLAY_DEBUG_ENGINE_INTERNAL_NAMES,
)
/** Where a JavaScript debugger lists what a Map or a Set holds. */
const ENTRIES_NAME = '[[Entries]]'
/** How the text of a JavaScript list begins: `(2) [`, `Array(2)`, `[`. */
const LIST_TEXT = /^(?:\(\d+\) )?\[|^\w*Array\(\d+\)/
/** Deeper than any recording goes, so that a damaged one which holds itself still ends. */
const MOST_LEVELS = 12

/** Says whether a variable holds no value of the program: what stands there says that it was not recorded, or that a getter was not opened. Called for every value a figure reads. @example isUnrecorded({ name: 'total', value: '(...)', children: [] }) // => true */
export const isUnrecorded = (variable: SnapshotVariable): boolean =>
  variable.value === GETTER_VALUE || isReplayValueStandIn(variable)
/** Gives a variable's value as a comparison reads it. Called by {@link recordedFactAt} and for each member. @example readingsOf({ variable, snapshot }).variables // => '900' */
export function readingsOf(held: HeldVariable): FactReadings {
  const { type } = held.variable
  return {
    variables: shownTextOf(held.variable),
    ...(type === undefined ? {} : { type: stripTerminalControls(type) }),
    held,
  }
}
/** Gives one variable as a member under a name. Called by {@link insideOf}. @example memberOf(held, 'amount').text // => '2' */
const memberOf = (held: HeldVariable, name: string): RecordedMember => ({
  name,
  text: shownTextOf(held.variable),
  readings: readingsOf(held),
})
/** Gives an entry of a Map under its key, and one of a Set under its own text; an entry that was not opened stands as the debugger wrote it. Called by {@link insideOf}. @example entryOf(held).name // => "'tea'" */
function entryOf(held: HeldVariable): RecordedMember {
  const { variable, snapshot } = held
  const parts = membersOf(variable, snapshot).map((part) =>
    openedOf(part.variable, snapshot),
  )
  const key = parts.find(({ name }) => name === 'key')
  const value = parts.find(({ name }) => name === 'value') ?? variable
  return key
    ? memberOf({ variable: value, snapshot }, shownTextOf(key))
    : {
        ...memberOf({ variable: value, snapshot }, shownTextOf(value)),
        isElement: true,
      }
}
/** Says whether the members of a value are the elements of a list, whose names, `0` in JavaScript and `[0]` in LLDB and Bash, say no more than their order; an object can have numbers as names too, and those are its keys. Called by {@link insideOf}. @example isListOf('(2) [1, 2]', ['0', '1', 'length']) // => true */
const isListOf = (text: string, names: readonly string[]): boolean =>
  names
    .filter((name) => name !== 'length')
    .every((name, place) => [String(place), `[${place}]`].includes(name)) &&
  (names.includes('length') ||
    names.every((name) => name.startsWith('[')) ||
    LIST_TEXT.test(text))

/**
 * Reads what is inside a recorded value: the elements of a list, the fields of an object, the entries of a Map or a Set. What the debugger lists for itself, and the size beside the entries, is left out.
 * Called by {@link recordedMembersAt} for what a figure shows, and by {@link compareReadings}.
 * @returns The members with whether they are all; `undefined` when the recording holds nothing of the inside.
 * @example insideOf({ variable: cart, snapshot })?.members // => [{ name: "'tea'", text: '2', … }]
 */
export function insideOf({
  variable,
  snapshot,
}: HeldVariable): Inside | undefined {
  if (variable.children.length === 0 || variable.value === REDACTION_MASK)
    return undefined
  const listed = membersOf(variable, snapshot)
    .map((member) => openedOf(member.variable, snapshot))
    .filter(({ name }) => !ENGINE_NAMES.has(name))
  const entries = listed.find(({ name }) => name === ENTRIES_NAME)
  const fields = listed.filter(
    (field) => field !== entries && !(entries && field.name === 'size'),
  )
  const isList = isListOf(
    variable.value,
    fields.map(({ name }) => name),
  )
  const members = [
    ...(entries ? membersOf(entries, snapshot) : []).map((entry) =>
      entryOf({ variable: entry.variable, snapshot }),
    ),
    ...fields
      .filter(({ name }) => !isList || name !== 'length')
      .map((field) => ({
        ...memberOf(
          { variable: field, snapshot },
          stripTerminalControls(field.name),
        ),
        ...(isList ? { isElement: true as const } : {}),
      })),
  ]
  return {
    members,
    isWhole:
      variable.unavailable === undefined &&
      entries?.unavailable === undefined &&
      !members.some(
        ({ readings }) => readings.held && isUnrecorded(readings.held.variable),
      ),
  }
}

/** What the recording proves of two values: that they are one value, that they differ, or neither. */
export type Comparison = 'same' | 'other' | 'unknown'

/** Says whether something stands inside a variable, recorded or not. Called by {@link isAllOf}. @example hasInside({ variable: cart, snapshot }) // => true */
const hasInside = ({ variable }: HeldVariable): boolean =>
  variable.children.length > 0 || variable.unavailable !== undefined
/** Says whether a text is all of its value: a number, a name or a text, and no preview of something with an inside. Called by {@link compareTexts}. @example isAllOf('Cart {…}', { variables: 'Cart {…}', type: 'Cart' }) // => false */
const isAllOf = (text: string, { type, held }: FactReadings): boolean =>
  isPlainValue(text) ||
  isEmptyPreview(text) ||
  !(isPreview(text, type) || isCutText(text) || (held && hasInside(held)))
/** Compares the texts of the records both values have, else across them ({@link compareAcross}): two that differ prove two values, and two equal ones prove one value only where the text is all of it. Called by {@link compareReadings}. @example compareTexts({ variables: '{…}' }, { variables: '{…}' }) // => 'unknown' */
function compareTexts(one: FactReadings, other: FactReadings): Comparison {
  const shared = RECORDS.flatMap((record): [string, string][] => {
    const above = one[record],
      here = other[record]
    return above === undefined || here === undefined ? [] : [[above, here]]
  })
  if (shared.some(([above, here]) => above !== here)) return 'other'
  if (shared.length > 0)
    return shared.some(([text]) => isAllOf(text, one)) ? 'same' : 'unknown'
  return compareAcross(one, other)
}
/** Compares the text of an inspection with that of a variable, which can write one value in two ways: only the quotation marks and escapes of a text may differ. Called by {@link compareTexts} for two values without a record in common. @example compareAcross({ variables: "'1'" }, { inspected: '1' }) // => 'unknown', since a test's inspection writes the text "1" so too */
function compareAcross(one: FactReadings, other: FactReadings): Comparison {
  const texts = [one, other].map(
    ({ variables, inspected = '' }) => variables ?? inspected,
  )
  const [above = '', here = ''] = texts
  if (!isAllOf(above, one) || !isAllOf(here, other)) return 'unknown'
  const contents = texts.map(contentOf)
  if (contents[0] !== contents[1])
    return contents.every(isWrittenAlike) ? 'other' : 'unknown'
  const isNumberOrName = contents.some(isLiteral)
  return isNumberOrName && isLiteral(above) !== isLiteral(here)
    ? 'unknown'
    : 'same'
}
/** Says whether a record of a value is hidden, or a part of its text. @example isHidden({ variables: '[masked]' }) // => true */
const isHidden = (readings: FactReadings): boolean =>
  RECORDS.some((record) => readings[record]?.includes(REDACTION_MASK))

/** Says whether the recording holds a member's value: a getter that nobody opened has none to compare. Called by {@link compareMember}. @example isReadIn({ name: 'total', text: '(...)', readings }) // => false */
const isReadIn = ({ readings: { held } }: RecordedMember): boolean =>
  !held || !isUnrecorded(held.variable)

/**
 * Compares a member with what is inside another value: with the one member of its name.
 * Called by {@link compareInsides} and for the members of a 動作イメージ figure.
 * @returns `other` also for a member the other value does not have, where the recording holds all of it; `unknown` for a name that is hidden in part or stands twice, and for a member that one of the two did not record.
 * @example compareMember({ name: '1', text: "'/list'", … }, insideOf(before)) // => 'other'
 */
export function compareMember(
  member: RecordedMember,
  { members, isWhole }: Inside,
  level = 0,
): Comparison {
  const { name } = member
  const [found, ...others] = members.filter((one) => one.name === name)
  if (name.includes(REDACTION_MASK) || others.length > 0) return 'unknown'
  if (found)
    return isReadIn(found) && isReadIn(member)
      ? compareReadings(found.readings, member.readings, level + 1)
      : 'unknown'
  const isTold =
    isWhole && !members.some((one) => one.name.includes(REDACTION_MASK))
  return isTold ? 'other' : 'unknown'
}
/** Sums up what the members of two values prove of the values. Called by {@link compareInsides}. @param isWhole - Whether the recording holds all members of both. @example provenBy(['same', 'other'], false) // => 'other' */
function provenBy(proofs: readonly Comparison[], isWhole: boolean): Comparison {
  if (proofs.includes('other')) return 'other'
  // A preview without members can still hold what it does not list, as a date does.
  return isWhole &&
    proofs.length > 0 &&
    proofs.every((proof) => proof === 'same')
    ? 'same'
    : 'unknown'
}
/** Compares what is inside two values whose texts read alike. Called by {@link compareReadings}. @example compareInsides(cartBefore, cartAfter, 0) // => 'other' when one amount differs */
function compareInsides(
  one: HeldVariable | undefined,
  other: HeldVariable | undefined,
  level: number,
): Comparison {
  const above = one && insideOf(one),
    here = other && insideOf(other)
  if (!above || !here || level > MOST_LEVELS) return 'unknown'
  const proofs = [
    ...here.members.map((member) => compareMember(member, above, level)),
    // What the other one holds beside them is gone.
    ...above.members
      .filter(({ name }) => !here.members.some((one) => one.name === name))
      .map((member) => compareMember(member, here, level)),
  ]
  return provenBy(proofs, above.isWhole && here.isWhole)
}
/**
 * Says what two readings prove of their values. This one rule serves every kind of figure that compares: a mark, a state and an arrow stand on `other` and `same`, and nothing on `unknown`.
 *
 * - Two different texts of the same kind of record prove two values, also where another record reads alike: a Bash array is `(3)` as a variable whatever it holds.
 * - Two equal texts prove one value where the text is all of it. A preview, `{…}` or `(1) [{…}]`, is not: there the recorded members decide, down to the last one.
 * - A masked text proves nothing, and neither does what was not recorded.
 * @param one - The first value; the order does not matter.
 * @param other - The second value. Whether both are readings of one variable is another question ({@link createVariableCheck}).
 * @param level - How deep inside the compared values these two stand; 0 for the values themselves.
 * @returns `same`, `other`, or `unknown` where the recording cannot tell.
 * @example compareReadings({ variables: '900' }, { inspected: '412', variables: '412' }) // => 'other'
 * @example compareReadings({ variables: "'ada'" }, { inspected: '"ada"' }) // => 'same'
 * @example compareReadings({ variables: '{…}' }, { variables: '{…}' }) // => 'unknown'
 */
export function compareReadings(
  one: FactReadings,
  other: FactReadings,
  level = 0,
): Comparison {
  // What is hidden stays out of it: the members that are not hidden still count.
  const byText =
    isHidden(one) || isHidden(other) ? 'unknown' : compareTexts(one, other)
  return byText === 'unknown'
    ? compareInsides(one.held, other.held, level)
    : byText
}
