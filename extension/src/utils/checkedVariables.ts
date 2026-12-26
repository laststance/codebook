import { REDACTION_MASK } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { boundedClassNameOf } from './boundedClassNameOf'
import type { TextRule } from './formatMaskedBoundedText'
import { isReplayValueStandIn } from './isReplayValueStandIn'

type SnapshotVariable = ReplayDebugSnapshot['variables'][number]

/** The most characters of one member and of all together: what a reader takes in beside the value's name; the debugger lists every member below it. */
const MEMBER_LIMIT_CHARS = 100
const TEXT_LIMIT_CHARS = 240
/** Values that a debugger writes as a word of their own, and that are no name of a class. */
const VALUE_WORDS: ReadonlySet<string> = new Set(
  'undefined null true false nil None NaN Infinity'.split(' '),
)
/** What a JavaScript debugger lists beside the members of an object itself: `[[Prototype]]`, `__proto__`. */
const INTERNAL_MEMBER = /^(?:\[\[.*\]\]|__proto__)$/s
/** What a JavaScript debugger writes before a function's name and code. */
const FUNCTION_SIGN = 'ƒ'
/** The class of an object as a preview names it. */
const CLASS_NAME = /^[A-Za-z_$][\w$]*$/

/**
 * Says whether a variable reads as nothing but the name of its class, as the environment and a socket do, of which the capture keeps no more. A variable whose members were not read says why, so it is none.
 * Called by {@link isHiddenVariable} and {@link maskInspections}.
 * @example isBareClassName({ name: 'env', value: 'Object', type: 'Object', children: [] }) // => true
 */
export const isBareClassName = (variable: SnapshotVariable): boolean =>
  variable.children.length === 0 &&
  variable.unavailable === undefined &&
  !VALUE_WORDS.has(variable.value) &&
  variable.value === boundedClassNameOf(variable) &&
  !isReplayValueStandIn(variable)
/** Says whether a masked snapshot hides what a variable holds. Called by {@link CheckedVariables}. @example isHiddenVariable({ name: 'value', value: '[masked]', children: [] }) // => true */
const isHiddenVariable = (variable: SnapshotVariable): boolean =>
  variable.value === REDACTION_MASK || isBareClassName(variable)

/** What a text holds where a debugger left something out: `…` (JavaScript) or `...` (LLDB). */
const LEFT_OUT = /…|\.{3}/
/** Says whether a rule masked a part of what a variable shows. Called by {@link CheckedVariables}. @example isMaskedInPart({ name: 'note', value: "'key [masked]'", children: [] }) // => true */
const isMaskedInPart = ({ name, value }: SnapshotVariable): boolean =>
  value.includes(REDACTION_MASK) || name.includes(REDACTION_MASK)

/**
 * Finds the variables with a member, at any depth, that a test holds for.
 * Called by {@link CheckedVariables}.
 * @param variables - A snapshot's variables; a member stands behind the variable that holds it.
 * @param isWanted - The test.
 * @returns The variables' indices.
 * @example holdersOf([{ name: 'entry', children: [1], … }, { name: 'value', value: '[masked]', children: [] }], isHiddenVariable) // => Set { 0 }
 */
function holdersOf(
  variables: readonly SnapshotVariable[],
  isWanted: (variable: SnapshotVariable) => boolean,
): Set<number> {
  const holders = new Set<number>()
  for (let index = variables.length - 1; index >= 0; index--) {
    const holdsOne = variables[index]!.children.some((child) => {
      const member = variables[child]
      return holders.has(child) || (member && isWanted(member))
    })
    if (holdsOne) holders.add(index)
  }
  return holders
}

/**
 * The variables of a snapshot after every rule has seen each of their texts whole.
 *
 * Why it exists: a debugger's own preview of an object, or an inspection of a whole one, is written from the program's values and can spell a member that only a neighbour, or a key the preview cut off, names a secret. Such an object is written anew from its members ({@link textOf}). Were that done before the last rule, a secret could end up cut in two, and no rule finds half of one. So only this class writes, and only {@link CheckedVariables.of} makes one, which applies the rules first.
 * Made by {@link maskedStateOf} and used by {@link maskInspections}.
 * @example CheckedVariables.of(snapshot.variables, rule).textOf(0, "{value: 'opaque-runtime-7', …}") // => "{value: [masked], key: 'session'}"
 */
