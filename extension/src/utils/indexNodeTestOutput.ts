import type { BashScriptEndEntry } from '../bashScriptHistorySchemas'
import type { OutputChannel } from '../domainTypes'
import type { NodeScriptEndEntry } from '../nodeScriptHistorySchemas'
import type { NodeServerHistoryEntry } from '../nodeServerHistorySchemas'
import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'
import type { PhpTestEndEntry } from '../phpTestHistorySchemas'
import type { RustBinEndEntry } from '../rustBinHistorySchemas'
import type { RustTestEndEntry } from '../rustTestHistorySchemas'
import type { SwiftTestEndEntry } from '../swiftTestHistorySchemas'

import { countCodePoints } from './countCodePoints'
import { isNodeInspectorLine } from './isNodeInspectorLine'
import { isSurrogatePairAt } from './isSurrogatePairAt'
import { nodeTestOutputLineCost } from './nodeTestOutputLineCost'
import { stripTerminalControlsAcross } from './stripTerminalControls'

/** The journal entries whose output the index reads: a test's, a server's, or a script's, Rust test's or Rust binary's own `end` (which those replays keep among their events and which carries no output). */
type OutputReadableEntry =
  | NodeTestHistoryIndex['entries'][number]
  | NodeServerHistoryEntry
  | NodeScriptEndEntry
  | RustTestEndEntry
  | RustBinEndEntry
  | SwiftTestEndEntry
  | BashScriptEndEntry
  | PhpTestEndEntry

/** One line of a test's recorded output, as the Application pane shows it: the channel that wrote it and its text without a line end. */
export type NodeTestOutputLine = {
  channel: OutputChannel
  text: string
}

/**
 * A line the output left unfinished at one entry, as the span of the index's `body` it holds so far: `body.slice(start, end)`; `codePoints` counts the code points of that span.
 * The later entries that continue the line extend the same span, and the index keeps no copy of its text.
 */
type NodeTestOutputPendingLine = {
  channel: NodeTestOutputLine['channel']
  start: number
  end: number
  codePoints: number
}

/** What one output entry leaves behind once it is read: the complete lines so far, the line it left unfinished (none for a line that ends as a Node inspector line, which counts among them instead) and the Node inspector lines so far. */
type NodeTestOutputAfterEntry = {
  lineCount: number
  pending?: NodeTestOutputPendingLine
  inspectorLines: number
}

/**
 * A test replay's recorded output read once into lines, so that showing the output up to any event costs a lookup and its tail ({@link accumulateNodeTestOutput}).
 * The lines are numbers, not objects (F149): `body` is the shown text of every output entry in order, and complete line `i` is `body.slice(lineStarts[i], lineEnds[i])`, written by `lineChannels[i]`; line objects are made only for the kept tail.
 * `lineTotals[i]` is how many code points lines `0..i-1` take as shown (the `[stderr] ` mark and a line feed included); it has one more element than there are lines.
 */
export type NodeTestOutputIndex = {
  sequences: number[]
  body: string
  lineStarts: number[]
  lineEnds: number[]
  lineChannels: NodeTestOutputLine['channel'][]
  lineTotals: number[]
  after: NodeTestOutputAfterEntry[]
}

/**
 * Reads a test replay's output entries once into lines, so the Application pane can show the output up to any selected event without reading every entry again (S1-2); called by the Study workspace once per opened test replay.
 * A line-state machine joins the entries: a chunk of the same channel continues an unfinished line, a chunk of the other channel ends it first, and the Node inspector's own standard-error lines are counted instead of shown, each judged by the text its line ends with (a line feed, the other channel or the output's end), also at the entries that left it unfinished, so where an entry ended never shows a part of the debugger's address; the entries' terminal controls were removed before, across the entries of each channel ({@link stripOutputEntries}). Each line is kept as the offsets of its text in one shared body (F149).
 * @param entries - The shown history's events in sequence order ({@link sanitizeNodeTestHistory} removed their terminal controls, once); only output entries are read.
 * @param foldsInspectorLines - `false` for output no Node inspector wrote into (a Rust test's), whose lines reading like its notices are the program's own and show as every other line.
 * @returns The index: the output entries' sequences, the shown text, the complete lines' offsets and channels, their running totals and what each output entry leaves behind.
 * @example
 * indexNodeTestOutput([{ type: 'output', sequence: 1, elapsedMs: 5, channel: 'stdout', text: 'RUN\nok' }]).after[0]
 * // => { lineCount: 1, pending: { channel: 'stdout', start: 4, end: 6, codePoints: 2 }, inspectorLines: 0 }
 * indexNodeTestOutput([{ type: 'output', sequence: 1, elapsedMs: 5, channel: 'stderr', text: 'Debugger listening on ws://127.0.0.1:92' }, { type: 'output', sequence: 2, elapsedMs: 6, channel: 'stderr', text: '29/5f0c\n' }]).after[0]
 * // => { lineCount: 0, inspectorLines: 1 }: the entry that ended inside the address counts the line, as the next one does
 */
