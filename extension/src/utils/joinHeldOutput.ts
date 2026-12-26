import {
  NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT,
  NODE_SERVER_HELD_OUTPUT_LEFT_OUT,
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

/** Joins the chunks that one channel wrote behind each other within a window. Nothing joins across another report or the other channel: the replay would show a later line before an earlier one. */
function joinWithin<Report extends object>(
  entries: readonly (HeldOutput | Report)[],
  windowMs: number,
): (JoinedOutput | Report)[] {
  const joined: (JoinedOutput | Report)[] = []
  let open: JoinedOutput | undefined
  for (const entry of entries) {
    if (!isHeldOutput(entry)) {
      open = undefined
      joined.push(entry)
    } else if (
      open?.channel === entry.channel &&
      continues(open, entry, windowMs)
    ) {
      open.text += entry.text
      open.lastMs = entry.elapsedMs
    } else {
      open = { ...entry, lastMs: entry.elapsedMs }
      joined.push(open)
    }
  }
  return joined
}

/** Keeps the first pieces of output and says where the rest is missing: two channels that write in turn cannot be joined, and all their pieces would outlast the seal. Called by {@link joinHeldOutput}. */
function withinLimit<Report extends object>(
  joined: readonly (HeldOutput | Report)[],
): (HeldOutput | Report)[] {
  const outputs = joined.filter(isHeldOutput)
  const firstLeftOut = outputs[NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT]
  if (!firstLeftOut) return [...joined]
  const kept = new Set<object>(
    outputs.slice(0, NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT),
  )
  return joined.flatMap((entry) => {
    if (entry === firstLeftOut)
      return [{ ...firstLeftOut, text: NODE_SERVER_HELD_OUTPUT_LEFT_OUT }]
    return !isHeldOutput(entry) || kept.has(entry) ? [entry] : []
  })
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
 * Why it exists: every entry is made durable by itself, and a run that learned its last value only at its end writes all of them then; a thousand log lines would outlast the bound of the seal, and the whole replay would be lost. Lines printed together are joined as the history always does; only a server that printed more than {@link NODE_SERVER_HELD_HISTORY_OUTPUT_ENTRY_LIMIT} pieces meanwhile has its neighbouring ones joined over a longer time, each at the time of its first line; what is still more than that is left out, and the history says so. Called by {@link HeldServerHistory} when it writes what waited.
 * @param entries - The output and the other reports, in their order.
 * @returns The same with the output joined, in the order it was printed; every other report keeps its place.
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
  return withinLimit(joined)
}
