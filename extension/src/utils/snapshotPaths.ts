import { REDACTION_MASK } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { maskFactString } from './maskFactString'
import { plainPhpMemberName } from './plainPhpMemberName'
import { stripTerminalControls } from './stripTerminalControls'

/** A variable as a snapshot holds it. */
export type SnapshotVariable = ReplayDebugSnapshot['variables'][number]

/** A recorded variable with every way a path may write its name. */
type NamedVariable = { variable: SnapshotVariable; names: readonly string[] }
/** A variable of the stopped frame, with the one name that tells it apart there. */
export type FrameVariable = NamedVariable & {
  ownName: string
  scope: string
  /** The place of its scope among the frame's, 0 for the innermost. */
  scopeIndex: number
}
/** Where a path leads in the recorded variables. */
export type Way = {
  /** The variable of the stopped frame it begins at. */
  from: FrameVariable
  /** The variable it ends at, or the last one before the recording holds no more of it. */
  variable: SnapshotVariable
  /** Whether the path ends there. */
  isWhole: boolean
  /** Set when a name on the way is masked in part, so that the path only may lead there. */
  isGuess?: true
}

/** The name LLDB gives a variable whose name stands twice in a function: with its line, `reading (line 361)`, or with its file, `next @ LayoutRules.swift:154`. */
const SHADOWED_NAME = /^(.+?)(?: \(line \d+\)| @ .+:\d+)$/

/** Lists the ways a path may write a member: `[0]` also as `0`, `name` also as `["name"]`, and a PHP property that is not public also without its visibility. Called by {@link membersOf}. @example memberNamesOf('[0]') // => ['[0]', '0'] */
function memberNamesOf(name: string): string[] {
  if (name.startsWith('[') && name.endsWith(']'))
    return [name, name.slice(1, -1)]
  const plain = plainPhpMemberName(name)
  return [
    name,
    `[${name}]`,
    `["${name}"]`,
    `['${name}']`,
    ...(plain === name ? [] : [plain]),
  ]
}
/** Names the members recorded inside a variable. @example membersOf(card, snapshot).map(({ names }) => names[0]) // => ['origin', 'size'] */
export const membersOf = (
  variable: SnapshotVariable,
  snapshot: ReplayDebugSnapshot,
): NamedVariable[] =>
  variable.children.flatMap((index) => {
    const member = snapshot.variables[index]
    return member
      ? [{ variable: member, names: memberNamesOf(member.name) }]
      : []
  })

/** The variables of the stopped frame with their scopes; a scope whose name stands twice is numbered. Called by {@link frameVariablesOf}. @example scopedVariablesOf(snapshot)[0] // => { variable: { name: 'i', … }, scope: 'Block: poll', scopeIndex: 0 } */
function scopedVariablesOf(snapshot: ReplayDebugSnapshot) {
  const uses = new Map<string, number>()
  return (snapshot.frames[0]?.scopes ?? []).flatMap((scope, scopeIndex) => {
    const use = (uses.get(scope.name) ?? 0) + 1
    uses.set(scope.name, use)
    const name = use === 1 ? scope.name : `${scope.name} (${use})`
    return scope.variables.flatMap((index) => {
      const variable = snapshot.variables[index]
      return variable ? [{ variable, scope: name, scopeIndex }] : []
    })
  })
}
/**
 * Names the variables of the stopped frame. A name that stands in several scopes gets the name of its scope, `i @ Block: poll`, so that a record can tell them apart as it does with the names LLDB gives.
 * Called by {@link waysTo}, {@link rootsOf} and {@link namesHeldBy}.
 * @example frameVariablesOf(snapshot).map(({ ownName }) => ownName) // => ['i @ Block: poll', 'i @ Local: poll', 'tries']
 */
export function frameVariablesOf(
  snapshot: ReplayDebugSnapshot,
): FrameVariable[] {
  const scoped = scopedVariablesOf(snapshot)
  const uses = new Map<string, number>()
  for (const { variable } of scoped)
    uses.set(variable.name, (uses.get(variable.name) ?? 0) + 1)
  return scoped.map(({ variable, scope, scopeIndex }) => {
    const { name } = variable
    const ownName = uses.get(name) === 1 ? name : `${name} @ ${scope}`
    return { variable, scope, scopeIndex, ownName, names: [ownName, name] }
  })
}

