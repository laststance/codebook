import {
  WIKI_SENTENCE_MIN_WORDS,
  WIKI_SETTINGS_SENTENCE_MIN_WORDS,
} from '../constants'

import { languageOf } from './maskedSource'
import { textRegionsOf, type TextRegion } from './textRegionsOf'

/** Files whose lines are written sentences. */
const DOCUMENT_PATH = /\.(?:mdx?|rst|adoc)$/i
/** A comment of a settings file or a script, by the one sign none of them gives a value with: a `#` between blanks. */
const SETTINGS_COMMENT = /(?<!\S)#+(?=\s)[^\n]*/g
/**
 * A word of a sentence: letters, with the signs a sentence writes around them.
 * No such word is one that stands behind the sign of a name (`password: `), behind a flag of a command (`--password `) or at the edge of a table's cell: there it can be the value itself.
 */
const SENTENCE_WORD =
  /(?<!\S)(?<![:=|][ \t]*|(?<!\S)--?\w[\w-]*[ \t]+)[(“‘]?\p{L}+(?:['’]\p{L}+)?[.,;:!?…)”’]*(?!\S)/gu
/** A path of plain letters given to what sends a browser there: an address its user reads (`redirect('/login')`). */
const PUBLIC_ROUTE =
  /(?<=(?<![\w$.])(?:redirect|permanentRedirect|navigate|router\.push|router\.replace)\(|\bhref=\{?)(["'`])(?:\/[a-z]+)+\/?\1/g
/** The quotes around a text, with the letters and signs of a raw one. */
const OPENING_QUOTES = /^(?:\w{0,2}#*)?["'`]+/
const CLOSING_QUOTES = /["'`]+#*$/

/** Replaces what a pattern finds by blanks, so every other character keeps its place. Called by {@link withoutOrdinaryWords} and {@link withoutSentence}. @example blanked('a bc', /b/g) // => 'a  c' */
const blanked = (text: string, pattern: RegExp): string =>
  text.replace(pattern, (found) => ' '.repeat(found.length))

/** Blanks the words of a sentence; fewer words than a sentence has can be a value and stay. Called by {@link withoutOrdinaryWords}. @example withoutSentence('Try it with a-1', 2) // => '            a-1' */
const withoutSentence = (text: string, least: number): string =>
  (text.match(SENTENCE_WORD)?.length ?? 0) < least
    ? text
    : blanked(text, SENTENCE_WORD)

/** Finds what a text in quotes says. Called by {@link sentenceIn}. @returns The place of its words, or `undefined` where its quote marks stand against a word (`don't`), so they may not belong together. @example quotedPartOf("say('No.')", { start: 4, end: 9, kind: 'text' }) // => { start: 5, end: 8 } */
function quotedPartOf(
  text: string,
  { start, end }: TextRegion,
): { start: number; end: number } | undefined {
  // The letters of a raw text (`rb"…"`) belong to its quotes.
  const isApart =
    /(?:^|\W)[bfru]{0,2}$/i.test(text.slice(Math.max(0, start - 3), start)) &&
    !/\w/.test(text[end] ?? '')
  const quoted = text.slice(start, end)
  const opening = OPENING_QUOTES.exec(quoted)?.[0].length ?? 0
  const closing = CLOSING_QUOTES.exec(quoted.slice(opening))?.[0].length ?? 0
  return isApart ? { start: start + opening, end: end - closing } : undefined
}

/** Finds the part of a comment or a text in quotes that can be a sentence. Called by {@link withoutOrdinaryWords}. @param isSettings - Whether the file is read as settings, whose comments are found by {@link SETTINGS_COMMENT} and whose quotes close on their line. */
function sentenceIn(
  text: string,
  region: TextRegion,
  isSettings: boolean,
): { start: number; end: number } | undefined {
  if (region.kind === 'text') {
    const isLong = text.slice(region.start, region.end).includes('\n')
    return isSettings && isLong ? undefined : quotedPartOf(text, region)
  }
  return region.kind === 'comment' && !isSettings ? region : undefined
}

/**
 * Blanks the words of a source that only say something: those of a comment, of a message in quotes and of a document, and the public addresses of an app. What is left of a hidden line can be a secret.
 *
 * Why: the words written about a figure's source must repeat nothing hidden, and a line that names a token is hidden with its error message and its comment, whose words every explanation needs.
 * What it takes for a sentence is several plain words in a row of such a part; a word with a digit or another sign, and a word given as a value (`password: …`), stays. So a password of plain letters written into a sentence is not told from its other words.
 * Called by {@link createHiddenTextCheck} once for a source that hides something.
 *
 * @param text - The source's lines joined by line feeds.
 * @param path - Its path, whose extension names the language.
 * @returns A text of the same length.
 * @example withoutOrdinaryWords("fail('Token expired: a-1')", 'src/a.ts') // => "fail('               a-1')"
 */
export function withoutOrdinaryWords(text: string, path: string): string {
  const read = blanked(text, PUBLIC_ROUTE)
  if (DOCUMENT_PATH.test(path))
    return read.replace(/[^\n]+/g, (line) =>
      withoutSentence(line, WIKI_SETTINGS_SENTENCE_MIN_WORDS),
    )
  const isSettings = languageOf(path, /^.*/.exec(text)![0]) === 'writing'
  const pieces: string[] = []
  let copiedUpTo = 0
  for (const region of textRegionsOf(text, path)) {
    const sentence = sentenceIn(text, region, isSettings)
    if (!sentence) continue
    pieces.push(
      read.slice(copiedUpTo, sentence.start),
      withoutSentence(
        read.slice(sentence.start, sentence.end),
        WIKI_SENTENCE_MIN_WORDS,
      ),
    )
    copiedUpTo = sentence.end
  }
  pieces.push(read.slice(copiedUpTo))
  const written = pieces.join('')
  return isSettings
    ? written.replace(SETTINGS_COMMENT, (comment) =>
        withoutSentence(comment, WIKI_SETTINGS_SENTENCE_MIN_WORDS),
      )
    : written
}
