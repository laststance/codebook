import { extname } from 'node:path'

import { WIKI_CODE_EXTENSIONS } from '../constants'

import { textRegionsOf, type NonCodeRegion } from './textRegionsOf'

/** A part of a source text, from its first character to the one after its last. */
export type TextRange = { start: number; end: number }

/**
 * How values are written in a file, which decides what can be shown of one.
 * - `names`: code whose bare words are names, so a value of names alone holds no secret
 * - `opaque`: code whose bare words can be the value itself (templates, Ruby)
 * - `data`: a bare word is `true`, `false` or `null` (JSON, TOML)
 * - `writing`: settings, scripts, documents and every file that is not known to be code
 */
type ValueLanguage = 'names' | 'opaque' | 'data' | 'writing'

/** Code whose bare words are names, unless {@link LANGUAGE_BY_EXTENSION} says otherwise. */
const CODE_EXTENSIONS: ReadonlySet<string> = new Set(WIKI_CODE_EXTENSIONS)
const LANGUAGE_BY_EXTENSION: Readonly<Record<string, ValueLanguage>> = {
  '.json': 'data',
  '.jsonc': 'data',
  '.json5': 'data',
  '.toml': 'data',
  '.vue': 'opaque',
  '.svelte': 'opaque',
  '.astro': 'opaque',
  '.rb': 'opaque',
  '.sh': 'writing',
}
/** Files that hold markup between their code. That of a PHP file stands outside of its code and is a text already ({@link phpRegionsOf}); between `<` and the `>` of a `->` stand no words of a tag. */
const MARKUP_EXTENSION = /^\.(?:[jt]sx|js|mjs|vue|svelte|astro|html?|xml)$/
/** Interpreters a script without an extension can name in its first line, whose values are written as code. */
const NAMES_INTERPRETER = /\b(?:node|bun|deno|tsx|ts-node|python)/
const OPAQUE_INTERPRETER = /\b(?:ruby|perl|php)/

/** The words between two tags of markup, after a tag up to the next tag or brace, and those of a comment. A type in angle brackets (`Promise<string>(`) is followed by a sign no such words begin with. */
const WORDS_BETWEEN_TAGS = /<\/?[A-Za-z][^<>]*>([^<>{}]+)|<!--([^]*?)(?:-->|$)/g
const TYPE_FOLLOWER = /^[()[\],;=|&.?:]/

/**
 * Tells how values are written in a file: by its extension, or for a script without one by its first line. A file that is not known to be code is read as writing, of which more is hidden.
 * Called by {@link createFigureGate}.
 * @param path - The file's path.
 * @param firstLine - Its first line.
 * @returns The language.
 * @example languageOf('scripts/deploy', '#!/bin/bash') // => 'writing'
 */
export function languageOf(path: string, firstLine: string): ValueLanguage {
  const extension = extname(path).toLowerCase()
  if (extension === '') {
    if (NAMES_INTERPRETER.test(firstLine)) return 'names'
    return OPAQUE_INTERPRETER.test(firstLine) ? 'opaque' : 'writing'
  }
  const known = LANGUAGE_BY_EXTENSION[extension]
  return known ?? (CODE_EXTENSIONS.has(extension) ? 'names' : 'writing')
}

/** Lists where each line of a text begins. Called by every reader that has to name the line of a place. @example lineStartsOf('a\nb') // => [0, 2] */
export function lineStartsOf(text: string): number[] {
  return [0, ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1)]
}

/** Adds the words between the tags of markup to the comments and texts of a source, in order. Called by {@link writtenRegionsOf} and {@link secretRangesOf}. */
export function withWordsBetweenTags(
  text: string,
  path: string,
  regions: readonly NonCodeRegion[],
): readonly NonCodeRegion[] {
  if (!MARKUP_EXTENSION.test(extname(path).toLowerCase())) return regions
  const words = Array.from(text.matchAll(WORDS_BETWEEN_TAGS), (match) => {
    const [whole, between] = match
    const end = match.index + whole.length
    const start = between === undefined ? match.index : end - between.length
    return { start, end, kind: 'comment' as const }
  }).filter(({ start }) => !TYPE_FOLLOWER.test(text.slice(start, start + 1)))
  return [...regions, ...words].sort(
    (first, second) => first.start - second.start,
  )
}

/**
 * Lists the parts of a source that are written and no code: comments, texts and, where a file can hold markup, the words between its tags.
 * Called by {@link createFigureGate}, which passes over a name of the code that is spelled like a hidden word.
 * @param text - The whole source.
 * @param path - Its path, whose extension names the language.
 * @returns The parts in order.
 * @example writtenRegionsOf("<p>Hi</p>", 'a.tsx') // => [{ start: 3, end: 5, kind: 'comment' }]
 */
export function writtenRegionsOf(
  text: string,
  path: string,
): readonly NonCodeRegion[] {
  return withWordsBetweenTags(text, path, textRegionsOf(text, path))
}
