import { CAPTURE_UNAVAILABLE_REASON, REDACTION_MASK } from '../constants'
import { capturePhaseSchema } from '../studySchemas'

import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { maskLearnerSecretData } from './maskLearnerSecretData'

/** The type prefix of the capture entries ({@link ConfiguredBrowserRun}'s `capture.requested`, `capture.unavailable`, `capture.withheld`, `capture.response-received`, `capture.received`, `capture.failed`), the entries {@link buildRecordingContext} joins on their top-level `phase`; only they keep that phase. */
const CAPTURE_TYPE_PREFIX = 'capture.'

/** The journal entry type whose top-level `reason` may be one of {@link CAPTURE_UNAVAILABLE_REASON}'s codes; every other entry's `reason` is free text. */
const CAPTURE_UNAVAILABLE_TYPE = 'capture.unavailable'

/** The codes of {@link CAPTURE_UNAVAILABLE_REASON}, the closed set a `capture.unavailable` entry's top-level `reason` keeps its bytes for. */
const CAPTURE_UNAVAILABLE_REASON_CODES: ReadonlySet<string> = new Set(
  Object.values(CAPTURE_UNAVAILABLE_REASON),
)

/** The property names whose top-level value a journal entry may keep: a capture phase's name, and an unavailable image's reason code. */
type KeptCodeKey = 'phase' | 'reason'

/**
 * Says whether a value is a JSON object (not `null`, not an array), the only detail whose top-level properties can be kept.
 * @param value - A journal detail, before or after masking.
 * @returns `true` for an object that is no array.
 * @example isJsonObject({ phase: 'before' }) // => true; isJsonObject(['before']) // => false
 */
function isJsonObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Gives the property to write back over a masked detail: the unmasked top-level value of `key`, when it is a member of the closed set `codes` and the masked detail holds that key.
 * @param detail - The detail as its caller journaled it.
 * @param masked - The same detail with the learner's secrets masked.
 * @param key - The top-level property.
 * @param isCode - Says whether a string is a member of the closed set.
 * @returns `{ [key]: value }` with the unmasked value; `{}` when that value is no string of the set, or the masked detail has no such key.
 * @example keptCode({ phase: 'paused-server' }, { phase: '[masked]-server' }, 'phase', isCapturePhase) // => { phase: 'paused-server' }
 */
function keptCode(
  detail: object,
  masked: object,
  key: KeptCodeKey,
  isCode: (value: string) => boolean,
): Partial<Record<KeptCodeKey, string>> {
  const value: unknown = Reflect.get(detail, key)
  return typeof value === 'string' &&
    isCode(value) &&
    Object.hasOwn(masked, key)
    ? { [key]: value }
    : {}
}

/**
 * Says whether a string is a capture phase's name, a member of the closed set {@link capturePhaseSchema}.
 * @param value - A top-level `phase`.
 * @returns `true` for `before`, `paused-browser`, `paused-server` or `after`.
 * @example isCapturePhase('paused-server') // => true; isCapturePhase('[masked]-server') // => false
 */
function isCapturePhase(value: string): boolean {
  return capturePhaseSchema.safeParse(value).success
}

/**
 * Says whether a string is one of {@link CAPTURE_UNAVAILABLE_REASON}'s codes.
 * @param value - A `capture.unavailable` entry's top-level `reason`.
 * @returns `true` for `application-not-yet-available` or `page-not-drawn`.
 * @example isUnavailableReasonCode('page-not-drawn') // => true
 */
function isUnavailableReasonCode(value: string): boolean {
  return CAPTURE_UNAVAILABLE_REASON_CODES.has(value)
}

