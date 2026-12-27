import { REDACTION_MASK } from '../constants'

import type { RootHoldTimer } from './createRootHidingStage'
import type { FoundSecrets } from './phpSecretFinder'
import type { ValueMaskStage } from './valueMaskStage'

/** The secrets of a run that finds them in more forms than anyone can list ({@link PhpSecretFinder}). */
export type FoundValueMask = {
  /** Masks the run's secrets in a whole text. */
  mask(text: string): string
  /** Says where they stand, and where the end of the text cuts one. */
  find(text: string): FoundSecrets
}

/**
 * Makes the masker of one output channel for a run whose secrets have no list of forms, so a secret split over two chunks is masked whole.
 *
 * Why it exists: {@link createKnownValueMaskStage} holds back as many characters as the longest form has and compares the end of a text with each form. Without such a list the finder itself says where a secret may have begun: only from there on the text waits, and everything before it is shown at once.
 * Called by {@link createKnownValueMaskStage} for such a run.
 *
 * @param known - The run's finder, asked at each text, so its secrets can grow.
 * @param timer - Lets waiting text go when the channel stays silent; without it the text waits for more output or the end.
 * @returns A fresh stage; one for each channel.
 * @example
 * const stage = createFoundValueMaskStage(new PhpSecretFinder(['summer&<88']))
 * stage.write('pw summer&\\u00') + stage.write('3C88 ok') // => 'pw [masked] ok'
 */
export function createFoundValueMaskStage(
  known: FoundValueMask,
  timer?: RootHoldTimer,
): ValueMaskStage {
  /** What waits, as the program wrote it: it begins where a secret may have begun. */
  let held = ''
  /** What was let go although a secret may go on behind it. */
  let started = ''
  let cancelRelease: (() => void) | undefined

  const stopTimer = (): void => {
    cancelRelease?.()
    cancelRelease = undefined
  }

  /** The waiting text as it may be shown now: a secret that has only begun is masked, down to one character. */
  const shownHeld = (): string => {
    const { begunFrom } = known.find(held)
    return (
      known.mask(held.slice(0, begunFrom)) +
      (begunFrom < held.length ? REDACTION_MASK : '')
    )
  }

  const releaseNow = (): string => {
    stopTimer()
    if (held === '') return ''
    const text = shownHeld()
    started = held
    held = ''
    return text
  }

  /** Lets go what comes before the first secret that may have begun; the rest waits. */
  const settle = (text: string): string => {
    stopTimer()
    const { unfinishedFrom } = known.find(text)
    held = text.slice(unfinishedFrom)
    if (timer && held !== '')
      cancelRelease = timer.schedule(() => {
        const late = releaseNow()
        if (late) timer.release(late)
      }, timer.holdMs)
    return known.mask(text.slice(0, unfinishedFrom))
  }

  /** Masks what goes on with a secret whose beginning was let go. */
  const goOn = (text: string): string => {
    const before = started
    const whole = before + text
    started = ''
    const { ranges, unfinishedFrom, begunFrom } = known.find(whole)
    // All of it is still inside of a secret, also when a shorter one ended in it.
    if (begunFrom < before.length) {
      started = whole.slice(begunFrom)
      return REDACTION_MASK
    }
    const goesOn = ranges.findLast(
      ({ start, end }) => start < before.length && end > before.length,
    )
    if (goesOn) return REDACTION_MASK + settle(whole.slice(goesOn.end))
    // The sign before it is not over yet, and nothing of a secret was seen.
    if (unfinishedFrom < before.length) {
      started = whole.slice(unfinishedFrom)
      return known.mask(text)
    }
    return settle(text)
  }

  return {
    write: (text) => {
      if (text === '') return ''
      return started === '' ? settle(held + text) : goOn(text)
    },
    release: () => (held === '' ? '' : settle(held)),
    waiting: () => (held === '' ? '' : shownHeld()),
    releaseNow,
    drop: (): void => {
      stopTimer()
      held = ''
      started = ''
    },
    end: releaseNow,
  }
}
