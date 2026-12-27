import { PHP_MASKED_VALUE_MIN_CHARS } from '../constants'

/** How many of a long text's last characters PHPUnit writes behind the mark of a cut. */
const EXPORTED_TAIL_CHARS = 7
const LETTER_OR_DIGIT = /^[A-Za-z0-9]$/
/** What HTML 5 writes as one entity with the sign before it, such as `&nvlt;`. */
const JOINED_TO_SIGN: ReadonlySet<number> = new Set([
  0x200a, 0x20d2, 0x20e5, 0x331, 0x333, 0x338, 0xfe00,
])
/** The one entity for two letters. */
const LETTERS_ENTITY = { name: 'fjlig', letters: 'fj' } as const

/** One character of a secret, by the first of its UTF-8 bytes. */
type SecretCharacter = { code: number; text: string; byteCount: number }

/**
 * A secret as {@link readPhpSecretAt} steps through it: by its UTF-8 bytes, since PHP writes some characters byte by byte (`\xC3\xA9`, `%C3%A9`) and others whole. A place in it is the count of the bytes before it.
 * Made by {@link PhpSecretFinder} for each secret of a run.
 * @example new PhpSecretText('é!').after(0, 0xe9) // => 2
 */
export class PhpSecretText {
  readonly byteCount: number
  /** From here on a text may leave out the rest: `hunter2-is-my-p...`. */
  readonly cutFrom: number
  private readonly bytes: Uint8Array
  /** The characters by the place they begin at. */
  private readonly characters = new Map<number, SecretCharacter>()
  /** The two halves of a character beyond 16 bits, which JSON escapes one by one: `\ud83c\udf75`. */
  private readonly halves = new Map<number, number>()
  private tailText: PhpSecretText | undefined

  constructor(readonly text: string) {
    this.bytes = Buffer.from(text)
    this.byteCount = this.bytes.length
    let place = 0
    let cutFrom = Number.POSITIVE_INFINITY
    for (const [count, character] of Array.from(text).entries()) {
      if (count === PHP_MASKED_VALUE_MIN_CHARS) cutFrom = place
      const byteCount = Buffer.byteLength(character)
      const code = character.codePointAt(0)!
      this.characters.set(place, { code, text: character, byteCount })
      if (character.length === 2) {
        this.halves.set(place, character.charCodeAt(0))
        this.halves.set(place + 2, character.charCodeAt(1))
      }
      place += byteCount
    }
    this.cutFrom = cutFrom
  }

  /** The secret's end, which PHPUnit writes behind the mark of a cut. Most texts are never cut, so it is made when it is asked for. */
  get tail(): PhpSecretText {
    this.tailText ??= new PhpSecretText(
      Array.from(this.text).slice(-EXPORTED_TAIL_CHARS).join(''),
    )
    return this.tailText
  }

  /**
   * Steps over one written character, half or byte.
   * @param place - Where the secret goes on.
   * @param code - What the text holds: a code point, a half of one, or the stand-in of a byte ({@link decodePhpBytes}).
   * @returns The place behind it, or -1 when the secret goes on otherwise.
   */
  after(place: number, code: number): number {
    if (code < 0x80) return this.bytes[place] === code ? place + 1 : -1
    const character = this.characters.get(place)
    if (character?.code === code) return place + character.byteCount
    if (this.halves.get(place) === code) return place + 2
    return this.isByteAt(place, code) ? place + 1 : -1
  }

  /** Tells whether the stand-in of a byte is the one that comes next. */
  private isByteAt(place: number, code: number): boolean {
    return (
      code >= 0xdc80 && code <= 0xdcff && this.bytes[place] === code % 0x100
    )
  }

  /**
   * Steps over an HTML entity known by its name alone. It can stand for any sign, but for no letter or digit of English: the one name for two of them is `fjlig`.
   * @param place - Where the secret goes on.
   * @param name - The entity's name.
   * @returns The places behind it: some names hold the mark that is joined to a sign, too.
   */
  afterEntity(place: number, name: string): number[] {
    const character = this.characters.get(place)
    if (!character) return []
    const next = place + character.byteCount
    if (LETTER_OR_DIGIT.test(character.text)) {
      const isPair =
        name === LETTERS_ENTITY.name && this.startsAt(place, LETTERS_ENTITY)
      return isPair ? [place + LETTERS_ENTITY.letters.length] : []
    }
    const follower = this.characters.get(next)
    return follower && JOINED_TO_SIGN.has(follower.code)
      ? [next, next + follower.byteCount]
      : [next]
  }

  /** Tells whether the letters of an entity come next. */
  private startsAt(place: number, { letters }: { letters: string }): boolean {
    return Array.from(letters).every(
      (letter, count) => this.characters.get(place + count)?.text === letter,
    )
  }
}
