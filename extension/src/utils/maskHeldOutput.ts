import { isHeldOutput, type HeldOutput } from './joinHeldOutput'
import type { OutputPiece } from './movePieces'
import { TrackedStage, type TextStage } from './trackedStage'

/**
 * Masks the output that waited for a history as each channel printed it, not chunk by chunk.
 *
 * Why it exists: a chunk ends where a pipe or the size of an event cut it. A value that a later answer named may lie across such a cut, or on both sides of a stop; masked alone, neither chunk shows that it holds a part of it. Called by {@link HeldServerHistory} once no answer can name another value.
 * @param entries - The output and the other reports, in their order.
 * @param createStage - Makes the stage that masks one channel with the values the run knows now.
 * @returns The same with the values masked, each mask in the chunk its value began in; a chunk of which nothing is left is missing.
 * @example
 * maskHeldOutput([{ …stdout, text: 'made k7Q2' }, { …stderr, text: 'late\n' }, { …stdout, text: 'xW9b\n' }], stage)
 * // => the texts 'made [masked]', 'late\n' and '\n'
 */
export function maskHeldOutput<Report extends object>(
  entries: readonly (HeldOutput | Report)[],
  createStage: () => TextStage,
): (HeldOutput | Report)[] {
  const channels = new Map<HeldOutput['channel'], TrackedStage<HeldOutput>>()
  const texts = new Map<HeldOutput, string>()
  const keep = (pieces: readonly OutputPiece<HeldOutput>[]): void => {
    for (const { origin, text } of pieces)
      texts.set(origin, `${texts.get(origin) ?? ''}${text}`)
  }
  for (const entry of entries) {
    if (!isHeldOutput(entry)) continue
    const stage = channels.get(entry.channel) ?? new TrackedStage(createStage)
    channels.set(entry.channel, stage)
    keep(stage.write([{ origin: entry, text: entry.text }]))
  }
  for (const stage of channels.values()) keep(stage.end())
  return entries.flatMap<HeldOutput | Report>((entry) => {
    if (!isHeldOutput(entry)) return [entry]
    const text = texts.get(entry)
    return text ? [{ ...entry, text }] : []
  })
}
