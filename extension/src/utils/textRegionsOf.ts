import { extname } from 'node:path'

import {
  createRegexFailureCache,
  skipJsComment,
  skipRegexLiteral,
  skipTemplateLiteral,
  type RegexFailureCache,
} from './componentScriptLines'
import { phpRegionsOf } from './phpRegionsOf'

/**
 * A part of a source that is read as one piece and not as code, from its first character to the one after its last: a comment, a text in quotes or a regular expression. A template literal is one such part, with the code in it; so is the page around PHP code, and the words between tags.
 * Made by {@link textRegionsOf}, for PHP by {@link phpRegionsOf}, and for the words between tags by {@link withWordsBetweenTags}.
 * @example { start: 0, end: 12, kind: 'comment' }
 */
export type NonCodeRegion = {
  start: number
  end: number
  kind: 'comment' | 'text' | 'regex'
}

/** Files whose code is JavaScript or TypeScript, also inside a component. */
export const JAVASCRIPT_PATH = /\.(?:[cm]?[jt]sx?|svelte|vue|astro)$/i
/** Comments and texts of the languages that write comments as C does. */
const C_REGIONS =
  /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|"""[^]*?(?:"""|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`/g
/** Those of Rust: texts run over lines, raw ones end at as many `#` as they begin with, and `'a` is a lifetime. */
const RUST_REGIONS =
  /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|\br(#*)"[^]*?(?:"\1|$)|"(?:\\[^]|[^"\\])*"|'(?:\\[^'\n]*|[^'\\\n])'/g
/** Those of Swift, whose raw texts carry `#` on both sides and whose backticks quote a name. */
const SWIFT_REGIONS =
  /\/\*[^]*?(?:\*\/|$)|\/\/[^\n]*|(#*)"""[^]*?(?:"""\1|$)|(#+)"[^\n]*?"\2|"(?:\\.|[^"\\\n])*"/g
/** Those of Python, Ruby, TOML and YAML; a `#` inside a word begins no comment. */
const HASH_REGIONS =
  /(?<![^\s;])#[^\n]*|"""[^]*?(?:"""|$)|'''[^]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g
/** Those of shell code, whose texts run over lines and whose single quotes know no escape. */
const SHELL_REGIONS = /(?<![^\s;])#[^\n]*|"(?:\\[^]|[^"\\])*"|'[^']*'/g

/** The pattern of comments and texts by a file's extension; every other language is read as C is. */
const REGIONS_BY_EXTENSION: Readonly<Record<string, RegExp>> = {
  '.rs': RUST_REGIONS,
  '.swift': SWIFT_REGIONS,
  '.py': HASH_REGIONS,
  '.rb': HASH_REGIONS,
  '.toml': HASH_REGIONS,
  '.yaml': HASH_REGIONS,
  '.yml': HASH_REGIONS,
  '.sh': SHELL_REGIONS,
  '': SHELL_REGIONS,
}

/** Finds the end of a comment, a text or a regular expression that begins at a place of JavaScript. Called by {@link javaScriptRegionsOf}. @returns The end and what stands there; `undefined` when none begins there. @example regionAt("run('a')", 4, cache) // => { end: 7, kind: 'text' } */
function regionAt(
  text: string,
  index: number,
  cache: RegexFailureCache,
): Pick<NonCodeRegion, 'end' | 'kind'> | undefined {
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
function javaScriptRegionsOf(text: string): NonCodeRegion[] {
  const regions: NonCodeRegion[] = []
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
 * @returns The regions with their quotes and comment signs; a quote that never closes opens none, but in PHP, where the rest of the file belongs to it ({@link phpRegionsOf}). Regular expressions are listed for JavaScript alone.
 * @example
 * textRegionsOf("run('a') // b", 'src/a.ts') // => [{ start: 4, end: 7, kind: 'text' }, { start: 9, end: 13, kind: 'comment' }]
 */
export function textRegionsOf(text: string, path: string): NonCodeRegion[] {
  if (JAVASCRIPT_PATH.test(path)) return javaScriptRegionsOf(text)
  const extension = extname(path).toLowerCase()
  if (extension === '.php') return phpRegionsOf(text)
  const pattern = REGIONS_BY_EXTENSION[extension] ?? C_REGIONS
  return Array.from(text.matchAll(pattern), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind: /^(?:\/[/*]|#(?!["#]))/.test(match[0]) ? 'comment' : 'text',
  }))
}
