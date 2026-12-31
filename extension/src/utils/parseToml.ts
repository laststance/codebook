import type * as SmolToml from 'smol-toml' with { 'resolution-mode': 'import' }

// smol-toml ships a CommonJS build beside its ESM one; `require` loads that build, and the VSIX build bundles it.
const { parse }: typeof SmolToml = require('smol-toml')

/**
 * Parses TOML that another program owns, so one integer beyond the safe range does not make a whole file unreadable: it comes as a BigInt.
 * Called for a Cargo manifest and Cargo's configuration, and for the `config.toml` of Codex.
 * @param text - The file's text.
 * @returns The document's top table; the caller checks what stands in it. The tables have no usual prototype.
 * @throws When the text is no TOML; the error's own text quotes a line of the file, so a caller words a sentence of its own.
 * @example parseToml('[a]\nb = 1') // => { a: { b: 1 } }
 */
export const parseToml = (text: string): Record<string, unknown> =>
  parse(text, { integersAsBigInt: 'asNeeded' })
