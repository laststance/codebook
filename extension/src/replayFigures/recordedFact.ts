import { REDACTION_MASK } from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { isReplayValueStandIn } from '../utils/isReplayValueStandIn'
import { maskFactString } from '../utils/maskFactString'
import { stripTerminalControls } from '../utils/stripTerminalControls'

import type { RecordedStop } from './recordedStops'

type Variable = ReplayDebugSnapshot['variables'][number]

/** A recorded variable with every way a path may write its name. */
type NamedVariable = { variable: Variable; names: readonly string[] }
/** A variable of the stopped frame, with the one name that tells it apart there. */
type FrameVariable = NamedVariable & { ownName: string; scope: string }

/** One value as the run's inspection and as the debugger's variables write it; either can be missing, and the two can write the same value differently. */
export type FactReadings = { inspected?: string; variables?: string }
/** What a stop holds at a path. */
export type RecordedFact =
  | {
      status: 'recorded'
      text: string
      type?: string
      /** The scope the variable stands in, or that the run inspected the path itself. */
      scope: string
      /** The value as each record of the stop writes it, for a comparison with another stop ({@link isOtherValue}). */
      readings: FactReadings
    }
  /** Several values stand at the path; `names` tells them apart, where they can be. */
  | { status: 'ambiguous'; names: string[] }
  /** No value stands at the path; `isNamed` when the stop names it and says that its value was not recorded ({@link isReplayValueStandIn}). */
  | { status: 'missing'; isNamed?: true }

/** The name LLDB gives a variable whose name stands twice in a function: with its line, `reading (line 361)`, or with its file, `next @ ActingRules.swift:154`. */
const SHADOWED_NAME = /^(.+?)(?: \(line \d+\)| @ .+:\d+)$/

/** Lists the ways a path may write a member: `[0]` also as `0`, `name` also as `["name"]`. Called by {@link membersOf}. @example memberNamesOf('[0]') // => ['[0]', '0'] */
const memberNamesOf = (name: string): string[] =>
  name.startsWith('[') && name.endsWith(']')
    ? [name, name.slice(1, -1)]
    : [name, `[${name}]`, `["${name}"]`, `['${name}']`]
/** Names the members recorded inside a variable. @example membersOf(card, snapshot).map(({ names }) => names[0]) // => ['origin', 'size'] */
const membersOf = (
  variable: Variable,
  snapshot: ReplayDebugSnapshot,
): NamedVariable[] =>
  variable.children.flatMap((index) => {
    const member = snapshot.variables[index]
    return member
      ? [{ variable: member, names: memberNamesOf(member.name) }]
      : []
  })

/** The variables of the stopped frame with their scopes; a scope whose name stands twice is numbered. Called by {@link frameVariablesOf}. @example scopedVariablesOf(stop)[0] // => { variable: { name: 'i', … }, scope: 'Block: poll' } */
function scopedVariablesOf({ snapshot }: RecordedStop) {
  const uses = new Map<string, number>()
  return (snapshot.frames[0]?.scopes ?? []).flatMap((scope) => {
    const use = (uses.get(scope.name) ?? 0) + 1
    uses.set(scope.name, use)
    const name = use === 1 ? scope.name : `${scope.name} (${use})`
    return scope.variables.flatMap((index) => {
      const variable = snapshot.variables[index]
      return variable ? [{ variable, scope: name }] : []
    })
  })
}
/**
 * Names the variables of the stopped frame. A name that stands in several scopes gets the name of its scope, `i @ Block: poll`, so that a record can tell them apart as it does with the names LLDB gives.
 * Called by {@link recordedFactAt} and {@link namesHeldBy}.
 * @example frameVariablesOf(stop).map(({ ownName }) => ownName) // => ['i @ Block: poll', 'i @ Local: poll', 'tries']
 */
function frameVariablesOf(stop: RecordedStop): FrameVariable[] {
  const scoped = scopedVariablesOf(stop)
  const uses = new Map<string, number>()
  for (const { variable } of scoped)
    uses.set(variable.name, (uses.get(variable.name) ?? 0) + 1)
  return scoped.map(({ variable, scope }) => {
    const { name } = variable
    const ownName = uses.get(name) === 1 ? name : `${name} @ ${scope}`
    return { variable, scope, ownName, names: [ownName, name] }
  })
}

