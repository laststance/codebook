import { RESOURCE_JSON_PAGE_BYTES } from '../constants'

/** The two characters of a serialized JSON text that its second serialization, inside the page's answer, writes with a backslash before them. */
const QUOTE_BYTE = 0x22
const BACKSLASH_BYTE = 0x5c

/**
 * Finds where one page of a serialized JSON text ends: as far as its content, written into the page's own JSON, stays within {@link RESOURCE_JSON_PAGE_BYTES}, and never inside a UTF-8 character.
 *
 * Why it exists: the host measures the answer, in which every quote and backslash of the content takes two bytes, so a page measured by its plain bytes could pass the host's limit. Called by {@link readJsonPage}.
 * @param bytes - The UTF-8 bytes of the serialized JSON text; such a text holds no raw control character, so only quotes and backslashes grow.
 * @param offset - Where the page starts, at the first byte of a character.
 * @returns The byte after the page's last one; the text's length for its last page.
 * @example
 * jsonPageEndOf(Buffer.from('{"a":1}'), 0) // => 7
 * jsonPageEndOf(Buffer.from('a'.repeat(7_000)), 0) // => 6_656
 */
export function jsonPageEndOf(bytes: Buffer, offset: number): number {
  let end = offset
  let writtenBytes = 0
  while (end < bytes.length) {
    const byte = bytes[end]
    writtenBytes += byte === QUOTE_BYTE || byte === BACKSLASH_BYTE ? 2 : 1
    if (writtenBytes > RESOURCE_JSON_PAGE_BYTES) break
    end++
  }
  // A page boundary must retain complete Unicode characters for lossless concatenation.
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--
  return end
}
