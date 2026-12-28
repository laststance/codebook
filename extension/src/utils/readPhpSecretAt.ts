import { beginsPhpEscape, phpEscapesAt } from './phpEscapesAt'
import type { PhpSecretText } from './phpSecretText'

/** What PHP and PHPUnit write in place of the part of a text they leave out. */
const CUT_MARK = '...'
const BLANK = 0x20
const BACKSLASH = 0x5c
/** What an address writes for a blank. */
const PLUS = 0x2b

/** What a text holds of a secret from one place on. */
type PhpSecretReading = {
  /** Where the secret ends; absent when the text goes on otherwise. */
  end?: number
  /** Whether the text ends inside of what can still become the secret. */
  isUnfinished: boolean
  /** Whether it is unfinished with at least a part of a character of the secret in it. */
  isBegun: boolean
}

/** How far a text and a secret were read side by side. */
type Step = {
  at: number
  /** The place in the secret ({@link PhpSecretText}). */
  place: number
}

/** Reads on while each character can be read in one way alone. Called by {@link readPhpSecretAt}. @returns Where another way begins, the secret ends or the two differ. */
function readPlain(text: string, secret: PhpSecretText, from: Step): Step {
  let { at, place } = from
  while (at < text.length && place < secret.byteCount) {
    const code = text.charCodeAt(at)
    if (code === PLUS || beginsPhpEscape(code)) break
    const next = secret.after(place, code)
    if (next < 0) break
    place = next
    at += 1
  }
  return { at, place }
}

/** Tells whether a text and a secret part here for good: the text goes on with another plain character, before any place where it may leave out the rest. Called by {@link readPhpSecretAt}. */
function partsForGood(
  text: string,
  secret: PhpSecretText,
  { at, place }: Step,
): boolean {
  if (at === text.length || place >= Math.min(secret.cutFrom, secret.byteCount))
    return false
  const code = text.charCodeAt(at)
  return code !== PLUS && !beginsPhpEscape(code)
}

/**
 * Reads over a run of backslashes at once. JSON in JSON doubles each of them, so the run holds those of the secret, however many it has, and the last one can belong to an escape behind the run.
 * Called by {@link waysOver}. Without it each of them would be read in as many ways as there are behind it.
 * @returns The two places that differ: right behind the run, and right before its last one.
 */
function waysOverBackslashes(
  text: string,
  secret: PhpSecretText,
  { at, place }: Step,
): Step[] {
  let end = at + 1
  while (text.charCodeAt(end) === BACKSLASH) end += 1
  /** The place in the secret once as many of its own as stand in the run were read. */
  const behind = (count: number): number => {
    let next = place
    for (let read = 0; read < count; read++) {
      const following = secret.after(next, BACKSLASH)
      if (following < 0) break
      next = following
    }
    return next
  }
  const beforeLast = { at: end - 1, place: behind(end - at - 1) }
  const behindAll = { at: end, place: behind(end - at) }
  return [
    ...(beforeLast.at > at ? [beforeLast] : []),
    // Behind the run the secret goes on as it stands only when the last one was its own.
    ...(behindAll.place > place ? [behindAll] : []),
  ]
}

/** Lists the ways a sign can be read that is, or can be, an escape: as it stands first, the deepest layer last. Called by {@link readPhpSecretAt}. */
function waysOver(
  text: string,
  secret: PhpSecretText,
  { at, place }: Step,
): { steps: Step[]; isCut: boolean } {
  const code = text.charCodeAt(at)
  const steps: Step[] = []
  const addPlace = (end: number, next: number): void => {
    if (next >= 0) steps.push({ at: end, place: next })
  }
  const add = (end: number, meant: number): void => {
    if (meant === PLUS) addPlace(end, secret.after(place, BLANK))
    addPlace(end, secret.after(place, meant))
  }
  if (code === BACKSLASH) {
    const over = waysOverBackslashes(text, secret, { at, place })
    if (text.charCodeAt(at + 1) === BACKSLASH)
      return { steps: over, isCut: false }
    steps.push(...over)
  } else add(at + 1, code)
  if (!beginsPhpEscape(code)) return { steps, isCut: false }
  const { escapes, isCut } = phpEscapesAt(text, at)
  for (const { code: meant, name, end } of escapes)
    if (name === undefined) add(end, meant)
    else for (const next of secret.afterEntity(place, name)) addPlace(end, next)
  return { steps, isCut }
}

