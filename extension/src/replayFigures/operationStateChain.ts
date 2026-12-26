import { z } from 'zod'

import { REDACTION_MASK } from '../constants'

import { createVariableCheck } from './createVariableCheck'
import {
  cellOf,
  checkOneEach,
  checkOrder,
  isPlainValue,
  momentOf,
  shownCellOf,
  stopAt,
  type FigureCell,
  type FigureMoment,
  type ReadCell,
  type Report,
  type StopsBySequence,
} from './figureParts'
import {
  cellViewOf,
  momentViewOf,
  shownWords,
  tellCell,
  type FigureCellView,
  type FigureMomentView,
  type FigurePositions,
  type MaskText,
} from './figureViews'
import {
  isOtherValue,
  recordedMembersAt,
  type RecordedMember,
} from './recordedFact'
import type { RecordedStop } from './recordedStops'
import {
  commonFields,
  factPath,
  plainText,
  stopSequence,
  TEXT_LIMITS,
} from './recordFields'
import { SHOWN_VALUE_CHARS, startOfText } from './startOfText'

/** The most characters of an operation, which is written as the call it is. */
const OPERATION_CHARS = 60
/** The most members of one state a figure shows, and the most characters of each. */
const SHOWN_MEMBERS = { count: 12, chars: 40 }

/** 動作イメージ: one thing after each of several operations, from top to bottom. It has one path for all stops: a value that goes on under another name is a 運搬型. */
export const operationStateChainSchema = z.strictObject({
  ...commonFields,
  kind: z.literal('operation-state-chain'),
  fact: factPath,
  states: z
    .array(
      z.strictObject({
        stop: stopSequence,
        operation: plainText(OPERATION_CHARS).optional(),
        note: plainText(TEXT_LIMITS.note).optional(),
        gap: z.boolean().optional(),
      }),
    )
    .min(2)
    .max(8),
})
type OperationStateChainRecord = z.infer<typeof operationStateChainSchema>
/** One member of a state: an element of a list, or a field of an object with its name. */
type StateMember = {
  name?: string
  text: string
  /** Set when the state before does not hold it so. */
  isNew?: true
}
/** What a state adds to its moment and its value, in the figure and on the page. */
type StateWords = {
  operation?: string
  note?: string
  /** The members of a list or an object; absent for every other value, whose `cell` is the state. */
  members?: StateMember[]
  /** How many members the figure leaves out. */
  more?: number
  /** Set where members stand without a comparison: without it, a state in which nothing is marked says that the operation added and changed nothing. */
  isNotCompared?: true
}
/** A 動作イメージ figure with its recorded states. */
export type OperationStateChainFigure = Pick<
  OperationStateChainRecord,
  'kind' | 'id' | 'title' | 'point' | 'fact'
> & { states: (FigureMoment & StateWords & { cell: FigureCell })[] }
/** A 動作イメージ figure as the page draws it. */
export type OperationStateChainView = Pick<
  OperationStateChainRecord,
  'kind' | 'id' | 'title' | 'point' | 'fact'
> & { states: (FigureMomentView & StateWords & { cell: FigureCellView })[] }

/** Refuses a chain that does not go state, operation, state. Called by {@link resolveOperationStateChain}. @example checkChain(record, report) // notes “states[1].operation: is missing. …” */
function checkChain(
  { states }: OperationStateChainRecord,
  report: Report,
): void {
  states.forEach(({ operation }, state) => {
    if (state === 0 && operation !== undefined)
      report.add(
        'states[0].operation',
        'stands before the first state. Take it out, or cite a stop before it first.',
      )
    if (state > 0 && operation === undefined)
      report.add(
        `states[${state}].operation`,
        'is missing. Write what ran between the state before and this one.',
      )
  })
  if (states.filter(({ gap }) => !gap).length < 2)
    report.add('states', 'at least two states need a recorded value.')
}
/** Reads the members of a state that is a list or an object, when the recording holds all of them. Called by {@link resolveOperationStateChain}. @example membersAt(stop, 'history', cell) // => [{ text: "'/'" }, { text: "'/list'" }] */
function membersAt(
  stop: RecordedStop,
  fact: string,
  cell: ReadCell,
): readonly RecordedMember[] | undefined {
  const hasMembers =
    'text' in cell && cell.text !== REDACTION_MASK && !isPlainValue(cell.text)
  return hasMembers ? recordedMembersAt(stop, fact) : undefined
}
/** Says whether a member is not in the state before, or not so. Two members whose names are hidden in part can be two of one name, so nothing is said of them. Called by {@link shownMembersOf}. @example isNewMember({ name: '1', text: "'/list'" }, [{ name: '0', text: "'/'" }]) // => true */
function isNewMember(
  { name, text }: RecordedMember,
  before: readonly RecordedMember[],
): boolean {
  if (name.includes(REDACTION_MASK)) return false
  const earlier = before.find((member) => member.name === name)
  return (
    !earlier || isOtherValue({ variables: earlier.text }, { variables: text })
  )
}
/** Gives the members of a state a figure shows, each whole until it leaves for its reader ({@link startOfText}), with a mark on each that the state before does not hold so. Called by {@link resolveOperationStateChain}. @param before - The members of the state before, where the recording proves that both are one variable. @example shownMembersOf([{ name: '1', text: "'/list'", isElement: true }], []) // => { members: [{ text: "'/list'", isNew: true }] } */
function shownMembersOf(
  members: readonly RecordedMember[],
  before: readonly RecordedMember[] | undefined,
): Pick<StateWords, 'members' | 'more'> {
  const more = members.length - SHOWN_MEMBERS.count
  return {
    members: members.slice(0, SHOWN_MEMBERS.count).map((member) => ({
      ...(member.isElement ? {} : { name: member.name }),
      text: member.text,
      ...(before && isNewMember(member, before) ? { isNew: true } : {}),
    })),
    ...(more > 0 ? { more } : {}),
  }
}
/** What a stop holds of the thing a chain is about. */
type HeldThing = {
  stop: RecordedStop | undefined
  cell: ReadCell | undefined
  members: readonly RecordedMember[] | undefined
}
/**
 * Draws one state with its members, and says of a later one whose members stand without a comparison that it has none.
 * Called by {@link resolveOperationStateChain}.
 * @param words - The operation before the state, which every state but the first has, and its note.
 * @param held - What its stop holds.
 * @param before - The members of the state before, where the recording proves that both are one variable.
 * @returns None for a stop that could not be read, which is refused already.
 * @example drawnStateOf({ operation: 'back()' }, held, undefined)[0]?.isNotCompared // => true
 */
