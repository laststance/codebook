import { posix } from 'node:path'

import {
  WIKI_RARE_WORD_FILE_LIMIT,
  WIKI_RARE_WORD_LIMIT,
  WIKI_RARE_WORD_MIN_CHARS,
} from '../constants'

/** A source with the words of the question that its text or its path holds. */
type WordSource = { path: string; words: readonly string[] }

/** Words of a question, the rarest first, with the files of code that hold them. */
export type RareWords = Record<string, { fileCount: number; files: string[] }>

/** Tells whether a source is prose, which holds most words without answering for the code. Called by {@link rareWordFilesOf} and by {@link readablePathsOf}. @example isProsePath('docs/api/hooks.md') // => true */
export function isProsePath(path: string): boolean {
  return ['.md', '.mdx'].includes(posix.extname(path).toLowerCase())
}

/**
 * Lists the words of a question by how few files of code hold them, with the files that match the question best among those.
 *
 * Why: the pages of a Wiki say what a chapter explains, not what stands in a test or a script, and a question about a hydration test was answered from two other tests, although one file alone holds the word. How few files make a word rare depends on the repository, so the model gets the number and judges.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for the request that chooses files and for the one that may ask to read more.
 *
 * @param sources - The sources that may be quoted, best match first.
 * @param terms - The question's words, in lower case.
 * @returns At most {@link WIKI_RARE_WORD_LIMIT} words, the rarest first, each with the number of files that hold it and at most {@link WIKI_RARE_WORD_FILE_LIMIT} of them; a word that only prose holds is left out.
 * @example rareWordFilesOf([{ path: 'test/ssr.spec.tsx', words: ['hydration'] }], ['hydration']) // => { hydration: { fileCount: 1, files: ['test/ssr.spec.tsx'] } }
 */
export function rareWordFilesOf(
  sources: readonly WordSource[],
  terms: readonly string[],
): RareWords {
  const code = sources.filter(({ path }) => !isProsePath(path))
  const found = terms
    .filter((term) => term.length >= WIKI_RARE_WORD_MIN_CHARS)
    .map((term) => ({
      term,
      files: code.filter(({ words }) => words.includes(term)),
    }))
    .filter(({ files }) => files.length > 0)
    .sort((first, second) => first.files.length - second.files.length)
    .slice(0, WIKI_RARE_WORD_LIMIT)
  return Object.fromEntries(
    found.map(({ term, files }) => [
      term,
      {
        fileCount: files.length,
        files: files
          .slice(0, WIKI_RARE_WORD_FILE_LIMIT)
          .map(({ path }) => path),
      },
    ]),
  )
}

/** Writes the line that tells the model which files hold the rarest words of the question. Called for the request that chooses files and by {@link wikiAnswerPrompt}. @returns `undefined` when no file of code holds one. @example rareWordLineOf({ ssr: { fileCount: 1, files: ['a.ts'] } }) // => 'The words of the question … {"ssr":{"fileCount":1,"files":["a.ts"]}}' */
export function rareWordLineOf(words: RareWords): string | undefined {
  return Object.keys(words).length
    ? `The words of the question by how few files hold them, with the best matching files; a word that few files hold says where to look: ${JSON.stringify(words)}`
    : undefined
}
