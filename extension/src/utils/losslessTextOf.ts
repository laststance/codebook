/**
 * Decodes bytes only when they are text: valid UTF-8 without a NUL.
 * Called by {@link readWikiQuestionSource}, so a binary file with a code extension or a script header never reaches a model prompt, and by {@link isAddedWikiSource}.
 * @param bytes - The file's bytes.
 * @param isCut - Whether the bytes are only the start of a larger file: its last character may then be unfinished, and is left out of the text.
 * @returns The text, or `undefined` for bytes that are no text.
 * @example
 * losslessTextOf(Buffer.from('let a = 1')) // => 'let a = 1'
 * losslessTextOf(Buffer.from([0x23, 0x21, 0x00])) // => undefined
 * losslessTextOf(Buffer.from([0x61, 0xc3]), true) // => 'a'
 */
export function losslessTextOf(
  bytes: Buffer,
  isCut = false,
): string | undefined {
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes, { stream: isCut })
    return text.includes('\0') ? undefined : text
  } catch {
    return undefined
  }
}
