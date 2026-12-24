import { extname } from 'node:path'

import { WIKI_SECRET_WALK_TOKENS_PER_TOKEN } from '../constants'

import { sourceTokensOf, tokenTextOf, type SourceTokens } from './sourceTokens'
import { textRegionsOf, type TextRegion } from './textRegionsOf'

/** A part of a source text, from its first character to the one after its last. */
export type TextRange = { start: number; end: number }

/**
 * How values are written in a file, which decides what can be shown of one.
 * - `names`: a bare word is a name, so a value of names alone holds no secret
 * - `data`: a bare word is `true`, `false` or `null`
 * - `opaque`: code whose bare words can be the value itself (templates, Ruby, style sheets)
 * - `shell`: a value ends at a blank and needs no quotes
 * - `prose`: no part of the file is code
 */
type ValueLanguage = 'names' | 'data' | 'opaque' | 'shell' | 'prose'

/** One source while its secrets are looked for. */
export type MaskedSource = {
  text: string
  /** Where each line begins, so a place finds its line without a walk through a line of a megabyte. */
  lineStarts: readonly number[]
  language: ValueLanguage
  /** Files that can hold markup, where `name="value"` and `name={value}` end with their value. */
  hasMarkup: boolean
  isPython: boolean
  /** The comments, texts and, in markup, the words between tags: what is written there is no code. */
  written: readonly TextRegion[]
  tokens: SourceTokens
  /** For each place in the token list how many tokens before it could be a value themselves, or stand where no expression has them. */
  unclear: Uint32Array
  /** How many tokens may still be walked ({@link WIKI_SECRET_WALK_TOKENS_PER_TOKEN}). */
  walk: { left: number }
}

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, ValueLanguage>> = {
  '.md': 'prose',
  '.mdx': 'prose',
  '.html': 'prose',
  '.json': 'data',
  '.jsonc': 'data',
  '.toml': 'data',
  '.css': 'opaque',
  '.vue': 'opaque',
  '.svelte': 'opaque',
  '.astro': 'opaque',
  '.rb': 'opaque',
  '.php': 'opaque',
  '.sh': 'shell',
}
const MARKUP_EXTENSION = /^\.(?:[jt]sx|js|mjs|vue|svelte|astro|php)$/
/** Interpreters a script without an extension can name in its first line, whose values are written as code. */
const NAMES_INTERPRETER = /\b(?:node|bun|deno|tsx|ts-node|python)/
const OPAQUE_INTERPRETER = /\b(?:ruby|perl|php)/

/** The words between two tags of markup: after a tag, up to the next tag or brace. A type in angle brackets (`Promise<string>(`) is followed by a sign no such words begin with. */
const WORDS_BETWEEN_TAGS = /<\/?[A-Za-z][^<>]*>([^<>{}]+)/g
const TYPE_FOLLOWER = /^[()[\],;=|&.?:]/

/** Words an expression can hold beside a name: operators, and the words of types. Two other words beside each other are no expression. */
const EXPRESSION_WORDS: ReadonlySet<string> = new Set(
  'and any as assert async await by case catch const delete dyn else extends for from func function if impl in infer instanceof is keyof lambda let match mut mutating new not of or readonly ref return satisfies some static then throw try typeof unless unsafe unsigned var void when where while yield'.split(
    ' ',
  ),
)
const DATA_WORDS: ReadonlySet<string> = new Set(['true', 'false', 'null'])
/** Tells how values are written in a file, by its extension, or for a script without one by its first line. Called by {@link maskedSourceOf}. @example languageOf('scripts/dw', '#!/bin/bash') // => 'shell' */
function languageOf(path: string, firstLine: string): ValueLanguage {
  const extension = extname(path).toLowerCase()
  if (extension !== '') return LANGUAGE_BY_EXTENSION[extension] ?? 'names'
  if (NAMES_INTERPRETER.test(firstLine)) return 'names'
  return OPAQUE_INTERPRETER.test(firstLine) ? 'opaque' : 'shell'
}

