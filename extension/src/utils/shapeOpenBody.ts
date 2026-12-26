import { StringDecoder } from 'node:string_decoder'

import { NODE_SERVER_RESPONSE_SHOWN_BYTES } from '../constants'

import { codePointCut, isTextContentType } from './shapeResponseBody'

/** How the shown body of an open response ends, whatever stands before it; {@link isResponseStillOpen} reads it back from a saved one. */
export const OPEN_BODY_END = 'still open)'

/** How much of an open body is looked at: far more than is shown, so what is held back at its end never reaches into the shown part. */
const LOOKED_AT_BYTES = 4 * NODE_SERVER_RESPONSE_SHOWN_BYTES

/**
 * Shapes what has arrived of a response body that is not over: its first 8,192 bytes as text, up to the last point at which no secret can be cut in two, or a note for a binary one.
 *
 * Why it exists: an ended body is masked whole before it is cut ({@link shapeResponseBody}); of an open one nobody has the end, so the part that may still become a secret is left out and said to be there. Called by {@link sendDeclaredRequest} for a stream the run shows, also when the run ends.
 * @param bytes - Everything that has arrived (at most 1 MiB).
 * @param contentType - The response's `Content-Type` header.
 * @param settledPart - Masks the text and gives the part that may be shown ({@link settledPartOf}).
 * @returns
 * - The shown text with ` … at least <n> more bytes` for what is left out (` … more` when masks changed the text, so nobody can count), then ` (still open)`
 * - `(binary, at least <n> bytes, still open)` for a body that is not text
 * @example shapeOpenBody(Buffer.from('data: 1\n\ndat'), 'text/event-stream', settledPart) // => 'data: 1\n\n … at least 3 more bytes (still open)'
 */
export function shapeOpenBody(
  bytes: Buffer,
  contentType: string | undefined,
  settledPart: (text: string) => string,
): string {
  if (bytes.length > 0 && !isTextContentType(contentType))
    return `(binary, at least ${bytes.length} bytes, ${OPEN_BODY_END}`
  // A character whose bytes have not all arrived waits like any unfinished text.
  const arrived = new StringDecoder('utf8').write(
    bytes.subarray(0, LOOKED_AT_BYTES),
  )
  const settled = Buffer.from(settledPart(arrived))
  const shown = settled
    .subarray(0, codePointCut(settled, NODE_SERVER_RESPONSE_SHOWN_BYTES))
    .toString('utf8')
  return `${shown}${leftOutNote(arrived, shown, bytes.length)} (${OPEN_BODY_END}`
}

/** Stands in a decoded text for a byte that is no UTF-8, so its bytes cannot be counted from the text. */
const REPLACED_BYTE = '\uFFFD'

/** Says how much of an open body is not shown: a count while the shown text is the body's own beginning, else only that there is more. */
function leftOutNote(
  arrived: string,
  shown: string,
  arrivedBytes: number,
): string {
  if (arrived === shown && arrivedBytes <= LOOKED_AT_BYTES) return ''
  if (!arrived.startsWith(shown) || shown.includes(REPLACED_BYTE))
    return ' … more'
  return ` … at least ${arrivedBytes - Buffer.byteLength(shown)} more bytes`
}
