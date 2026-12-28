import { hasSecretShape } from './hasSecretShape'

/** The fewest characters that can be told from a name with a number in it. */
const RANDOM_MIN_CHARS = 12
/** A text of letters and digits that nothing divides, and one with the signs that divide the words of a name, too. */
const UNDIVIDED = /^(?=.*\d)(?=.*[a-z])[a-z\d+=]+$/i
const DIVIDED = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])[\w+/=-]+$/
/** What a name is made of: a word, a run of capitals, a number. */
const NAME_PIECE = /[A-Z]?[a-z]+|[A-Z]+|\d+/g
/**
 * Below so many characters per piece a text changes between letters, digits and case too often to be a name.
 * Measured on 2,557 texts with letters and digits in 11,780 files of tools and libraries: about 100 short names are taken for a secret (`subnet-1a2b3c4d`, `glTexImage2D`), and 85 to 93 of 100 random texts of 12 to 18 characters are seen. A text is only asked for beside the name of a secret.
 */
const UNDIVIDED_PIECE_CHARS = 2.75
const DIVIDED_PIECE_CHARS = 2.25
/** A digest that says what it is, as a lock file writes one. */
const DIGEST = /^(?:sha\d+|md5)[-:]/i
/** An address, whose own password {@link knownSecretRangesOf} finds. */
const ADDRESS = /^[a-z][a-z\d+.-]*:\/\//i
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i

/** Whether a text too short for {@link hasSecretShape} changes between letters, digits and case as only a random one does. Called by {@link looksLikeCredential}. @example isShortRandomText('k3J9xQ2mV842') // => true */
function isShortRandomText(text: string): boolean {
  if (text.length < RANDOM_MIN_CHARS) return false
  const pieces = text.match(NAME_PIECE) ?? []
  const pieceLength = pieces.join('').length / pieces.length
  return UNDIVIDED.test(text)
    ? pieceLength < UNDIVIDED_PIECE_CHARS
    : DIVIDED.test(text) && pieceLength < DIVIDED_PIECE_CHARS
}

/**
 * Tells whether a text looks like a credential by itself: letters and digits mixed at random, and no word, path, date, class, colour or UUID.
 *
 * Why beside {@link hasSecretShape}: that one judges the arguments of a program, where any short text is shown; beside the name of a secret a shorter random text is one, too.
 * Called by {@link SecretTextReader} and {@link writtenSecretRangesOf} for a text that no certain name gives.
 *
 * @param text - The text without its quote marks.
 * @returns Whether it looks like one.
 * @example looksLikeCredential('k3J9xQ2mV842')    // => true
 * @example looksLikeCredential('selected-model')  // => false
 */
export function looksLikeCredential(text: string): boolean {
  if ([/\s/, UUID, DIGEST, ADDRESS].some((known) => known.test(text)))
    return false
  return isShortRandomText(text) || hasSecretShape(text)
}