function drawnStateOf(
  {
    operation,
    note,
  }: Pick<OperationStateChainRecord['states'][number], 'operation' | 'note'>,
  { stop, cell, members }: Partial<HeldThing> = {},
  before: readonly RecordedMember[] | undefined,
): OperationStateChainFigure['states'] {
  if (!stop || !cell) return []
  const words = {
    ...(operation === undefined ? {} : { operation }),
    ...(note === undefined ? {} : { note }),
  }
  const state = { ...momentOf(stop), ...words, cell: shownCellOf(cell, false) }
  if (!members) return [state]
  const isNotCompared = operation !== undefined && before === undefined
  return [
    {
      ...state,
      ...shownMembersOf(members, before),
      ...(isNotCompared ? { isNotCompared } : {}),
    },
  ]
}
/** Reads the states of a 動作イメージ figure. Called by {@link resolveExplainer}. @example resolveOperationStateChain(record, stops, report).states[1]?.members // => [{ text: "'/'" }, { text: "'/list'", isNew: true }] */
export function resolveOperationStateChain(
  record: OperationStateChainRecord,
  stops: StopsBySequence,
  report: Report,
): OperationStateChainFigure {
  const { kind, id, title, point, fact, states } = record
  const cited = states.map(({ stop }, state) =>
    stopAt(stop, `states[${state}]`, stops, report),
  )
  checkOrder(cited, 'states', report)
  checkOneEach(states, 'states', report)
  checkChain(record, report)
  const isOneVariable = createVariableCheck()
  const read = states.map(({ gap }, state) => {
    const stop = cited[state]
    const cell =
      stop &&
      cellOf({ fact, isGap: gap ?? false, stop }, `states[${state}]`, report)
    return { stop, cell, members: cell && membersAt(stop, fact, cell) }
  })
  return {
    ...{ kind, id, title, point, fact },
    states: states.flatMap((words, state) => {
      const here = read[state]
      const above = read[state - 1]
      const before =
        here?.stop && above?.stop && isOneVariable(above.stop, here.stop, fact)
          ? above.members
          : undefined
      return drawnStateOf(words, here, before)
    }),
  }
}

/** Gives a 動作イメージ figure its form for the page. Called by {@link figureViewOf}. @example viewOfOperationStateChain(figure, positions).states[1]?.operation // => "pushState('/list')" */
export const viewOfOperationStateChain = (
  { kind, id, title, point, fact, states }: OperationStateChainFigure,
  positions: FigurePositions,
): OperationStateChainView => ({
  ...{ kind, id },
  ...shownWords({ title, point, fact }),
  states: states.map(
    ({ operation, note, cell, members, more, isNotCompared, ...moment }) => ({
      ...momentViewOf(moment, positions),
      ...shownWords({
        ...(operation === undefined ? {} : { operation }),
        ...(note === undefined ? {} : { note }),
      }),
      cell: cellViewOf(cell, SHOWN_VALUE_CHARS['operation-state-chain']),
      ...(members
        ? {
            members: members.map((member) => ({
              ...member,
              text: startOfText(member.text, SHOWN_MEMBERS.chars),
            })),
          }
        : {}),
      ...(more === undefined ? {} : { more }),
      ...(isNotCompared ? { isNotCompared } : {}),
    }),
  ),
})
/** Writes a state as the answer to a chat tells it. Called by {@link tellOperationStateChain}. @example tellState('history', state, maskText) // => "history = '/' | '/list' (new)" */
function tellState(
  fact: string,
  {
    cell,
    members,
    more,
    isNotCompared,
  }: OperationStateChainFigure['states'][number],
  maskText: MaskText,
): string {
  if (!members)
    return tellCell(fact, cell, {
      most: SHOWN_VALUE_CHARS['operation-state-chain'],
      maskText,
    })
  const shown = members.map(
    ({ name, text, isNew }) =>
      `${name === undefined ? '' : `${name}: `}${startOfText(maskText(text), SHOWN_MEMBERS.chars)}${isNew ? ' (new)' : ''}`,
  )
  return `${fact} = ${shown.length > 0 ? shown.join(' | ') : 'empty'}${more === undefined ? '' : ` and ${more} more`}${isNotCompared ? '; not compared with the state before' : ''}`
}
/** Tells a 動作イメージ figure state by state. Called by {@link drawnFigureOf}. @example tellOperationStateChain(figure, maskText)[1] // => "stop 4 after pushState('/list'): history = '/' | '/list' (new)" */
export const tellOperationStateChain = (
  { fact, states }: OperationStateChainFigure,
  maskText: MaskText,
): string[] =>
  states.map(
    (state) =>
      `stop ${state.stop}${state.operation === undefined ? '' : ` after ${state.operation}`}: ${tellState(fact, state, maskText)}`,
  )
