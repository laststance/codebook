import { REDACTION_MASK } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { boundedClassNameOf } from './boundedClassNameOf'
import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import { isReplayValueStandIn } from './isReplayValueStandIn'

type SnapshotVariable = ReplayDebugSnapshot['variables'][number]

/** The most characters of one member and of all together: what a reader takes in beside the value's name; the debugger lists every member below it. */
const MEMBER_LIMIT_CHARS = 60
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
/** Says whether a masked snapshot hides what a variable holds. Called by {@link hidingVariablesOf}. @example isHiddenVariable({ name: 'value', value: '[masked]', children: [] }) // => true */
const isHiddenVariable = (variable: SnapshotVariable): boolean =>
  variable.value === REDACTION_MASK || isBareClassName(variable)

/**
 * Finds the variables that hold a hidden one, at any depth. A preview text of such a variable is not to be shown: a debugger writes it from the program's values, and it can spell what the snapshot hides below.
 * Called by {@link maskSavedDebugSnapshot} for the debugger's rows and by {@link maskInspections} for an inspected object.
 * @param variables - A masked snapshot's variables; a member stands behind the variable that holds it.
 * @returns The variables' indices.
 * @example hidingVariablesOf([{ name: 'entry', children: [1], … }, { name: 'value', value: '[masked]', children: [] }]) // => Set { 0 }
 */
export function hidingVariablesOf(
  variables: readonly SnapshotVariable[],
): Set<number> {
  const hiding = new Set<number>()
  for (let index = variables.length - 1; index >= 0; index--) {
    const holdsHidden = variables[index]!.children.some((child) => {
      const member = variables[child]
      return hiding.has(child) || (member && isHiddenVariable(member))
    })
    if (holdsHidden) hiding.add(index)
  }
  return hiding
}

/** Gives a member's own text: a value as it is recorded, and the sign of a function or an object, whose content stands below it. Called by {@link checkedMembersText}. @example memberTextOf({ name: 'store', value: '{…}', children: [4] }) // => '{…}' */
function memberTextOf({
  value,
  children,
  unavailable,
}: SnapshotVariable): string {
  if (value.startsWith(FUNCTION_SIGN)) return FUNCTION_SIGN
  const isOpen = children.length > 0 || unavailable !== undefined
  // A text can have members too, as Swift lists the parts of a String.
  if (isOpen && !/^["'`]/.test(value)) return '{…}'
  return cutToSavedTextLimit(value, MEMBER_LIMIT_CHARS, '…')
}
/** Joins texts as far as they fit, and says with an ellipsis that there are more. Called by {@link checkedMembersText}. @example joinedWithin(['a: 1', 'b: 2'], ', ', false) // => 'a: 1, b: 2' */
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
    ...(hasMore || kept.length < texts.length ? ['…'] : []),
  ].join(separator)
}
/**
 * Writes an object or an array from its recorded members, each of which the snapshot has masked by itself.
 *
 * Why it exists: a debugger's own preview, or an inspection of a whole object, is written from the program's values and can spell a member that only a neighbour, or a key the preview cut off, names a secret. A text that is made of checked members alone cannot, whatever the preview says.
 * Called by {@link maskSavedDebugSnapshot} and {@link maskInspections} for a variable of {@link hidingVariablesOf}.
 * @param variable - The variable, of a masked snapshot.
 * @param variables - The snapshot's variables.
 * @param text - What the debugger or the inspection wrote of it: it is kept when it says the same but for its blanks.
 * @returns The text in the form its language's debugger uses; an ellipsis stands for members that do not fit or were not recorded.
 * @example checkedMembersText(entry, snapshot.variables, "{value: 'opaque-runtime-7', …}") // => "{value: [masked], key: 'session'}"
 */
export function checkedMembersText(
  variable: SnapshotVariable,
  variables: readonly SnapshotVariable[],
  text: string,
): string {
  const checked = writtenMembersOf(variable, variables)
  return withoutBlanks(text) === withoutBlanks(checked) ? text : checked
}
/** Takes the blanks out of a text. @example withoutBlanks('{ id: 7 }') // => '{id:7}' */
const withoutBlanks = (text: string): string => text.replace(/\s+/g, '')
/** Writes the recorded members of a variable. Called by {@link checkedMembersText}. @example writtenMembersOf(list, snapshot.variables) // => '([page]="2")' for a Bash array */
function writtenMembersOf(
  { type = '', children, unavailable }: SnapshotVariable,
  variables: readonly SnapshotVariable[],
): string {
  const members = children
    .flatMap((child) => variables[child] ?? [])
    .filter(({ name }) => !INTERNAL_MEMBER.test(name))
  const hasMore = unavailable !== undefined
  // Bash: `([page]="2")`.
  if (type === 'array')
    return `(${joinedWithin(
      members.map((member) => `${member.name}=${memberTextOf(member)}`),
      ' ',
      hasMore,
    )})`
  if (type === 'Array') {
    const size = members.find(({ name }) => name === 'length')?.value
    const elements = members
      .filter(({ name }) => /^\d+$/.test(name))
      .map(memberTextOf)
    return `${size === undefined ? '' : `(${size}) `}[${joinedWithin(elements, ', ', hasMore)}]`
  }
  const written = members.map(
    (member) => `${member.name}: ${memberTextOf(member)}`,
  )
  const className = type !== 'Object' && CLASS_NAME.test(type) ? `${type} ` : ''
  return `${className}{${joinedWithin(written, ', ', hasMore)}}`
}