/** What stands between two names of a path: `.`, `[`, or `->` of PHP. */
const STEP_SIGN = /^(?:[.[]|->)/
/** Gives what of a path is left behind a name, or undefined when the path does not go through it. Names can hold a dot, so a path is never cut at one. @example pathBehind('card.origin.x', 'card') // => 'origin.x' */
function pathBehind(path: string, name: string): string | undefined {
  if (path === name) return ''
  const isThroughName =
    name.length > 0 &&
    path.startsWith(name) &&
    STEP_SIGN.test(path.slice(name.length))
  return isThroughName
    ? path.slice(name.length).replace(/^(?:\.|->)/, '')
    : undefined
}
/** The first step of a path: `entry` of `entry.value`, `[0]` of `[0].id`. */
const FIRST_STEP = /^(?:\[[^\]]*\]|[^.[]+)/
/**
 * Says whether a step can be a name that is masked in part: what is left of the name stands in the step, in its order. Each part is looked for once, behind the one before it, so a name of many masks costs no more than its length.
 * Called by {@link pathBehindMasked}.
 * @example canBeName('entry', ['', 'ntry']) // => true for `[masked]ntry`
 */
function canBeName(step: string, parts: readonly string[]): boolean {
  const [first = '', ...rest] = parts
  const last = rest.pop() ?? ''
  if (!step.startsWith(first)) return false
  let from = first.length
  for (const part of rest) {
    const at = step.indexOf(part, from)
    if (at === -1) return false
    from = at + part.length
  }
  return step.length - last.length >= from && step.endsWith(last)
}
/**
 * Gives what of a path is left behind a name that is masked in part, such as `[masked]ntry` for `entry`; the masked letters stand for any of one step.
 * Called by {@link waysFrom} where no variable has the step's own name.
 * @example pathBehindMasked('entry.value', '[masked]ntry') // => 'value'
 */
function pathBehindMasked(path: string, name: string): string | undefined {
  if (!name.includes(REDACTION_MASK)) return undefined
  const step = FIRST_STEP.exec(path)?.[0]
  return step && canBeName(step, name.split(REDACTION_MASK))
    ? pathBehind(path, step)
    : undefined
}
/** The value a JavaScript debugger shows for a getter; what it gives stands below it, under the same name. */
export const GETTER_VALUE = '(...)'
/** Names what stands inside a variable for a path that goes on through it: its members, and those of what a getter gives. Called by {@link waysFrom}. @example insideOf(getter, snapshot).map(({ names }) => names[0]) // => ['config', 'key', 'value'] */
function insideOf(
  variable: SnapshotVariable,
  snapshot: ReplayDebugSnapshot,
): NamedVariable[] {
  const members = membersOf(variable, snapshot)
  const [given] = members
  return given && variable.value === GETTER_VALUE
    ? [...members, ...membersOf(given.variable, snapshot)]
    : members
}
/** Follows a path from the given variables as far as the recording holds it. Called by {@link waysTo} and, for members, by itself. @example waysFrom(frameVariablesOf(snapshot), 'card.origin.x', snapshot).length // => 1 */
function waysFrom<Candidate extends NamedVariable>(
  candidates: readonly Candidate[],
  path: string,
  snapshot: ReplayDebugSnapshot,
): (Omit<Way, 'from'> & { from: Candidate })[] {
  const reading = (behind: typeof pathBehind) =>
    candidates.flatMap((from) => {
      const rest = from.names
        .map((name) => behind(path, name))
        .find((left) => left !== undefined)
      return rest === undefined ? [] : [{ from, rest }]
    })
  const named = reading(pathBehind)
  const guess = named.length > 0 ? {} : { isGuess: true as const }
  const steps = named.length > 0 ? named : reading(pathBehindMasked)
  return steps.flatMap(({ from, rest }) => {
    const { variable } = from
    if (rest === '') return [{ from, variable, isWhole: true, ...guess }]
    const inside = waysFrom(insideOf(variable, snapshot), rest, snapshot)
    return inside.length > 0
      ? inside.map((way) => ({ ...way, from, ...guess }))
      : [{ from, variable, isWhole: false, ...guess }]
  })
}
/** Whether a way leads to the very variable the path names. @example isFound({ from, variable, isWhole: true }) // => true */
export const isFound = ({ isWhole, isGuess }: Way): boolean =>
  isWhole && !isGuess
/** Names the variables whose names LLDB gave their lines by the names the source has. Called by {@link waysTo} and {@link rootsOf}. @example shadowedAmong(variables).map(({ names }) => names) // => [['reading'], ['reading']] */
const shadowedAmong = (variables: readonly FrameVariable[]): FrameVariable[] =>
  variables.flatMap((entry) => {
    const name = SHADOWED_NAME.exec(entry.variable.name)?.[1]
    return name === undefined ? [] : [{ ...entry, names: [name] }]
  })
/**
 * Follows a path into the variables of the stopped frame: by their recorded names, else by the name before the line LLDB adds to it.
 * Called by {@link maskInspections} and {@link variablesAt}.
 * @returns Every way with how far it goes; none when no variable of the frame begins the path.
 * @example waysTo(snapshot, 'entry.value.id')[0]?.isWhole // => false where `value` is masked
 */
export function waysTo(snapshot: ReplayDebugSnapshot, path: string): Way[] {
  const variables = frameVariablesOf(snapshot)
  const ways = waysFrom(variables, path, snapshot)
  return ways.some(isFound)
    ? ways
    : [...ways, ...waysFrom(shadowedAmong(variables), path, snapshot)]
}
/**
 * Finds the variables of the stopped frame a path can begin with, innermost first: by their names, else by the name before the line LLDB adds to it.
 * Called by {@link createVariableCheck}, which asks for the scope a name is bound in.
 * @returns None when the recording does not hold the variable.
 * @example rootsOf(snapshot, 'card.origin.x').map(({ ownName }) => ownName) // => ['card']
 */
export function rootsOf(
  snapshot: ReplayDebugSnapshot,
  path: string,
): FrameVariable[] {
  const variables = frameVariablesOf(snapshot)
  const beginning = (candidates: readonly FrameVariable[]) =>
    candidates.filter(({ names }) =>
      names.some((name) => pathBehind(path, name) !== undefined),
    )
  const named = beginning(variables)
  return named.length > 0 ? named : beginning(shadowedAmong(variables))
}
/** Gives the variable that holds a value: for a getter what it gave, which stands below it. Called by {@link variablesAt} and for each member a figure reads. @returns The getter itself, with {@link GETTER_VALUE}, when it gave nothing. @example openedOf(total, snapshot).value // => '42' for a getter `total` */
export function openedOf(
  variable: SnapshotVariable,
  snapshot: ReplayDebugSnapshot,
): SnapshotVariable {
  if (variable.value !== GETTER_VALUE) return variable
  return (
    membersOf(variable, snapshot).find(
      (given) => given.variable.name === variable.name,
    )?.variable ?? variable
  )
}
/** Says whether a way that ends early hides one that was found: a variable of the same name further in, or at the same place, is the one the source means, although the recording holds less of it. Called by {@link variablesAt}. @example hides(inner, outer) // => true for the `item` of a block before the function's own */
const hides = (early: Way, found: Way): boolean =>
  !early.isWhole &&
  !early.isGuess &&
  early.from !== found.from &&
  early.from.scopeIndex <= found.from.scopeIndex &&
  early.from.names.some((name) => found.from.names.includes(name))
/**
 * Finds the variables of the stopped frame a path leads to, a getter by the value it gave.
 * Called by {@link recordedFactAt} and {@link namesHeldBy}.
 * @returns None when no way ends at the path. A variable that hides a found one stands before it, so that the path reads as one of several and its author names the variable that is meant.
 * @example variablesAt(snapshot, 'reading').length // => 2 for “reading (line 359)” and “reading (line 361)”
 */
export function variablesAt(
  snapshot: ReplayDebugSnapshot,
  path: string,
): Way[] {
  const ways = waysTo(snapshot, path)
  const reached = ways.filter(isFound)
  // What the article asks for can stand under its whole path beside the variable it is a member of (Bash, PHP): one value, recorded twice.
  const asked = reached.filter(
    ({ from, variable }) => from.variable === variable && from.ownName === path,
  )
  const found = asked.length === 1 ? asked : reached
  return [
    ...ways.filter((early) => found.some((way) => hides(early, way))),
    ...found,
  ].map((way) => ({ ...way, variable: openedOf(way.variable, snapshot) }))
}

/** Gives a variable's recorded text without controls, masked after they are gone. Called by {@link recordedFactAt} and {@link maskInspections}. @example shownTextOf({ name: 'x', value: '900', children: [] }) // => '900' */
export const shownTextOf = ({ value }: SnapshotVariable): string =>
  maskFactString(stripTerminalControls(value))