/** Gives what of a path is left behind a name, or undefined when the path does not go through it. Names can hold a dot, so a path is never cut at one. @example pathBehind('card.origin.x', 'card') // => 'origin.x' */
function pathBehind(path: string, name: string): string | undefined {
  if (path === name) return ''
  const isThroughName =
    name.length > 0 &&
    path.startsWith(name) &&
    /^[.[]/.test(path.slice(name.length))
  return isThroughName ? path.slice(name.length).replace(/^\./, '') : undefined
}
/** Finds every variable a path leads to from the given ones. Called by {@link variablesAt} and, for members, by itself. @example reachedFrom(candidates, 'card.origin.x', snapshot).length // => 1 */
function reachedFrom<Candidate extends NamedVariable>(
  candidates: readonly Candidate[],
  path: string,
  snapshot: ReplayDebugSnapshot,
): { from: Candidate; variable: Variable }[] {
  return candidates.flatMap((from) => {
    const rest = from.names
      .map((name) => pathBehind(path, name))
      .find((left) => left !== undefined)
    if (rest === undefined) return []
    if (rest === '') return [{ from, variable: from.variable }]
    return reachedFrom(membersOf(from.variable, snapshot), rest, snapshot).map(
      ({ variable }) => ({ from, variable }),
    )
  })
}
/** Finds the variables of the stopped frame a path leads to: by their recorded names, else by the name before the line LLDB adds to it. Called by {@link recordedFactAt} and {@link holderOf}. @example variablesAt(stop, 'reading').length // => 2 for “reading (line 359)” and “reading (line 361)” */
function variablesAt(stop: RecordedStop, path: string) {
  const variables = frameVariablesOf(stop)
  const reached = reachedFrom(variables, path, stop.snapshot)
  if (reached.length > 0) return reached
  const shadowed = variables.flatMap((entry) => {
    const name = SHADOWED_NAME.exec(entry.variable.name)?.[1]
    return name === undefined ? [] : [{ ...entry, names: [name] }]
  })
  return reachedFrom(shadowed, path, stop.snapshot)
}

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
 * @param stop - A stop {@link recordedStopsOf} read, so its values are masked already; a variable's text is masked once more after its controls are gone.
 * @param path - The path as the record writes it, such as `card.origin.x`, `times[0]` or `reading (line 361)`.
 * @returns
 * - `recorded` with the text, its type where one is recorded, and its scope
 * - `ambiguous` when several variables stand at the path
 * - `missing` when the stop holds none, or only a text that stands for one
 * @example recordedFactAt(stop, 'card.origin.x') // => { status: 'recorded', text: '900', type: 'Double', scope: 'Locals', readings: { variables: '900' } }
 */
export function recordedFactAt(stop: RecordedStop, path: string): RecordedFact {
  const inspected = inspectedFactAt(stop, path)
  const reached = variablesAt(stop, path)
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
  const text = shownTextOf(first.variable)
  const { type } = first.variable
  return {
    status: 'recorded',
    text,
    ...(type === undefined ? {} : { type: stripTerminalControls(type) }),
    scope: stripTerminalControls(first.from.scope),
    readings: { variables: text },
  }
}
/** Gives a variable's recorded text without controls, masked after they are gone. @example shownTextOf({ name: 'x', value: '900', children: [] }) // => '900' */
const shownTextOf = ({ value }: Variable): string =>
  maskFactString(stripTerminalControls(value))
/**
 * Adds what the debugger's variables hold at an inspected path. They hide a value by its name and its neighbours too, and a figure hides what either record hides.
 * Called by {@link recordedFactAt}.
 * @example withVariable(inspected, variablesAt(stop, 'token')).text // => '[masked]'
 */
function withVariable(
  inspected: Extract<RecordedFact, { status: 'recorded' }>,
  reached: readonly { variable: Variable }[],
): RecordedFact {
  if (reached.some(({ variable }) => variable.value === REDACTION_MASK))
    return {
      ...inspected,
      text: REDACTION_MASK,
      readings: { inspected: REDACTION_MASK },
    }
  const [only] = reached
  return reached.length === 1 && only && !isReplayValueStandIn(only.variable)
    ? {
        ...inspected,
        readings: {
          ...inspected.readings,
          variables: shownTextOf(only.variable),
        },
      }
    : inspected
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

/** Finds the deepest variable a path does go through, for the names inside it. Called by {@link namesHeldBy}. @example holderOf(stop, 'card.orign.x')?.name // => 'card' */
function holderOf(stop: RecordedStop, path: string): Variable | undefined {
  const outer = path.replace(/(?:\.[^.[]*|\.?\[[^\]]*\]?)$/, '')
  if (outer === path || outer === '') return undefined
  const reached = variablesAt(stop, outer)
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
    ...frameVariablesOf(stop).flatMap(({ ownName, variable }) =>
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
