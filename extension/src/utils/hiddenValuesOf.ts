import { WIKI_HIDDEN_CODE_VALUE_MIN_CHARS } from '../constants'
import type { OneBasedLine } from '../domainTypes'

import { giverOf, type Giver } from './giverOf'
import { isWordIn } from './isWordIn'
import { knownSecretRangesOf } from './knownSecretRangesOf'
import { languageOf, lineStartsOf, type TextRange } from './maskedSource'
import { rangesByLine, type PartOfLine } from './rangesByLine'
import { secretNamesIn } from './secretNamesIn'
import { lineAt } from './sourcePlaces'
import { textRegionsOf, type NonCodeRegion } from './textRegionsOf'
import { valueReachOf, type ValueReach } from './valueReachOf'
import { withoutOrdinaryWords } from './withoutOrdinaryWords'

/** A value a source hides. */
export type HiddenValue = {
  /** As the source writes it, with its punctuation and without the quote marks around it. */
  written: string
  /** The number of the line it begins on. */
  line: OneBasedLine
  /** Where no figure may show it. */
  reach: ValueReach
}

/** A text of a hidden part that can be a value, with who gives it. */
type Candidate = { start: number; written: string; giver: Giver | 'shape' }

/** A text between two quote marks of one kind; the first one stands behind no letter, as that of “don't” does. */
const QUOTED = /(?<![\p{L}\p{N}])(["'`])((?:\\.|(?!\1)[^\\])*)\1/gu
/** What joins two texts in quotes to one: `'a' + 'b'`. */
const JOINING = /^\s*(?:[+.&~]|\.\.|\|\|)?\s*$/
/** A text that is a text in quotes again: `"'a'"`, as a template writes one into an attribute. */
const QUOTED_AGAIN = /^\s*(["'`])([^]*)\1\s*$/
/** What a comment writes between the name of a secret and its value. */
const SAYING = /^["'`]?\s*(?:is|was|[:=])?\s*$/i
/** What stands behind a text that is the name of something: `{ 'Content-Type': type }`. */
const BEHIND_NAME = /^\s*\]?\s*(?::(?!:)|=(?!=))/
/** What stands before the name of a module. */
const BEFORE_MODULE = /(?:\bfrom|\bimport|\b(?:import|require)\()\s*$/
/** The quote marks around a text, with the letters and signs of a raw one. */
const OPENING_QUOTES = /^(?:[a-z]{0,2}#*)?(?:"""|'''|["'`])/i
const CLOSING_QUOTES = /(?:"""|'''|["'`])#*$/
/** A number that stands in code by itself. */
const NUMBER = /(?<![\w$.])\d[\d_]*\d(?![\w$.])/g
/** What stands between the name of a secret and its value where no quote mark tells: the end of the name's own quotes, then `=`, `:`, `=>` or blanks. */
const GIVING = /^["'`\]]*(\s*(?:=>|:=|[:=])\s*|\s+)["'`]?/
/** Where a value without quote marks can end: at a comment, a blank, or a sign that separates values. */
const BARE_ENDS = [/\s(?:#|\/\/|;|\*\/|-->)|$/, /\s|$/, /[\s,;&|()}\]>"'`<]|$/]
/** The default of a variable in shell code: `${NAME:-value}`. */
const SHELL_DEFAULT = /\$\{\w+:?[-=]([^}]+)\}/g
/** What stands around a word and does not belong to it. */
const AROUND_WORD = /^[\s("'`{<[=:)\]},;]+|[\s)"'`}>\],;:.=]+$/g
/** Files whose lines are written sentences. */
const DOCUMENT_PATH = /\.(?:mdx?|rst|adoc)$/i
/** A word of a sentence that looks like a key: letters and digits in one word, or a long number. */
const LIKE_KEY = /^(?=\S*\p{N})(?=\S*[^\d\s.,:/%+-]|\S*\d{6})\S{5,}$/u

/** Reads the values of one source. Called by {@link hiddenValuesOf}. */
class HiddenValueReader {
  private readonly regions: readonly NonCodeRegion[]
  private readonly regionEnds: ReadonlyMap<number, NonCodeRegion>
  private readonly names: readonly TextRange[]
  private readonly language: ReturnType<typeof languageOf>
  readonly candidates: Candidate[] = []

  constructor(
    private readonly text: string,
    private readonly path: string,
    private readonly hidden: readonly PartOfLine[],
  ) {
    this.regions = textRegionsOf(text, path)
    this.regionEnds = new Map(
      this.regions.map((region) => [region.end, region]),
    )
    this.names = secretNamesIn(text, path)
    this.language = languageOf(path, /^.*/.exec(text)![0])
  }

  read(): Candidate[] {
    for (const { start, end } of rangesByLine(
      this.text,
      knownSecretRangesOf(this.text),
    ))
      // A sentence can end behind a key.
      this.add(
        start,
        this.text.slice(start, end).replace(/[.,;:!?]+$/, ''),
        'shape',
      )
    this.readRegions()
    for (const part of this.hidden) this.readLine(part)
    this.readWords()
    return this.candidates
  }

  private add(start: number, written: string, giver: Candidate['giver']): void {
    this.candidates.push({ start, written: written.trim(), giver })
  }

  /** Adds a text in quotes. The name of a module is no value. */
  private addQuoted(start: number, end: number, written: string): void {
    if (BEFORE_MODULE.test(this.text.slice(Math.max(0, start - 20), start)))
      return
    const giver = this.giverAt(start, end)
    this.add(start, written, giver)
    const inner = QUOTED_AGAIN.exec(written)?.[2]
    if (inner !== undefined) this.add(start, inner, giver)
  }

  /** Who gives a text in quotes. A comment and a document quote code between their words, so there only a name directly before it does. */
  private giverAt(start: number, end: number): Giver {
    const isSaid =
      DOCUMENT_PATH.test(this.path) || this.regionAt(start)?.kind === 'comment'
    if (!isSaid) {
      const giver = giverOf(this.text, start, (at) => this.regionEnds.get(at))
      const isName =
        giver === 'nobody' && BEHIND_NAME.test(this.text.slice(end, end + 20))
      return isName ? 'other' : giver
    }
    const name = this.names.findLast(({ end }) => end <= start)
    return name && SAYING.test(this.text.slice(name.end, start))
      ? 'secret'
      : 'other'
  }

  private regionAt(place: number): NonCodeRegion | undefined {
    return this.regions.find(({ start, end }) => place >= start && place < end)
  }

  /** The texts in quotes that begin in a hidden part, also those that run over several lines, and each row of them that the code joins. */
  private readRegions(): void {
    let row = { start: 0, end: -1, written: '' }
    for (const { start, end, kind } of this.regions) {
      if (kind !== 'text' || !this.isHiddenAt(start)) continue
      const written = this.text
        .slice(start, end)
        .replace(OPENING_QUOTES, '')
        .replace(CLOSING_QUOTES, '')
      this.addQuoted(start, end, written)
      const isJoined =
        row.end !== -1 && JOINING.test(this.text.slice(row.end, start))
      row = isJoined
        ? { ...row, end, written: row.written + written }
        : { start, end, written }
      if (isJoined) this.addQuoted(row.start, end, row.written)
    }
  }

  private isHiddenAt(place: number): boolean {
    return this.hidden.some(({ start, end }) => place >= start && place < end)
  }

  /** Reads one hidden part by itself: quote marks a comment or an unknown language pairs in its own way, numbers, and values without quote marks. */
  private readLine(part: PartOfLine): void {
    const { start, end } = part
    const written = this.text.slice(start, end)
    // With the sign before it, which tells an opening quote mark from a closing one.
    const before = Math.max(0, start - 1)
    for (const { index, 0: whole, 2: quoted = '' } of this.text
      .slice(before, end)
      .matchAll(QUOTED))
      this.addQuoted(before + index, before + index + whole.length, quoted)
    for (const { index, 0: number } of written.matchAll(NUMBER))
      this.addQuoted(start + index, start + index + number.length, number)
    for (const { index, 1: value = '' } of written.matchAll(SHELL_DEFAULT))
      this.add(start + index, value, 'secret')
    this.readBare(part)
  }

  /** Reads what stands behind the names of secrets of a hidden part without quote marks. */
  private readBare(part: PartOfLine): void {
    const lineStart = this.text.lastIndexOf('\n', part.start - 1) + 1
    const from = this.beginOfRun(part.start)
    const names = this.names.filter(
      ({ start }) => start >= lineStart && start < part.end,
    )
    // A value on a line below its name.
    if (!names.length && this.language === 'writing')
      this.add(from, this.text.slice(from, part.end), 'secret')
    for (const name of names) this.readBehind(name, from, part.end)
  }

  /** Reads what stands behind one name, unless that begins before the hidden part or is no value. */
  private readBehind(name: TextRange, from: number, end: number): void {
    const [giving = '', sign] =
      GIVING.exec(this.text.slice(name.end, end)) ?? []
    const at = name.end + giving.length
    if (sign === undefined || at < from || !this.isBareAt(at)) return
    const isGiven = sign.trim() !== '' || this.isFlag(name.start)
    this.addBare(at, this.text.slice(at, end), isGiven)
  }

  /** Whether a value without quote marks can begin at a place: one behind a quote mark is read as a text. */
  private isBareAt(place: number): boolean {
    return this.isWriting(place) && this.regionAt(place)?.start !== place - 1
  }

  /** Adds a value without quote marks, once for each place it can end at. Behind a blank alone a word is one of a sentence unless it looks like a key, and what a bracket follows is the name of a function. */
  private addBare(start: number, rest: string, isGiven: boolean): void {
    for (const pattern of BARE_ENDS) {
      const end = rest.search(pattern)
      const written = rest.slice(0, end).replace(AROUND_WORD, '')
      if (rest[end] === '(') continue
      if (isGiven || LIKE_KEY.test(written)) this.add(start, written, 'secret')
    }
  }

  private isFlag(nameStart: number): boolean {
    return /(?:^|\s)--?[\w-]*$/.test(
      this.text.slice(Math.max(0, nameStart - 40), nameStart),
    )
  }

  /** Where the run of signs begins that a hidden part cuts: `winter-7` of `winter-[masked]`. */
  private beginOfRun(place: number): number {
    let start = place
    while (start > 0 && /[^\s"'`=:(),;{}<>[\]]/.test(this.text[start - 1]!))
      start -= 1
    return start
  }

  /** Whether a place is writing and no code, whose bare words are names: anywhere but in code, and there in a comment or a text. */
  private isWriting(place: number): boolean {
    return this.language !== 'names' || this.regionAt(place) !== undefined
  }

  /** The words of comments, settings and documents that look like a key; a text in quotes is read as a whole. */
  private readWords(): void {
    const read = withoutOrdinaryWords(this.text, this.path)
    for (const part of this.hidden) {
      const from = this.beginOfRun(part.start)
      for (const { index, 0: run } of read
        .slice(from, part.end)
        .matchAll(/[^\s"'`]+/g)) {
        const isInText = this.regionAt(from + index)?.kind === 'text'
        if (isInText || !this.isWriting(from + index)) continue
        // Also what an attribute without quote marks holds: `value=pin-1`.
        for (const written of [run, run.slice(run.lastIndexOf('=') + 1)])
          if (LIKE_KEY.test(written.replace(AROUND_WORD, '')))
            this.add(from + index, written.replace(AROUND_WORD, ''), 'other')
      }
    }
  }
}

/**
 * Lists the values a source hides, each as it is written, with where no figure may show it.
 *
 * Why: what is hidden is found by the line, and a line that names a secret hides the class of a field and the name of an algorithm with it. A figure shows many lines of many files, so it has to know which text of a hidden part must not stand at any other place.
 * It reads each part in every way it can be read (quote marks, bare words, numbers, lines below a name), because a reading that is missing would let the value out; a reading too many hides a line that nobody needs less.
 * Called by {@link readFigureSource} once for a source.
 *
 * @param text - The source's lines joined by line feeds.
 * @param path - Its path, whose extension names the language.
 * @param hidden - What is hidden of it, line by line.
 * @param shown - The lines as they may be shown; what they show as a word of its own can be no secret.
 * @returns The values, each once.
 * @example
 * hiddenValuesOf("const password = '#1234'", 'a.ts', [{ start: 17, end: 24, line: 1 }], ['const password = [masked]'])
 * // => [{ written: '#1234', line: 1, reach: 'everywhere' }]
 */
export function hiddenValuesOf(
  text: string,
  path: string,
  hidden: readonly PartOfLine[],
  shown: readonly string[],
): HiddenValue[] {
  // Most sources hide nothing.
  if (!hidden.length) return []
  const shownText = shown.join('\n')
  const lineStarts = lineStartsOf(text)
  const values = new Map<string, HiddenValue>()
  for (const { start, written, giver } of new HiddenValueReader(
    text,
    path,
    hidden,
  ).read()) {
    if (written.length < WIKI_HIDDEN_CODE_VALUE_MIN_CHARS) continue
    const reach = valueReachOf(written, giver, () =>
      isWordIn(shownText, written),
    )
    const key = `${reach} ${written}`
    if (reach !== undefined && !values.has(key))
      values.set(key, { written, line: lineAt(lineStarts, start) + 1, reach })
  }
  return [...values.values()]
}
