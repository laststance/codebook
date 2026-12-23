/**
 * Decodes bytes only when they are text: valid UTF-8 without a NUL.
 * Called by {@link readWikiQuestionSource}, so a binary file with a code extension or a script header never reaches a model prompt.
 * @param bytes - The file's bytes.
 * @returns The text, or `undefined` for bytes that are no text.
 * @example
 * losslessTextOf(Buffer.from('let a = 1')) // => 'let a = 1'
 * losslessTextOf(Buffer.from([0x23, 0x21, 0x00])) // => undefined
 */
export function losslessTextOf(bytes: Buffer): string | undefined {
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes)
    return text.includes('\0') ? undefined : text
  } catch {
    return undefined
  }
}
