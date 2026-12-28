import type { TextRange } from './maskedSource'
import { maskFoundRanges } from './maskRunSecrets'
import { beginsPhpEscape, phpEscapesAt, type PhpEscape } from './phpEscapesAt'
import { PhpSecretText } from './phpSecretText'
import { readPhpSecretAt } from './readPhpSecretAt'

const ASCII_COUNT = 0x80
const BLANK = 0x20
const PLUS = 0x2b
const BACKSLASH = 0x5c

/** What a text holds of the secrets of a run. */
export type FoundSecrets = {
  /** The secrets, in order; those that overlap are one. */
  ranges: TextRange[]
  /** Where the first secret can have begun that the end of the text cuts, even if only a sign before it stands there; the text's length without one. */
  unfinishedFrom: number
  /** The same for one of which a part stands there. */
  begunFrom: number
}

/** Adds a range behind the others, or to the last one it overlaps. */
function addRange(ranges: TextRange[], range: TextRange): void {
  const last = ranges.at(-1)
  if (last && range.start < last.end) last.end = Math.max(last.end, range.end)
  else ranges.push(range)
}

/** Moves a place to the start of the secret it stands in, so that nobody cuts a text there. Called by {@link PhpSecretFinder.find}. */
const outsideOf = (ranges: readonly TextRange[], place: number): number =>
  ranges.findLast(({ start, end }) => start < place && place < end)?.start ??
  place

/** Counts the backslashes before the last one to the escape a secret begins with: JSON in JSON writes `\\\\u00e9` for `é`. Called by {@link PhpSecretFinder.find}. */
function beginOf(text: string, at: number, secret: PhpSecretText): number {
  if (text.charCodeAt(at) !== BACKSLASH || secret.text.startsWith('\\'))
    return at
  let start = at
  while (text.charCodeAt(start - 1) === BACKSLASH) start -= 1
  return start
}

/**
 * Finds the secrets of a run of PHP in a text, however PHP wrote them ({@link readPhpSecretAt}).
 *
 * Why it exists: values, output, errors and the names of data sets hide the same secrets, and the output needs to know besides where one has begun that the next chunk completes ({@link createFoundValueMaskStage}).
 * Made by {@link PhpRunSecrets} from what it read, and again when it read more; what the run itself brings is added. A text is gone through once; only a place where a secret can begin costs more, up to the length of the secret.
 *
 * @example new PhpSecretFinder(['summer&<88']).mask('{"x":"summer&\\u003C88"}') // => '{"x":"[masked]"}'
 */
export class PhpSecretFinder {
  /** The secrets by their first character, for those of ASCII. */
  private readonly byFirst: PhpSecretText[][] = Array.from(
    { length: ASCII_COUNT },
    () => [],
  )
  /** Those that begin with any other character. */
  private readonly beyondAscii: PhpSecretText[] = []
  /** Those whose beginning an HTML entity can stand for: a sign, or the letters of `&fjlig;`. */
  private readonly startingWithEntity: PhpSecretText[] = []

  /** @param secrets - The secrets as they are; an empty one is left out. */
  constructor(secrets: Iterable<string>) {
    this.add(secrets)
  }

  /** Adds secrets that were not among those before; a request of a web server brings new ones each time. */
  add(secrets: Iterable<string>): void {
    for (const text of new Set(secrets)) {
      if (text === '') continue
      const secret = new PhpSecretText(text)
      const code = text.charCodeAt(0)
      this.startingWith(code).push(secret)
      if (/^(?:[^A-Za-z0-9]|fj)/.test(text))
        this.startingWithEntity.push(secret)
    }
  }

  /** Hides the secrets of a text. @returns The text with `[masked]` in place of each. */
  readonly mask = (text: string): string =>
    maskFoundRanges(text, (shown) => this.find(shown).ranges)

  /** Finds the secrets in a text, and where the end of the text can have cut one. */
  find(text: string): FoundSecrets {
    const ranges: TextRange[] = []
    let unfinishedFrom = text.length
    let begunFrom = text.length
    for (let at = 0; at < text.length; at++) {
      const { secrets, isCut } = this.candidatesAt(text, at)
      if (isCut) unfinishedFrom = Math.min(unfinishedFrom, at)
      for (const secret of secrets) {
        const read = readPhpSecretAt(text, at, secret)
        if (read.end !== undefined)
          addRange(ranges, { start: beginOf(text, at, secret), end: read.end })
        if (read.isUnfinished) unfinishedFrom = Math.min(unfinishedFrom, at)
        if (read.isBegun) begunFrom = Math.min(begunFrom, at)
      }
    }
    return {
      ranges,
      unfinishedFrom: outsideOf(ranges, unfinishedFrom),
      begunFrom: outsideOf(ranges, begunFrom),
    }
  }

  private startingWith(code: number): PhpSecretText[] {
    return this.byFirst[code] ?? this.beyondAscii
  }

  /** Lists the secrets that can begin at a place. Called by {@link find} for each place. */
  private candidatesAt(
    text: string,
    at: number,
  ): { secrets: Iterable<PhpSecretText>; isCut: boolean } {
    const code = text.charCodeAt(at)
    if (code === BACKSLASH && text.charCodeAt(at + 1) === BACKSLASH)
      return { secrets: this.beforeBackslashes(text, at), isCut: false }
    if (code === PLUS)
      return {
        secrets: this.startingWithEscape({ code, end: at + 1 }),
        isCut: false,
      }
    const asWritten = this.startingWith(code)
    if (!beginsPhpEscape(code)) return { secrets: asWritten, isCut: false }
    const { escapes, isCut } = phpEscapesAt(text, at)
    return {
      secrets: new Set([
        ...asWritten,
        ...escapes.flatMap((escape) => this.startingWithEscape(escape)),
      ]),
      isCut,
    }
  }

  /** Lists the secrets that can begin where more backslashes follow: one that begins with them itself is read from the first one on, and every other from the last. */
  private beforeBackslashes(text: string, at: number): PhpSecretText[] {
    return text.charCodeAt(at - 1) === BACKSLASH
      ? []
      : this.startingWith(BACKSLASH)
  }

  /** Lists the secrets whose first character an escape, or a plus sign, can stand for. */
  private startingWithEscape({ code, name }: PhpEscape): PhpSecretText[] {
    if (name !== undefined) return this.startingWithEntity
    return code === PLUS
      ? [...this.startingWith(PLUS), ...this.startingWith(BLANK)]
      : this.startingWith(code)
  }
}
