import { redactSecretText } from './redactSecretText'

/** A run of 20 or more letters and digits that nothing divides, as a key is written. */
const UNDIVIDED_RUN = /[A-Za-z0-9+=]{20,}/g

/** The same with the two signs of base64url, which also divide the words of names and ids. */
const DIVIDED_RUN = /[A-Za-z0-9_-]{20,}/g

/** The same with the sign of base64 that also divides the folders of a path. */
const SLASHED_RUN = /[A-Za-z0-9+/=]{20,}/g

/** 32 hexadecimal digits in a row: a key, or a digest. */
const HEXADECIMAL_KEY = /[0-9a-f]{32}/i

/** What a name is made of: a word, a run of capitals, a number. */
const NAME_PIECE = /[A-Z]?[a-z]+|[A-Z]+|\d+/g

/**
 * Below so many characters per piece, a run changes between letters, digits and case too often to be a name; a random one has about 2.
 * Measured on 19,727 names and ids of this repository and on random keys of 20 to 43 characters: one name is taken for a key, and 91 to 100 of 100 keys are seen.
 */
const UNDIVIDED_NAME_PIECE_CHARS = 3
const DIVIDED_NAME_PIECE_CHARS = 2.5

/**
 * A path holds at least one part that is a name; in a key with slashes no part is. A part of fewer characters says nothing either way.
 * Measured on 198,835 paths of repositories, build folders, crates and caches of a Mac, and on random base64 keys of 16 to 48 bytes with a slash: 6 paths are taken for a key, each in a folder with a random name, and 91 to 97 of 100 keys are seen.
 */
const PATH_NAME_PIECE_CHARS = 3.5
const PATH_NAME_MIN_CHARS = 4

/** The average length of the pieces of a run. @example averagePieceLength('getUser2') // => 8 / 3 */
function averagePieceLength(run: string): number {
  const pieces = run.match(NAME_PIECE) ?? []
  return pieces.join('').length / pieces.length
}

/** Says whether an undivided run looks drawn at random. */
function isRandomUndividedRun(run: string): boolean {
  if (HEXADECIMAL_KEY.test(run)) return true
  return (
    /\d/.test(run) &&
    /[A-Za-z]/.test(run) &&
    averagePieceLength(run) < UNDIVIDED_NAME_PIECE_CHARS
  )
}

/** Says whether a run with dividers looks drawn at random: only one with digits and both cases, which a UUID, a date or a file's name does not have. */
function isRandomDividedRun(run: string): boolean {
  return (
    /\d/.test(run) &&
    /[a-z]/.test(run) &&
    /[A-Z]/.test(run) &&
    averagePieceLength(run) < DIVIDED_NAME_PIECE_CHARS
  )
}

/** Says whether a run with slashes is a key, and no path. @example isRandomSlashedRun('src/components/UserCard2') // => false */
function isRandomSlashedRun(run: string): boolean {
  return (
    isRandomDividedRun(run) &&
    run
      .split('/')
      .every(
        (part) =>
          part.length < PATH_NAME_MIN_CHARS ||
          averagePieceLength(part) < PATH_NAME_PIECE_CHARS,
      )
  )
}

/**
 * Says whether a text looks like a credential by itself, whatever it is called: a known form ({@link redactSecretText}, the rule of `devServer.env`), or a long random run.
 * Called by {@link secretArgumentValues} for each argument of a program. A commit's or a file's hash counts as random, a UUID does not.
 * @param text - The text.
 * @example hasSecretShape('gret') // => false
 * @example hasSecretShape('q7RzT0aXb93LkVw2MnY4') // => true
 */
export function hasSecretShape(text: string): boolean {
  return (
    redactSecretText(text) !== text ||
    (text.match(UNDIVIDED_RUN) ?? []).some(isRandomUndividedRun) ||
    (text.match(DIVIDED_RUN) ?? []).some(isRandomDividedRun) ||
    (text.match(SLASHED_RUN) ?? []).some(isRandomSlashedRun)
  )
}
