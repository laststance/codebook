import { posix } from 'node:path'

import {
  WIKI_RARE_WORD_FILE_LIMIT,
  WIKI_RARE_WORD_LIMIT,
  WIKI_RARE_WORD_MIN_CHARS,
  WIKI_RARE_WORD_SHARE,
} from '../constants'

/** A source with the words of the question that its text or its path holds. */
type WordSource = { path: string; words: readonly string[] }

/** Tells whether a source is prose, which holds most words without answering for the code. Called by {@link rareWordFilesOf} and by {@link readablePathsOf}. @example isProsePath('docs/api/hooks.md') // => true */
export function isProsePath(path: string): boolean {
  return ['.md', '.mdx'].includes(posix.extname(path).toLowerCase())
}

/**
 * Finds the words of a question that few sources hold, with the files that hold them.
 *
 * Why: the pages of a Wiki say what a chapter explains, not what stands in a test or a script, and a question about a hydration test was answered from two other tests, although one file alone holds the word.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for the request that chooses files and for the one that may ask to read more.
 *
 * @param sources - The sources that may be quoted, best match first.
 * @param terms - The question's words, in lower case.
 * @returns At most {@link WIKI_RARE_WORD_LIMIT} words, the rarest first, each with at most {@link WIKI_RARE_WORD_FILE_LIMIT} files, code before prose; a word that only prose holds, or that many files hold, is left out.
 * @example rareWordFilesOf([{ path: 'test/ssr.spec.tsx', words: ['hydration'] }], ['hydration']) // => { hydration: ['test/ssr.spec.tsx'] }
 */
export function rareWordFilesOf(
  sources: readonly WordSource[],
  terms: readonly string[],
): Record<string, string[]> {
  const code = sources.filter(({ path }) => !isProsePath(path))
  const most = Math.max(
    WIKI_RARE_WORD_FILE_LIMIT,
    Math.floor(code.length * WIKI_RARE_WORD_SHARE),
  )
  const found = terms
    .filter((term) => term.length >= WIKI_RARE_WORD_MIN_CHARS)
    .map((term) => ({
      term,
      files: code.filter(({ words }) => words.includes(term)),
    }))
    .filter(({ files }) => files.length > 0 && files.length <= most)
    .sort((first, second) => first.files.length - second.files.length)
    .slice(0, WIKI_RARE_WORD_LIMIT)
  return Object.fromEntries(
    found.map(({ term, files }) => [
      term,
      files.slice(0, WIKI_RARE_WORD_FILE_LIMIT).map(({ path }) => path),
    ]),
  )
}
