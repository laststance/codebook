import type { NodeTestHistoryEntry } from '../../nodeTestHistorySchemas'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import type { CitableEvent } from '../../utils/recordingJournalScan'

/** A variable as a test writes it: its recorded text, or its text with its members. */
export type WrittenVariable =
  | string
  | {
      value: string
      type?: string
      members?: Record<string, WrittenVariable>
      unavailable?: string
    }

/** A scope as a test writes it: its name, its variables, and why some of them were not recorded, if any were not. */
export type WrittenScope = [
  name: string,
  variables: Record<string, WrittenVariable>,
  unavailable?: string,
]

/**
 * Builds the debugger state of a stop from nested names, so a test says what the stopped frame holds and nothing else.
 * Used by the figure tests, for a stop of any profile.
 * @param functionName - The stopped function.
 * @param scopes - Each scope with its variables, innermost first; a list, because two scopes can have one name.
 * @returns A snapshot whose parents stand before their members, as the capture writes it.
 * @example debuggerStateOf('poll', [['Block', { i: '2' }]]).variables // => [{ name: 'i', value: '2', children: [] }]
 */
export function debuggerStateOf(
  functionName: string,
  scopes: readonly WrittenScope[],
): ReplayDebugSnapshot {
  const variables: ReplayDebugSnapshot['variables'] = []
  const write = (written: Record<string, WrittenVariable>): number[] => {
    const places = Object.entries(written).map(([name, variable]) => {
      const {
        value,
        type,
        unavailable,
        members = {},
      } = typeof variable === 'string' ? { value: variable } : variable
      variables.push({
        name,
        value,
        ...(type === undefined ? {} : { type }),
        children: [],
        ...(unavailable === undefined ? {} : { unavailable }),
      })
      return { index: variables.length - 1, members }
    })
    for (const { index, members } of places) {
      const children = write(members)
      variables[index] = { ...variables[index]!, children }
    }
    return places.map(({ index }) => index)
  }
  const drawnScopes = scopes.map(([name, written, unavailable]) => ({
    name,
    variables: write(written),
    ...(unavailable === undefined ? {} : { unavailable }),
  }))
  return {
    version: 1,
    frames: [{ name: functionName, line: 1, column: 1, scopes: drawnScopes }],
    variables,
    limitations: [],
  }
}

/** A stop of a test history with what the figures read of it. */
export type RecordedStopEntry = Extract<NodeTestHistoryEntry, { type: 'stop' }>

/** What a test says of a stop; everything has a value of its own when it is left out. */
export type WrittenStop = {
  functionName?: string
  path?: string
  line?: number
  column?: number
  /** The executed text of the file, where the test asks what it says of the stop's place. */
  sourceText?: string
  values?: Record<string, string>
  scopes?: Parameters<typeof debuggerStateOf>[1]
  limitations?: string[]
}

/**
 * Builds a stop entry of a test history.
 * @param sequence - Its place in the journal; its time is ten times that.
 * @param options - The stopped function, file and place, the inspected values, and the variables of the stopped frame.
 * @example recordedStopEntry(3, { values: { tries: '1' } })
 */
export function recordedStopEntry(
  sequence: number,
  options: WrittenStop,
): RecordedStopEntry {
  const {
    functionName = 'poll',
    path = 'src/poll.ts',
    line = 9,
    column = 1,
    sourceText,
    values = {},
    scopes = [],
    limitations = [],
  } = options
  const hash = 'a'.repeat(64)
  const state = debuggerStateOf(functionName, scopes)
  return {
    type: 'stop',
    sequence,
    elapsedMs: sequence * 10,
    index: 0,
    source: { path, hash, line, column },
    frame: { name: functionName, line, column },
    facts: Object.entries(values).map(([path, display]) => ({
      path,
      mode: 'value' as const,
      display,
    })),
    debuggerSnapshot: {
      ...state,
      frames: state.frames.map((frame) => ({
        ...frame,
        line,
        column,
        ...(sourceText === undefined
          ? {}
          : { source: { text: sourceText, hash, line, name: path } }),
      })),
      limitations,
    },
  }
}

/** Gives the text of a file that is one function from line 1 to 40, for a test whose stops stand on several lines of it: only the text proves that they do. @example textOfFunction('poll').split('\n').length // => 40 */
export const textOfFunction = (name: string): string =>
  [
    `function ${name}() {`,
    ...Array.from({ length: 38 }, () => '  step()'),
    '}',
  ].join('\n')

/**
 * Builds the stops of one function whose text a test writes out: each stands where its mark stands, `/*1*\/` before the statement.
 * Used by the figure tests that ask whether two stops see one variable.
 * @param lines - The lines of the file; the marks stay in the recorded text, where they are comments.
 * @param stops - Each stop's mark with what it holds, in the order of the recording; two stops may name one mark, as in a loop.
 * @returns The stops with the sequences 2, 3, 4 and so on.
 * @example stopsAtMarks(['function poll() {', '  /*a*\/ wait()', '}'], [{ at: 'a', values: { tries: '1' } }])[0]?.source.line // => 2
 */
export function stopsAtMarks(
  lines: readonly string[],
  stops: readonly (WrittenStop & { at: string })[],
): RecordedStopEntry[] {
  const sourceText = lines.join('\n')
  return stops.map(({ at, ...stop }, index) => {
    const mark = `/*${at}*/ `
    const line = lines.findIndex((text) => text.includes(mark))
    if (line === -1) throw new Error(`The text has no mark ${mark}`)
    return recordedStopEntry(index + 2, {
      sourceText,
      ...stop,
      line: line + 1,
      column: lines[line]!.indexOf(mark) + mark.length + 1,
    })
  })
}

/** Lists the events a step or a figure may cite, as the store of a test history gives them. @example citableEventsOf([stop]).get(3) // => { type: 'stop', path: 'src/poll.ts', line: 9, sourceHash: 'aa…' } */
export const citableEventsOf = (
  stops: readonly RecordedStopEntry[],
): Map<number, CitableEvent> =>
  new Map(
    stops.map(({ sequence, source }) => [
      sequence,
      {
        type: 'stop' as const,
        sourceHash: source.hash,
        path: source.path,
        line: source.line,
      },
    ]),
  )
