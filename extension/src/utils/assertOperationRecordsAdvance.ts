import { isDeepStrictEqual } from 'node:util'

import type { ConfiguredOperationRecord } from '../configuredStudySchemas'

const STATE_RANK = {
  'not-run': 0,
  sending: 1,
  paused: 2,
  done: 3,
  failed: 3,
} as const
const EFFECT_RANK = { pending: 0, dispatched: 1, 'after-verified': 2 } as const

/** Says whether what an operation's `after` did not show was taken back, or added to an operation that had ended without it. @example isUnmetAfterChanged({ ...paused, afterNotMet: '…' }, done) // => true */
function isUnmetAfterChanged(
  before: ConfiguredOperationRecord,
  after: ConfiguredOperationRecord,
): boolean {
  if (before.afterNotMet !== undefined) return after.afterNotMet === undefined
  return before.state === 'done' && after.afterNotMet !== undefined
}

/**
 * Says whether a record's state went back or a finished one changed, for {@link assertOperationRecordsAdvance}.
 * @param before - The record of the accepted checkpoint.
 * @param after - The record of the new checkpoint.
 * @returns `true` for a finished operation with another state and for a lower state, except for an operation that waits again ({@link isWaitingAgain}).
 * @example isStateTakenBack({ ...record, state: 'paused' }, { ...record, state: 'sending' }) // => true
 */
function isStateTakenBack(
  before: ConfiguredOperationRecord,
  after: ConfiguredOperationRecord,
): boolean {
  // A finished operation stays as it ended.
  if (before.state === 'done' || before.state === 'failed')
    return after.state !== before.state
  return (
    STATE_RANK[after.state] < STATE_RANK[before.state] &&
    !isWaitingAgain(before, after)
  )
}

/** Says whether an operation that was about to be sent is waiting again: the run refused it before anything reached the page and takes a corrected one (API 1.68). @example isWaitingAgain({ ...record, state: 'sending' }, { ...record, state: 'not-run' }) // => true */
function isWaitingAgain(
  before: ConfiguredOperationRecord,
  after: ConfiguredOperationRecord,
): boolean {
  return (
    before.state === 'sending' &&
    before.atMs === undefined &&
    after.state === 'not-run'
  )
}

/** Says whether what was saved about the sending of an operation's input changed: its time, the page that stood in the browser then, or a redirect of its visit; a later save only adds redirects. @example isSendingRewritten({ ...record, page: '/orders' }, { ...record, page: '/orders/new' }) // => true */
function isSendingRewritten(
  before: ConfiguredOperationRecord,
  after: ConfiguredOperationRecord,
): boolean {
  return (
    (before.atMs !== undefined && after.atMs !== before.atMs) ||
    (before.page !== undefined && after.page !== before.page) ||
    !(before.redirects ?? []).every((redirect, index) =>
      isDeepStrictEqual(redirect, after.redirects?.[index]),
    )
  )
}

/**
 * Checks that a later checkpoint of a saved study only moves its operation records forward (`not-run`, `sending`, `paused`, then `done` or `failed`), never rewrites a sent time or the page an input was sent to, and never takes back an acknowledgement, a check or a typed character.
 * Called by {@link assertStudyCheckpoint} for every checkpoint of a study that keeps operations.
 * @param prior - The records of the accepted checkpoint, if it had any.
 * @param next - The records of the new checkpoint.
 * @throws When a record went back, changed its final state, its time or its page, or the list lost or gained a record.
 * @example assertOperationRecordsAdvance(prior.operations, study.operations)
 */
export function assertOperationRecordsAdvance(
  prior: readonly ConfiguredOperationRecord[] | undefined,
  next: readonly ConfiguredOperationRecord[] | undefined,
): void {
  if (!prior) return
  if (!next || next.length !== prior.length)
    throw new Error('Configured operation records changed after acceptance.')
  for (const [position, before] of prior.entries()) {
    const after = next[position]!
    if (
      after.index !== before.index ||
      after.kind !== before.kind ||
      after.title !== before.title ||
      isStateTakenBack(before, after) ||
      EFFECT_RANK[after.effect] < EFFECT_RANK[before.effect] ||
      isUnmetAfterChanged(before, after) ||
      isSendingRewritten(before, after) ||
      (after.typedCharacters ?? 0) < (before.typedCharacters ?? 0) ||
      (before.ack === 'yes' && after.ack !== 'yes') ||
      (before.valueCheck !== 'pending' &&
        after.valueCheck !== before.valueCheck)
    )
      throw new Error(
        `Operation ${before.index} moved backwards or changed after it was accepted.`,
      )
  }
}