export function indexNodeTestOutput(
  entries: readonly OutputReadableEntry[],
  foldsInspectorLines = true,
): NodeTestOutputIndex {
  const outputEntries = entries.filter((entry) => entry.type === 'output')
  // The output is shown text already: stripping it again would pass over the whole output for nothing (F315, F339).
  const body = outputEntries.map((entry) => entry.text).join('')
  const index: NodeTestOutputIndex = {
    sequences: [],
    body,
    lineStarts: [],
    lineEnds: [],
    lineChannels: [],
    lineTotals: [0],
    after: [],
  }
  /** The unfinished line: the span of the body it holds so far. */
  let pending: NodeTestOutputPendingLine | undefined,
    inspectorLines = 0
  /** Tells whether a line, as far as it goes, is one of the Node inspector's own standard-error lines ({@link isNodeInspectorLine}). */
  const isInspectorLine = (line: NodeTestOutputPendingLine): boolean =>
    foldsInspectorLines &&
    line.channel === 'stderr' &&
    isNodeInspectorLine(body.slice(line.start, line.end))
  /** Counts an inspector line at the earlier entries that left it unfinished instead of showing it there, so a line is judged by the text it ends with, and an entry that ended inside the debugger's address shows none of it. */
  const foldWhileUnfinished = (line: NodeTestOutputPendingLine): void => {
    // Only the last entries can hold the line unfinished, one after another: each line starts at its own place in the body.
    for (let position = index.after.length - 1; position >= 0; position--) {
      const leftBehind = index.after[position]!
      if (leftBehind.pending?.start !== line.start) return
      index.after[position] = {
        lineCount: leftBehind.lineCount,
        inspectorLines: leftBehind.inspectorLines + 1,
      }
    }
  }
  const complete = (line: NodeTestOutputPendingLine): void => {
    // The Node inspector's own standard-error lines, which a test history recorded before the launch left them out still holds, fold into one muted line with their count instead of being dropped silently, also at the entries that left them unfinished.
    if (isInspectorLine(line)) {
      inspectorLines++
      foldWhileUnfinished(line)
      return
    }
    index.lineStarts.push(line.start)
    index.lineEnds.push(line.end)
    index.lineChannels.push(line.channel)
    index.lineTotals.push(
      index.lineTotals.at(-1)! +
        nodeTestOutputLineCost(line.channel, line.codePoints, true),
    )
  }
  /** Ends the unfinished line. */
  const completePending = (): void => {
    if (pending) complete(pending)
    pending = undefined
  }
  /** Adds the span `from..to` of the body to the unfinished line of a channel, starting the line when there is none. */
  const continuePending = (
    channel: NodeTestOutputLine['channel'],
    from: number,
    to: number,
  ): void => {
    const isContinuing = pending !== undefined
    pending ??= { channel, start: from, end: from, codePoints: 0 }
    // An empty part continues nothing: a chunk that ends with a line feed leaves no unfinished line.
    if (to <= from) return
    // A surrogate pair split across two entries is one code point, not two (F291).
    const joinsPair =
      isContinuing && pending.end === from && isSurrogatePairAt(body, from - 1)
    pending.end = to
    pending.codePoints += countCodePoints(body, from, to) - (joinsPair ? 1 : 0)
  }
  /** Joins one output chunk (the span `from..to` of the body) to the lines: a chunk of the other channel ends the unfinished line first, so no line mixes the two channels; the first part continues the unfinished line and each later part starts a new one after a line feed. */
  const read = (
    channel: NodeTestOutputLine['channel'],
    from: number,
    to: number,
  ): void => {
    if (pending && pending.channel !== channel) completePending()
    const text = body.slice(from, to)
    let cursor = 0
    for (;;) {
      const feed = text.indexOf('\n', cursor)
      continuePending(channel, from + cursor, feed === -1 ? to : from + feed)
      if (feed === -1) break
      completePending()
      cursor = feed + 1
    }
    if (pending && pending.end === pending.start) pending = undefined
  }
  let offset = 0
  for (const entry of outputEntries) {
    const from = offset
    offset += entry.text.length
    // A chunk that held only controls changes no line, not even the channel of an unfinished one.
    if (offset > from) read(entry.channel, from, offset)
    index.sequences.push(entry.sequence)
    index.after.push({
      lineCount: index.lineStarts.length,
      ...(pending ? { pending: { ...pending } } : {}),
      inspectorLines,
    })
  }
  // A last line the recording never ended is judged by the text it ends with, as the live filter judges one at the channel's end.
  if (pending && isInspectorLine(pending)) foldWhileUnfinished(pending)
  return index
}

/**
 * Removes the terminal controls of every output entry, reading each channel's entries as one stream so a control string split across entries goes whole (F109, F148); called by {@link sanitizeNodeTestHistory} once per opened test replay, before {@link indexNodeTestOutput} reads the shown text.
 * @param entries - The history's events in sequence order; only output entries are read.
 * @returns Each output entry's shown text, by the entry's sequence.
 * @example stripOutputEntries([{ type: 'output', sequence: 1, elapsedMs: 5, channel: 'stdout', text: '\u001b[3' }, { type: 'output', sequence: 2, elapsedMs: 6, channel: 'stdout', text: '2mok' }]) // => Map { 1 => '', 2 => 'ok' }
 */
export function stripOutputEntries(
  entries: readonly OutputReadableEntry[],
): Map<number, string> {
  const shown = new Map<number, string>()
  for (const channel of ['stdout', 'stderr'] as const) {
    const stream = entries.filter(
      (entry) => entry.type === 'output' && entry.channel === channel,
    )
    const stripped = stripTerminalControlsAcross(
      stream.map((entry) => (entry.type === 'output' ? entry.text : '')),
    )
    stream.forEach((entry, position) =>
      shown.set(entry.sequence, stripped[position]!),
    )
  }
  return shown
}