/** Lists what is written as text in a document: the code between single backticks, each on its own line. Called by {@link maskedSourceOf}. */
function codeSpansOf(text: string): TextRegion[] {
  return Array.from(text.matchAll(/`[^`\n]+`/g), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind: 'text',
  }))
}

/** Adds the words between the tags of markup to the comments and texts of a source, in order. Called by {@link maskedSourceOf}. */
function withWordsBetweenTags(
  text: string,
  regions: readonly TextRegion[],
): TextRegion[] {
  const words = Array.from(text.matchAll(WORDS_BETWEEN_TAGS), (match) => ({
    start: match.index + match[0].length - match[1]!.length,
    end: match.index + match[0].length,
    kind: 'comment' as const,
  })).filter(({ start }) => !TYPE_FOLLOWER.test(text.slice(start, start + 1)))
  return [...regions, ...words].sort(
    (first, second) => first.start - second.start,
  )
}

/** Tells whether a token is a word that names something, and no operator or word of a type. Called by {@link isUnclear}. @example isNameAt(text, tokens, 0) // => true for `read` in `read()` */
function isNameAt(text: string, tokens: SourceTokens, index: number): boolean {
  return (
    tokens.kinds[index] === 'word' &&
    !EXPRESSION_WORDS.has(tokenTextOf(text, tokens, index))
  )
}

/** Tells whether a token could be a value itself, or stands where no expression of the language has it. Called by {@link unclearCountsOf}. */
function isUnclear(
  text: string,
  tokens: SourceTokens,
  index: number,
  language: ValueLanguage,
): boolean {
  const kind = tokens.kinds[index]!
  if (kind === 'opaque' || kind === 'number') return true
  const token = tokenTextOf(text, tokens, index)
  if (kind === 'word' && language !== 'names')
    return language !== 'data' || !DATA_WORDS.has(token)
  return index > 0 && standsBesideNoExpression(text, tokens, index)
}

/** Tells whether a token stands where no expression of names has it: a name right after another one, or a tag. Called by {@link isUnclear}. @example standsBesideNoExpression(text, tokens, 1) // => true for `hunter two` */
function standsBesideNoExpression(
  text: string,
  tokens: SourceTokens,
  index: number,
): boolean {
  const followsOperand =
    tokens.kinds[index - 1] === 'close' || isNameAt(text, tokens, index - 1)
  // `<` after a name opens a type or compares; anywhere else it opens a tag, whose words are no names.
  if (tokenTextOf(text, tokens, index) === '<') return !followsOperand
  // Two names beside each other on one line are no expression.
  return (
    followsOperand &&
    isNameAt(text, tokens, index) &&
    !text.slice(tokens.ends[index - 1], tokens.starts[index]).includes('\n')
  )
}

/** Counts the unclear tokens before each place, so any stretch of tokens is judged by two of the counts. Called by {@link maskedSourceOf}. */
function unclearCountsOf(
  text: string,
  tokens: SourceTokens,
  language: ValueLanguage,
): Uint32Array {
  const counts = new Uint32Array(tokens.kinds.length + 1)
  for (let index = 0; index < tokens.kinds.length; index++)
    counts[index + 1] =
      counts[index]! + (isUnclear(text, tokens, index, language) ? 1 : 0)
  return counts
}

/** Reads a source's language, comments, texts and tokens, once per source that gives a secret a value. Called by {@link maskSecretSourceValues}. @example maskedSourceOf('A=1', 'scripts/dw').language // => 'shell' */
export function maskedSourceOf(text: string, path: string): MaskedSource {
  const language = languageOf(path, text.slice(0, 200).split('\n')[0] ?? '')
  const extension = extname(path).toLowerCase()
  const hasMarkup = MARKUP_EXTENSION.test(extension)
  const regions = language === 'prose' ? [] : textRegionsOf(text, path)
  const tokens = sourceTokensOf(text, regions)
  return {
    text,
    lineStarts: [
      0,
      ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1),
    ],
    language,
    hasMarkup,
    isPython: extension === '.py',
    written:
      language === 'prose'
        ? codeSpansOf(text)
        : hasMarkup
          ? withWordsBetweenTags(text, regions)
          : regions,
    tokens,
    unclear: unclearCountsOf(text, tokens, language),
    walk: { left: tokens.kinds.length * WIKI_SECRET_WALK_TOKENS_PER_TOKEN },
  }
}