/**
 * Masks the learner's secrets in a journal entry's detail, and keeps two of Codebook's own codes there: a capture entry's top-level `phase` when it names a capture phase, and a `capture.unavailable` entry's top-level `reason` when it is a reason code.
 *
 * Why it exists: the journal masks every string by value (ENG-4), and a secret the learner typed before a stop (`paused`, `server`) turned the capture entries' `paused-server` into `[masked]-server`, so the replay context, which joins capture entries on their phase, lost the stop's image request and reason, and the replay showed a frame from before the pause (Cycle 0171, `/gstack-ship` pass 2, outside voice 2). A code is kept only at that position, only on the entries that own it (a type that begins with `capture.`; pass 3, Codex structured P2-2) and only when it is a member of its closed set, which no learner text decides; a `phase` below the top level, the top-level `phase` of any other entry type (`viewport.sent`, `condition.text-held-on-one-of-several`), any other top-level `phase`, a free-text `reason` (`capture.failed`) and every other string are masked as before. Called by {@link Evidence} for every journal entry.
 * @param type - The entry's type.
 * @param detail - The entry's detail as its caller journaled it.
 * @param secrets - The learner's secrets of the run.
 * @returns The detail masked by {@link maskLearnerSecretData}, with each kept code written back at its own position; with no secret, the detail as {@link maskLearnerSecretData} returns it (itself).
 * @example
 * maskJournalDetail('capture.requested', { phase: 'paused-server', note: 'paused' }, new Set(['paused'])) // => { phase: 'paused-server', note: '[masked]' }
 * maskJournalDetail('capture.unavailable', { phase: 'paused-server', reason: 'page-not-drawn' }, new Set(['drawn'])) // => { phase: 'paused-server', reason: 'page-not-drawn' }
 * maskJournalDetail('capture.failed', { phase: 'paused-server', reason: 'page-not-drawn' }, new Set(['drawn'])) // => { phase: 'paused-server', reason: 'page-not-[masked]' }
 * maskJournalDetail('viewport.sent', { phase: 'paused-server' }, new Set(['paused'])) // => { phase: '[masked]-server' }
 */
/** Journal event types carrying a top-level capture frame SHA-256 `hash` field that must be redacted on secret collision. */
const TOP_LEVEL_CAPTURE_HASH_EVENTS = new Set([
  'capture.response-received',
  'viewport.sent',
  'viewport.acknowledged',
  'viewport.stream-received',
])

/** Redacts colliding capture SHA-256 digests on capture and viewport journal entries (internal correlation reads `Evidence.structuralEvents`). */
function redactedCaptureHashFields(
  type: string,
  masked: object,
  secrets: ReadonlySet<string>,
): Record<string, unknown> {
  if (TOP_LEVEL_CAPTURE_HASH_EVENTS.has(type)) {
    const hash: unknown = Reflect.get(masked, 'hash')
    return typeof hash === 'string' && hasUnmaskedLearnerSecret(hash, secrets)
      ? { hash: REDACTION_MASK }
      : {}
  }
  if (type === 'capture.received') {
    const renderer: unknown = Reflect.get(masked, 'renderer')
    if (!isJsonObject(renderer)) return {}
    const hash: unknown = Reflect.get(renderer, 'hash')
    return typeof hash === 'string' && hasUnmaskedLearnerSecret(hash, secrets)
      ? { renderer: { ...renderer, hash: REDACTION_MASK } }
      : {}
  }
  return {}
}

export function maskJournalDetail(
  type: string,
  detail: unknown,
  secrets: ReadonlySet<string>,
): unknown {
  const masked = maskLearnerSecretData(detail, secrets)
  // With no secret nothing was masked; only an object's own top-level codes can be kept.
  if (secrets.size === 0 || !isJsonObject(detail) || !isJsonObject(masked))
    return masked
  return {
    ...masked,
    // Only a capture entry, which the replay context joins on its phase, keeps the phase name.
    ...(type.startsWith(CAPTURE_TYPE_PREFIX)
      ? keptCode(detail, masked, 'phase', isCapturePhase)
      : {}),
    // Only an image that was never taken journals a reason code; every other entry's reason is free text and stays masked.
    ...(type === CAPTURE_UNAVAILABLE_TYPE
      ? keptCode(detail, masked, 'reason', isUnavailableReasonCode)
      : {}),
    // Mask colliding capture hashes on disk (`events.jsonl`) so secret substrings never escape through `IDENTIFIER_KEY`.
    ...redactedCaptureHashFields(type, masked, secrets),
  }
}
