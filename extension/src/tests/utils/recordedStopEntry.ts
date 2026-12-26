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

/**
 * Builds a stop entry of a test history.
 * @param sequence - Its place in the journal; its time is ten times that.
 * @param options - The stopped function, file and line, the inspected values, and the variables of the stopped frame.
 * @example recordedStopEntry(3, { values: { tries: '1' } })
 */
export function recordedStopEntry(
  sequence: number,
  options: {
    functionName?: string
    path?: string
    line?: number
    values?: Record<string, string>
    scopes?: Parameters<typeof debuggerStateOf>[1]
  },
): RecordedStopEntry {
  const {
    functionName = 'poll',
    path = 'src/poll.ts',
    line = 9,
    values = {},
    scopes = [],
  } = options
  return {
    type: 'stop',
    sequence,
    elapsedMs: sequence * 10,
    index: 0,
    source: { path, hash: 'a'.repeat(64), line, column: 1 },
    frame: { name: functionName, line, column: 1 },
    facts: Object.entries(values).map(([path, display]) => ({
      path,
      mode: 'value' as const,
      display,
    })),
    debuggerSnapshot: debuggerStateOf(functionName, scopes),
  }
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