export class CheckedVariables {
  /** The variables that hold a hidden one: whatever their preview reads, it is not shown. */
  private readonly hiding: ReadonlySet<number>
  /** The variables that hold one with a masked part: a preview the debugger cut can hold half of what stood there. */
  private readonly holdingMaskedPart: ReadonlySet<number>

  private constructor(readonly all: readonly SnapshotVariable[]) {
    this.hiding = holdersOf(all, isHiddenVariable)
    this.holdingMaskedPart = holdersOf(all, isMaskedInPart)
  }

  /**
   * Applies the last rules to every text of the variables.
   * @param variables - Variables whose names, neighbours and shapes were judged already.
   * @param rule - The run's own rule; one that changes nothing for a recording that is read.
   * @returns The variables; one that the rule leaves as it is stays the same object.
   * @example CheckedVariables.of(variables, (text) => text.replaceAll('s3cret', '[masked]')).all[0]?.value // => "'key [masked]'"
   */
  static of(
    variables: readonly SnapshotVariable[],
    rule: TextRule,
  ): CheckedVariables {
    return new CheckedVariables(
      variables.map((variable) => variableUnder(rule, variable)),
    )
  }

  /**
   * Gives what may be shown of an object: its text where that cannot spell a hidden member, else one made of its members alone.
   * @param index - The variable.
   * @param text - What the debugger or an inspection wrote of it.
   * @param openedIndex - The variable whose members are written, where another one holds them: what a getter gave.
   * @returns The text, or the members in the form the language's debugger uses; an ellipsis stands for members that are too long, do not fit or were not recorded.
   * @example checked.textOf(0, "{value: 'opaque-runtime-7', …}") // => "{value: [masked], key: 'session'}"
   */
  textOf(index: number, text: string, openedIndex = index): string {
    const variable = this.all[openedIndex]
    if (!variable || !this.canSpellHidden(index, text)) return text
    const written = writtenMembersOf(variable, this.all)
    // The same but for its blanks: `Config { api_key: [masked] }`.
    return withoutBlanks(text) === withoutBlanks(written) ? text : written
  }

  /** Says whether the text of an object can hold what its members hide. Called by {@link textOf} and {@link maskedStateOf}. @example checked.canSpellHidden(0, '{…}') // => true */
  canSpellHidden(index: number, text: string): boolean {
    return (
      this.hiding.has(index) ||
      (this.holdingMaskedPart.has(index) && LEFT_OUT.test(text))
    )
  }
}

/** Applies a rule to every text of a variable; a value that is hidden whole stays so. Called by {@link CheckedVariables.of}, and by {@link maskedStateOf} for the cut. @example variableUnder((text) => text.replace('s3cret', '[masked]'), { name: 'key', value: 's3cret', children: [] }).value // => '[masked]' */
export function variableUnder(
  rule: TextRule,
  variable: SnapshotVariable,
): SnapshotVariable {
  const { name, value, type, unavailable } = variable
  const ruled = {
    ...variable,
    name: rule(name),
    value: value === REDACTION_MASK ? value : rule(value),
    ...(type !== undefined && { type: rule(type) }),
    ...(unavailable !== undefined && { unavailable: rule(unavailable) }),
  }
  const isSame =
    ruled.name === name &&
    ruled.value === value &&
    ruled.type === type &&
    ruled.unavailable === unavailable
  return isSame ? variable : ruled
}

