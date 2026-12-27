import { isSecretName } from './isSecretName'
import type { NonCodeRegion } from './textRegionsOf'

/**
 * What the names around a value say of it:
 * - `secret`: the name of a secret gives it: `pin` of `password = 'pin'`, `login(password, 'pin')` and `setPassword('pin')`
 * - `under`: it stands in what such a name is given: `tokens = { room: 'pin' }`
 * - `other`: a name of its own gives it, and that names no secret: `placeholder="Enter it"`
 * - `public`: its name says that it is written for everybody: `class="wide"`
 * - `nobody`: no name says what it is: `connect('admin', 'pin')` and `value="pin"`
 */
export type Giver = 'secret' | 'under' | 'other' | 'public' | 'nobody'

/** How far before a value its names are looked for. */
const LOOKED_BACK_CHARS = 2_000
/** How long a name with the signs behind it can be. */
const NAME_CHARS = 120
/** A name at the end of a text: a word, names joined by dots, or a key in quotes. */
const NAME_AT_END =
  /(?:([\p{L}_$@#:][\p{L}\p{N}_$.@:-]*?):{0,2}|(["'`])([\p{L}_$][\p{L}\p{N}_$ .:-]{0,80})\2)[\s\]?!]*$/u
/** Names that say nothing of what they hold. */
const NEUTRAL_NAME =
  /^(?:value|(?:default|initial)value|default|fallback|content|contents|data|text|raw|plain|example)$/i
/** Names whose value is no secret in any project: the style and the kind of an element, the form of a request, the way a key is made. */
const PUBLIC_NAME =
  /^(?:class|classname|style|type|role|method|algorithms?|content-type|accept|autocomplete|expiresin|maxage|charset|encoding|samesite|viewbox)$/i
/** A name with its type before the sign that gives it a value: `pin: string` of `pin: string = 'x'`. */
const NAME_WITH_TYPE =
  /([\p{L}_$][\p{L}\p{N}_$]*)[?!]?\s*:\s*[^=:;"'`(){}\n]{1,80}$/u
const OPENING_BRACKETS = '([{'
const CLOSING_BRACKETS = ')]}'
/** The signs that give a value to the name before them, or compare the two. */
const GIVING_SIGNS = '=:!'

/** The name a text ends with. Called by {@link GiverReader}. @example nameAtEnd("headers['x-key'] ") // => 'x-key' */
function nameAtEnd(text: string): string | undefined {
  const found = NAME_AT_END.exec(text)
  return found?.[1] ?? found?.[3]
}

/** Walks from a value back to the names that give it. Called by {@link giverOf}. */
class GiverReader {
  /** What the nearest name says of the value; one that says nothing leaves it open. */
  private named: 'other' | 'public' | undefined
  private isNamed = false
  private isInObject = false
  /** How many brackets that closed before the value are passed over. */
  private closed = 0
  /** Whether nothing but the way to the value was met since the last bracket. */
  private isDirect = true

  constructor(
    private readonly text: string,
    private at: number,
    private readonly regionEndingAt: (end: number) => NonCodeRegion | undefined,
  ) {}

  read(): Giver {
    const least = Math.max(0, this.at - LOOKED_BACK_CHARS)
    let found: Giver | undefined
    while (found === undefined && this.at > least) found = this.step()
    return found ?? this.withoutSecret()
  }

  /** What is known of a value no name of a secret gives. */
  private withoutSecret(): Giver {
    return this.named ?? 'nobody'
  }

  /** Reads the text, the comment or the sign before the place. @returns The answer, once it is known. */
  private step(): Giver | undefined {
    const region = this.regionEndingAt(this.at)
    this.at = region?.start ?? this.at - 1
    if (region) return undefined
    const sign = this.text[this.at]!
    if (OPENING_BRACKETS.includes(sign)) return this.leaveBracket(sign)
    if (CLOSING_BRACKETS.includes(sign)) this.closed += 1
    return this.closed > 0 ? undefined : this.readSign(sign)
  }

  private readSign(sign: string): Giver | undefined {
    if (sign === ';') return this.withoutSecret()
    if (sign === '?') this.passChoice()
    if (!this.isDirect) return undefined
    if (sign === ',') return this.passSibling()
    return GIVING_SIGNS.includes(sign) ? this.passSign() : undefined
  }

  /** What another function is given says nothing of what its result is given to. */
  private leaveBracket(sign: string): Giver | undefined {
    if (this.closed > 0) {
      this.closed -= 1
      return undefined
    }
    this.isDirect = true
    // Braces around a value alone are those of a template: `password={'x'}`.
    this.isInObject ||= sign === '{' && this.isNamed
    const called = sign === '(' ? nameAtEnd(this.before()) : undefined
    if (called === undefined) return undefined
    return isSecretName(called) ? this.note(called) : this.withoutSecret()
  }

  /** `pin = isOld ? 'x' : 'y'`: the colon before the second value gave it no name. */
  private passChoice(): void {
    if (/[?.:]/.test(this.text[this.at + 1] ?? '')) return
    this.named = undefined
    this.isNamed = false
    this.isDirect = true
  }

  /** The value before this one in its list can name it: `set('x-api-key', 'x')`. */
  private passSibling(): Giver | undefined {
    this.isDirect = false
    const name = nameAtEnd(this.before())
    return name !== undefined && isSecretName(name)
      ? this.note(name)
      : undefined
  }

  private passSign(): Giver | undefined {
    // What an arrow answers is given to what the arrow is given to.
    this.isDirect = this.text[this.at + 1] === '>'
    while (GIVING_SIGNS.includes(this.text[this.at - 1] ?? ' ')) this.at -= 1
    const before = this.before()
    return (
      this.note(NAME_WITH_TYPE.exec(before)?.[1]) ??
      this.note(nameAtEnd(before))
    )
  }

  /** Notes a name that gives the value. @returns The answer when it is that of a secret. */
  private note(name: string | undefined): Giver | undefined {
    if (name === undefined) return undefined
    const isNearest = !this.isNamed
    this.isNamed = true
    if (isSecretName(name)) return this.isInObject ? 'under' : 'secret'
    if (isNearest && !NEUTRAL_NAME.test(name))
      this.named = PUBLIC_NAME.test(name) ? 'public' : 'other'
    return undefined
  }

  private before(): string {
    return this.text.slice(Math.max(0, this.at - NAME_CHARS), this.at)
  }
}

/**
 * Tells which name gives a value of a source: the one directly before it, or those of the lists and objects it stands in.
 *
 * Why: a line that names a secret is hidden whole, with values that are none, such as the class of a password's field. Which of them the secret is decides what a figure must not show at any other place ({@link hiddenValuesOf}).
 * Called by {@link hiddenValuesOf} for each value of a hidden line.
 *
 * @param text - The source's lines joined by line feeds.
 * @param start - Where the value begins, its quote mark included.
 * @param regionEndingAt - Answers the text in quotes or the comment that ends at a place.
 * @returns What the names say.
 * @example
 * giverOf("login(password, 'x')", 16, () => undefined)      // => 'secret'
 * giverOf('<a token={t} class="x" />', 19, () => undefined) // => 'other'
 */
export const giverOf = (
  text: string,
  start: number,
  regionEndingAt: (end: number) => NonCodeRegion | undefined,
): Giver => new GiverReader(text, start, regionEndingAt).read()
