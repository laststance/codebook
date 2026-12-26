import {
  NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT,
  NODE_SERVER_OUTPUT_COALESCE_MS,
  NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS,
} from '../constants'

/** One chunk of server output that waits for its history, or several joined to one at the time of the first. */
export type HeldOutput = {
  elapsedMs: number
  channel: 'stdout' | 'stderr'
  text: string
}

/** A joined chunk with the time of its latest part. */
type JoinedOutput = HeldOutput & { lastMs: number }

/** Whether a chunk belongs to an open one of its channel: printed right behind it, or within the window that began with it, and together no longer than one entry holds. */
function continues(
  open: JoinedOutput,
  chunk: HeldOutput,
  windowMs: number,
): boolean {
  const isClose =
    chunk.elapsedMs - open.lastMs <= NODE_SERVER_OUTPUT_COALESCE_MS ||
    chunk.elapsedMs - open.elapsedMs <= windowMs
  return (
    isClose &&
    open.text.length + chunk.text.length <= NODE_SERVER_OUTPUT_TEXT_LIMIT_CHARS
  )
}

/** Joins the chunks between two reports within a window. A window of the history's own keeps the two channels apart as they came; a longer one joins each channel for itself. */
function joinWithin<Report extends object>(
  entries: readonly (HeldOutput | Report)[],
  windowMs: number,
): (JoinedOutput | Report)[] {
  const joined: (JoinedOutput | Report)[] = []
  const open = new Map<HeldOutput['channel'], JoinedOutput>()
  for (const entry of entries) {
    // Another report stands between two chunks: nothing joins across it.
    if (!isHeldOutput(entry)) {
      open.clear()
      joined.push(entry)
      continue
    }
    const last = open.get(entry.channel)
    if (last && continues(last, entry, windowMs)) {
      last.text += entry.text
      last.lastMs = entry.elapsedMs
      continue
    }
    if (windowMs === NODE_SERVER_OUTPUT_COALESCE_MS) open.clear()
    const next = { ...entry, lastMs: entry.elapsedMs }
    open.set(entry.channel, next)
    joined.push(next)
  }
  return joined
}

/** Tells a chunk of output from another report. */
function isHeldOutput<Report extends object>(
  entry: HeldOutput | Report,
): entry is HeldOutput {
  return 'channel' in entry
}

/**
 * Joins the output that waited for a history to as few entries as can be written when the run ends.
 *
 * Why it exists: every entry is made durable by itself, and a run that learned its last value only at its end writes all of them then; a thousand log lines would outlast the bound of the seal, and the whole replay would be lost. Lines printed together are joined as the history always does; only a server that printed more than {@link NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT} pieces meanwhile has its neighbouring ones joined over a longer time, each at the time of its first line. Called by {@link HeldServerHistory} when it writes what waited.
 * @param entries - The output and the other reports, in their order.
 * @returns The same with the output joined; every other report keeps its place.
 * @example joinHeldOutput([{ elapsedMs: 1, channel: 'stdout', text: 'a' }, { elapsedMs: 9, channel: 'stdout', text: 'b' }])[0] // => the text 'ab' at 1 ms
 */
export function joinHeldOutput<Report extends object>(
  entries: readonly (HeldOutput | Report)[],
): (HeldOutput | Report)[] {
  const times = entries.filter(isHeldOutput).map(({ elapsedMs }) => elapsedMs)
  const spanMs = (times.at(-1) ?? 0) - (times[0] ?? 0)
  let windowMs = NODE_SERVER_OUTPUT_COALESCE_MS
  let joined = joinWithin(entries, windowMs)
  while (
    joined.filter(isHeldOutput).length >
      NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT &&
    windowMs < spanMs
  ) {
    windowMs *= 2
    joined = joinWithin(entries, windowMs)
  }
  return joined
}
