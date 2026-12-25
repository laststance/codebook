import { extname } from 'node:path'

import {
  createRegexFailureCache,
  skipJsComment,
  skipRegexLiteral,
  skipTemplateLiteral,
  type RegexFailureCache,
} from './componentScriptLines'
import { shellRegionsOf } from './shellRegionsOf'

/** A comment, a text in quotes or a regular expression of a source: from its first character to the one after its last. */
export type TextRegion = {
  start: number
  end: number
  kind: 'comment' | 'text' | 'regex'
}

const JAVASCRIPT_PATH = /\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/i
/** Comments and texts of the languages that write comments as C does. */
const C_REGIONS =
  /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|"""[^]*?(?:"""|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`/g
/** Those of Rust: texts run over lines, raw ones end at as many `#` as they begin with, and `'a` is a lifetime. */
const RUST_REGIONS =
  /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|\br(#*)"[^]*?(?:"\1|$)|"(?:\\[^]|[^"\\])*"|'(?:\\[^'\n]*|[^'\\\n])'/g
/** Those of Swift, whose raw texts carry `#` on both sides and whose backticks quote a name. */
const SWIFT_REGIONS =
  /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|(#*)"""[^]*?(?:"""\1|$)|(#+)"[^\n]*?"\2|"(?:\\.|[^"\\\n])*"/g
/** Those of Python, Ruby and TOML; a `#` inside a word begins no comment. */
const HASH_REGIONS =
  /(?<![^\s;])#[^\n]*|"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g
/** Those of a script {@link shellRegionsOf} cannot read to its end. A sign behind a backslash is passed over, so `\\"` outside a text opens none. */
const SHELL_REGIONS =
  /\\[^]|(?<![^\s;])#[^\n]*|"(?:\\[^]|[^"\\])*"|\$'(?:\\[^]|[^'\\])*'|'[^']*'/g

/** The pattern of comments and texts by a file's extension; every other language is read as C is. */
const REGIONS_BY_EXTENSION: Readonly<Record<string, RegExp>> = {
  '.rs': RUST_REGIONS,
  '.swift': SWIFT_REGIONS,
  '.py': HASH_REGIONS,
  '.rb': HASH_REGIONS,
  '.toml': HASH_REGIONS,
  '.sh': SHELL_REGIONS,
  '.bash': SHELL_REGIONS,
  '.zsh': SHELL_REGIONS,
  '': SHELL_REGIONS,
}

/** The extensions of scripts; one without an extension is read as a script. */
const SHELL_EXTENSION = /^(?:|\.(?:sh|bash|zsh))$/

/** Finds the end of a comment, a text or a regular expression that begins at a place of JavaScript. Called by {@link javaScriptRegionsOf}. @returns The end and what stands there; `undefined` when none begins there. @example regionAt("run('a')", 4, cache) // => { end: 7, kind: 'text' } */
function regionAt(
  text: string,
  index: number,
  cache: RegexFailureCache,
): Pick<TextRegion, 'end' | 'kind'> | undefined {
  const character = text[index]
  if (character === '`')
    return { end: skipTemplateLiteral(text, index, cache), kind: 'text' }
  if (character !== '/') {
    const quoted = /"(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*'/y
    quoted.lastIndex = index
    return quoted.test(text)
      ? { end: quoted.lastIndex, kind: 'text' }
      : undefined
  }
  const commentEnd = skipJsComment(text, index)
  if (commentEnd !== undefined) return { end: commentEnd, kind: 'comment' }
  // The slash of a JSX tag (`</a>`, `<a />`) begins no regular expression.
  if (text[index - 1] === '<' || text[index + 1] === '>') return undefined
  const regexEnd = skipRegexLiteral(text, index, cache)
  return regexEnd === undefined ? undefined : { end: regexEnd, kind: 'regex' }
}

/** Lists the comments, texts and regular expressions of JavaScript and TypeScript, where a regular expression can hold quotes and a template can hold templates. Called by {@link textRegionsOf}. @example javaScriptRegionsOf("run('a') // b").length // => 2 */
function javaScriptRegionsOf(text: string): TextRegion[] {
  const regions: TextRegion[] = []
  const cache = createRegexFailureCache()
  const opener = /["'`/]/g
  for (
    let found = opener.exec(text);
    found !== null;
    found = opener.exec(text)
  ) {
    const region = regionAt(text, found.index, cache)
    if (!region) continue
    regions.push({ start: found.index, ...region })
    opener.lastIndex = region.end
  }
  return regions
}

/**
 * Lists the comments and the texts in quotes of a source, in order, so a reader of its names knows which of them are code.
 *
 * Why: read by its characters alone, the closing quote of one text looks like the opening one of the next, and a name in a comment like a name in code.
 * Called by {@link maskSecretSourceValues} for a source that names a secret, and by {@link codeOnlyLines}.
 *
 * @param text - The whole source.
 * @param path - Its path, whose extension names the language.
 * @returns The regions with their quotes and comment signs; a quote that never closes opens none. Regular expressions are listed for JavaScript alone.
 * @example
 * textRegionsOf("run('a') // b", 'src/a.ts') // => [{ start: 4, end: 7, kind: 'text' }, { start: 9, end: 13, kind: 'comment' }]
 */
export function textRegionsOf(text: string, path: string): TextRegion[] {
  if (JAVASCRIPT_PATH.test(path)) return javaScriptRegionsOf(text)
  const extension = extname(path).toLowerCase()
  const script = SHELL_EXTENSION.test(extension)
    ? shellRegionsOf(text)
    : undefined
  if (script) return script
  const pattern = REGIONS_BY_EXTENSION[extension] ?? C_REGIONS
  const found = Array.from(text.matchAll(pattern)).filter(
    ([region]) => !region.startsWith('\\'),
  )
  return found.map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind: /^(?:\/[/*]|#(?!["#]))/.test(match[0]) ? 'comment' : 'text',
  }))
}