/** Tells whether the text ends here, or in the mark of a cut. Called by {@link noteParting}. */
const endsAt = (text: string, at: number, mayBeCut: boolean): boolean =>
  at === text.length ||
  (mayBeCut &&
    text.length - at < CUT_MARK.length &&
    CUT_MARK.startsWith(text.slice(at)))

/** Reads the mark of a cut, and the end of the secret that can stand behind it. Called by {@link noteParting}. */
function noteCut(
  text: string,
  secret: PhpSecretText,
  at: number,
  reading: PhpSecretReading,
): void {
  const markEnd = at + CUT_MARK.length
  const tail = readPhpSecretAt(text, markEnd, secret.tail)
  reading.end = Math.max(reading.end ?? 0, tail.end ?? markEnd)
  reading.isUnfinished ||= tail.isUnfinished
  reading.isBegun ||= tail.isUnfinished
}

/** Notes that the text ends here, or that what follows was left out. Called by {@link readPhpSecretAt} where a text and a secret part. */
function noteParting(
  text: string,
  secret: PhpSecretText,
  { at, place }: Step,
  reading: PhpSecretReading,
): void {
  const mayBeCut = place >= secret.cutFrom
  if (endsAt(text, at, mayBeCut)) {
    reading.isUnfinished = true
    reading.isBegun ||= place > 0
  } else if (mayBeCut && text.startsWith(CUT_MARK, at))
    noteCut(text, secret, at, reading)
}

/**
 * Reads a secret from one place of a text on, character by character, each in any form PHP writes it, and in any mix of them; also its beginning alone, where a stack trace (`Db->open('hunter2-is-my-p...')`) or a report of PHPUnit left out the rest.
 *
 * Why it exists: a list of the written forms of a secret never ends, since each flag of `json_encode` and `htmlspecialchars` is chosen by itself. What stands in the text is read back instead ({@link phpEscapesAt}).
 * Called by {@link PhpSecretFinder} for each place where a secret can begin. The time is bounded by the length of the secret: a sign with two readings is tried once in each.
 *
 * @param text - Any text of the run.
 * @param start - The place.
 * @param secret - The secret.
 * @returns Where it ends, and whether more text could complete it.
 * @example readPhpSecretAt('summer&\\u003C88!', 0, new PhpSecretText('summer&<88')) // => { end: 15, isUnfinished: false, isBegun: false }
 */
export function readPhpSecretAt(
  text: string,
  start: number,
  secret: PhpSecretText,
): PhpSecretReading {
  const reading: PhpSecretReading = { isUnfinished: false, isBegun: false }
  const first = readPlain(text, secret, { at: start, place: 0 })
  // Most places part from the secret after a character or two, and a page's run knows hundreds of cookies that begin alike.
  if (partsForGood(text, secret, first)) return reading
  const open: Step[] = [first]
  const tried = new Set<number>()
  for (let from = open.pop(); from; from = open.pop()) {
    const step = readPlain(text, secret, from)
    if (step.place === secret.byteCount)
      return { end: step.at, isUnfinished: false, isBegun: false }
    const key = step.at * (secret.byteCount + 1) + step.place
    if (tried.has(key)) continue
    tried.add(key)
    const ways =
      step.at < text.length ? waysOver(text, secret, step) : undefined
    open.push(...(ways?.steps ?? []))
    if (ways?.isCut) {
      reading.isUnfinished = true
      reading.isBegun ||= step.place > 0
    } else if (!ways || ways.steps.length === 0)
      noteParting(text, secret, step, reading)
  }
  return reading
}