/** Stands for what an object holds and its text leaves out. */
const ELLIPSIS = '…'
/** Gives a member's own text: a value as it is recorded, and the sign of a function or an object, whose content stands below it. A value that is too long is left out whole: half of it could be half of something that a later rule hides. Called by {@link writtenMembersOf}. @example memberTextOf({ name: 'store', value: '{…}', children: [4] }) // => '{…}' */
function memberTextOf({
  value,
  children,
  unavailable,
}: SnapshotVariable): string {
  if (value.startsWith(FUNCTION_SIGN)) return FUNCTION_SIGN
  const isOpen = children.length > 0 || unavailable !== undefined
  // A text can have members too, as Swift lists the parts of a String.
  if (isOpen && !/^["'`]/.test(value)) return `{${ELLIPSIS}}`
  return value.length > MEMBER_LIMIT_CHARS ? ELLIPSIS : value
}
/** Joins texts as far as they fit, none of them cut, and says with an ellipsis that there are more. Called by {@link writtenMembersOf}. @example joinedWithin(['a: 1', 'b: 2'], ', ', false) // => 'a: 1, b: 2' */
function joinedWithin(
  texts: readonly string[],
  separator: string,
  hasMore: boolean,
): string {
  const kept: string[] = []
  let length = 0
  for (const text of texts) {
    length += text.length + separator.length
    if (length > TEXT_LIMIT_CHARS) break
    kept.push(text)
  }
  return [
    ...kept,
    ...(hasMore || kept.length < texts.length ? [ELLIPSIS] : []),
  ].join(separator)
}
/** Takes the blanks out of a text. @example withoutBlanks('{ id: 7 }') // => '{id:7}' */
const withoutBlanks = (text: string): string => text.replace(/\s+/g, '')
/** The name of an array's element. */
const ELEMENT_NAME = /^\d+$/
/** What a JavaScript debugger writes for places of an array that hold nothing. Called by {@link writtenArrayOf}. @example emptyPlaces(2) // => ['empty × 2'] */
const emptyPlaces = (count: number): string[] =>
  // A size that a rule masked is no number.
  count > 0 ? [count === 1 ? 'empty' : `empty × ${count}`] : []
/**
 * Writes a JavaScript array from its recorded members, each element at its place.
 * Called by {@link writtenMembersOf}.
 * @param members - The elements by their index, `length`, and whatever else the debugger lists: other properties, or groups of a long array's elements.
 * @param isCut - Whether not every member was recorded.
 * @example writtenArrayOf([{ name: '2', value: "'item'", children: [] }, { name: 'length', value: '4', children: [] }], false) // => "(4) [empty × 2, 'item', empty]"
 */
function writtenArrayOf(
  members: readonly SnapshotVariable[],
  isCut: boolean,
): string {
  const size = members.find(({ name }) => name === 'length')?.value
  const elements = members.filter(({ name }) => ELEMENT_NAME.test(name))
  const hasMore =
    isCut || members.length > elements.length + (size === undefined ? 0 : 1)
  // A debugger lists elements in their order, so a gap between two of them holds nothing; behind the last one it says so only when all were recorded.
  const places = elements.flatMap((element, position) => {
    const before = position === 0 ? -1 : Number(elements[position - 1]!.name)
    return [
      ...emptyPlaces(Number(element.name) - before - 1),
      memberTextOf(element),
    ]
  })
  const behind = Number(size) - Number(elements.at(-1)?.name ?? -1) - 1
  const written = hasMore ? places : [...places, ...emptyPlaces(behind)]
  return `${size === undefined ? '' : `(${size}) `}[${joinedWithin(written, ', ', hasMore)}]`
}
/** Writes the recorded members of a variable. Called by {@link CheckedVariables.textOf}. @example writtenMembersOf(list, variables) // => '([page]="2")' for a Bash array */
function writtenMembersOf(
  { type = '', children, unavailable }: SnapshotVariable,
  variables: readonly SnapshotVariable[],
): string {
  const members = children
    .flatMap((child) => variables[child] ?? [])
    .filter(({ name }) => !INTERNAL_MEMBER.test(name))
  const hasMore = unavailable !== undefined
  if (type === 'Array') return writtenArrayOf(members, hasMore)
  // Bash: `([page]="2")`.
  if (type === 'array')
    return `(${joinedWithin(
      members.map((member) => `${member.name}=${memberTextOf(member)}`),
      ' ',
      hasMore,
    )})`
  const written = members.map(
    (member) => `${member.name}: ${memberTextOf(member)}`,
  )
  const className = type !== 'Object' && CLASS_NAME.test(type) ? `${type} ` : ''
  return `${className}{${joinedWithin(written, ', ', hasMore)}}`
}
