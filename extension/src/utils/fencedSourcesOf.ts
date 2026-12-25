import type { TextRange } from './maskedSource'

/** A block of code in a document, and the path its language is read by. */
type FencedSource = TextRange & { path: string }

/** A block of code: its fence, its language and what stands between; one that never closes goes to the end. */
const FENCE =
  /^([ \t]*(?:>[ \t]?)*)(`{3,}|~{3,})[ \t]*([\w+#.-]*)[^\n]*\n([^]*?)(?:^[ \t>]*\2[`~]*[ \t]*$|(?![^]))/gm
/** The extension of each language a fence can name by another word. */
const EXTENSION_OF_LANGUAGE: Readonly<Record<string, string>> = {
  typescript: 'ts',
  javascript: 'js',
  python: 'py',
  rust: 'rs',
  golang: 'go',
  ruby: 'rb',
  yml: 'yaml',
  jsonc: 'json',
  json5: 'json',
  dotenv: 'env',
}
/** Languages that are read as they are written; every other block is read as commands, which hides everything behind a name. */
const KNOWN_LANGUAGE =
  /^(?:[cm]?[jt]sx?|py|rs|go|rb|php|swift|java|kt|c|h|cc|cpp|hpp|cs|css|vue|svelte|astro|json|toml|yaml|ini|env|sql|graphql)$/

/**
 * Lists the blocks of code of a Markdown document, so each is hidden by the rule of its own language.
 * Called by {@link maskSecretSourceValues} for a document.
 * @param text - The document.
 * @returns The blocks without their fences, in order.
 * @example fencedSourcesOf('```ts\nrun()\n```') // => [{ start: 6, end: 12, path: 'fence.ts' }]
 */
export function fencedSourcesOf(text: string): FencedSource[] {
  return Array.from(text.matchAll(FENCE), (match) => {
    const [whole, , , language = '', code = ''] = match
    const start = match.index + whole.indexOf('\n') + 1
    const named = language.toLowerCase()
    const extension = EXTENSION_OF_LANGUAGE[named] ?? named
    return {
      start,
      end: start + code.length,
      path: `fence.${KNOWN_LANGUAGE.test(extension) ? extension : 'sh'}`,
    }
  })
}
