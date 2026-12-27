import { REDACTION_MASK } from '../constants'

/** A part of a text with where it came from. */
export type OutputPiece<Origin> = { origin: Origin; text: string }

/** Counts the characters two texts have in common at their end. */
function sharedEndLength(left: string, right: string): number {
  const longest = Math.min(left.length, right.length)
  let length = 0
  while (
    length < longest &&
    left.charCodeAt(left.length - 1 - length) ===
      right.charCodeAt(right.length - 1 - length)
  )
    length++
  return length
}

/** One line of a text and the same one of the masked text: where each begins and ends. */
type SameLine = {
  start: number
  end: number
  maskedStart: number
  maskedEnd: number
}

/** Lists where the lines of a text end, each with its line break. */
function lineEndsOf(text: string): number[] {
  return [
    ...[...text.matchAll(/\n/g)].map(({ index }) => index + 1),
    text.length,
  ]
}

/** Pairs the lines of a text with those of the masked one. What stands in the lines before can change how a line reads (an element of a header list), but not which line it is. Where a mask took a line away the whole text counts as one. */
function linesOf(text: string, masked: string): SameLine[] {
  const ends = lineEndsOf(text)
  const maskedEnds = lineEndsOf(masked)
  if (ends.length !== maskedEnds.length)
    return [
      {
        start: 0,
        end: text.length,
        maskedStart: 0,
        maskedEnd: masked.length,
      },
    ]
  return ends.map((end, line) => ({
    start: ends[line - 1] ?? 0,
    end,
    maskedStart: maskedEnds[line - 1] ?? 0,
    maskedEnd: maskedEnds[line] ?? masked.length,
  }))
}

/** Moves a place that lies inside a mask to the mask's end, so no mask is cut in two. */
function outOfMask(text: string, place: number): number {
  if (place === 0) return place
  const maskStart = text.lastIndexOf(REDACTION_MASK, place - 1)
  return maskStart < 0
    ? place
    : Math.max(place, maskStart + REDACTION_MASK.length)
}

/**
 * Gives each part of a masked text back to where it came from.
 *
 * Why it exists: a mask shortens a text and joins what arrived apart, so the lengths of the parts no longer say where each one ends. A part begins in the same line of the masked text ({@link linesOf}), where that line goes on as the part alone would read; what a replacement put in place of several parts belongs to the first of them. Where a part cannot be told apart, its text counts to the earlier one: only its place is then wrong, never the mask. So nothing that is withheld may stand behind a part that is shown ({@link ArrivalOrderedOutput} ends those first). Called by {@link TrackedStage} for every text that went through a stage.
 * @param pieces - The parts as they went in.
 * @param masked - What the stage made of all of them together.
 * @param maskRest - What the stage makes of a part and what follows it, read alone.
 * @returns The parts as they came out, in the same order; a part of which nothing is left is missing.
 * @example
 * movePieces([{ origin: 1, text: 'pw hunt' }, { origin: 2, text: 'er2 ok' }], 'pw [masked] ok', maskHunter2)
 * // => [{ origin: 1, text: 'pw [masked]' }, { origin: 2, text: ' ok' }]
 */
export function movePieces<Origin>(
  pieces: readonly OutputPiece<Origin>[],
  masked: string,
  maskRest: (text: string) => string,
): OutputPiece<Origin>[] {
  const text = pieces.map((piece) => piece.text).join('')
  if (text === masked) return [...pieces]
  const lines = linesOf(text, masked)
  /** Finds where the text from `start` on begins in the masked text. */
  const placeOf = (start: number): number => {
    const line = lines.find(({ end }) => start < end)
    if (!line) return masked.length
    const { end, maskedStart, maskedEnd } = line
    if (start === line.start) return maskedStart
    const read = maskRest(text.slice(start, end))
    return outOfMask(
      masked,
      maskedEnd - sharedEndLength(read, masked.slice(maskedStart, maskedEnd)),
    )
  }
  const moved: OutputPiece<Origin>[] = []
  let start = text.length
  let end = masked.length
  // From the last part to the first: each one ends where the next one begins.
  for (const piece of [...pieces].reverse()) {
    start -= piece.text.length
    const place = start === 0 ? 0 : Math.min(end, placeOf(start))
    if (place < end)
      moved.push({ origin: piece.origin, text: masked.slice(place, end) })
    end = place
  }
  return moved.reverse()
}
