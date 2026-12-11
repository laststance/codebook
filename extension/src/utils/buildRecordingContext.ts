import { isDeepStrictEqual } from 'node:util'

import { z } from 'zod'

import {
  CAPTURE_HASH_WITHHELD_TEXT,
  CONFIGURED_RECORDING_VERSION,
  CROSS_RUNTIME_RECORDING_VERSION,
  RECORDING_REASON_LIMIT_CHARS,
  REDACTION_MASK,
} from '../constants'
import { RecordingContextWithheldBySecretError } from '../errors'
import {
  retainedRecordingContextSchema,
  recordingHashSchema,
  type RecordingContext,
} from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import { decodeRetainedStudy } from './decodeRetainedStudy'
import { describeStudy } from './describeStudy'
import { isCaptureHashWithheld } from './format28Fields'
import { formatMaskedBoundedText } from './formatMaskedBoundedText'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { pausedIntervalBoundary } from './pausedIntervalBoundary'
import { recordingOperationOf } from './recordingOperationOf'
import { savedImageReasonOf } from './savedImageReasonOf'
import { unavailableImageReasonOf } from './unavailableImageReasonOf'

const phaseDetailSchema = z.object({
  phase: z.string(),
  hash: recordingHashSchema.optional(),
  pause: z.unknown().optional(),
  renderer: z.object({ hash: recordingHashSchema }).optional(),
  reason: z.string().optional(),
})
const interpretationDetailSchema = z.object({
  id: z.uuid(),
  snapshotId: z.string(),
})

/** One capture entry of a phase and pause, with its detail read by {@link phaseDetailSchema}. */
type PhaseRecord = RecordedEvent & { detail: z.infer<typeof phaseDetailSchema> }

/** One phase entry of a recording context. */
type ContextPhase = RecordingContext['phases'][number]

/** Secret masking policy derived from either a secret set or a legacy text masker callback. */
interface ContextMaskPolicy {
  maskBoundedReason: (text: string) => string
  isSecretHash: (hash: string) => boolean
}

/** Builds a bounded-reason masker and hash-collision checker from either a secret set or a text masker function. */
function maskPolicyOf(
  maskTextOrSecrets: ((text: string) => string) | ReadonlySet<string>,
): ContextMaskPolicy {
  if (typeof maskTextOrSecrets === 'function') {
    return {
      maskBoundedReason: (text) =>
        savedImageReasonOf(
          text,
          (value) =>
            cutToSavedTextLimit(
              maskTextOrSecrets(value),
              RECORDING_REASON_LIMIT_CHARS,
            ) || REDACTION_MASK,
        ),
      isSecretHash: (hash) => maskTextOrSecrets(hash) !== hash,
    }
  }
  return {
    maskBoundedReason: (text) =>
      savedImageReasonOf(
        text,
        (value) =>
          formatMaskedBoundedText(
            value,
            maskTextOrSecrets,
            RECORDING_REASON_LIMIT_CHARS,
          ) || REDACTION_MASK,
      ),
    isSecretHash: (hash) =>
      maskTextOrSecrets.size > 0 &&
      hasUnmaskedLearnerSecret(hash, maskTextOrSecrets),
  }
}

/**
 * Gives when a phase's image was missed and why: a failed capture's reason, masked by the learner's secrets, or for an image that was never taken (`capture.unavailable`) the sentence its capture reads ({@link unavailableImageReasonOf}).
 * Called by {@link buildRecordingContext} for each phase entry whose failure fields were not already frozen in `previousContext`.
 * @param records - The capture entries of the phase and pause.
 * @param phase - The capture phase.
 * @param pageDrawn - The pause's saved observation's `pageDrawn`; `undefined` when it holds none or the phase has no observation.
 * @param policy - Secret masking policy for free-text failed reasons.
 * @returns `failedMs` and bounded `reason`, each `undefined` when the image was not missed.
 */
function missedImageOf(
  records: readonly PhaseRecord[],
  phase: string,
  pageDrawn: false | undefined,
  policy: ContextMaskPolicy,
): { failedMs: number | undefined; reason: string | undefined } {
  const failed = records.find((event) => event.type === 'capture.failed'),
    unavailable = records.find((event) => event.type === 'capture.unavailable')
  const failedReason = failed?.detail.reason
  // A failed capture keeps its own error (masked and safely cut); an image never taken keeps the sentence its capture reads.
  const reason =
    (failedReason === undefined
      ? undefined
      : policy.maskBoundedReason(failedReason)) ??
    (unavailable &&
      unavailableImageReasonOf(phase, unavailable.detail.reason, pageDrawn))
  return {
    failedMs: (failed ?? unavailable)?.elapsedMs,
    reason:
      reason === undefined
        ? undefined
        : cutToSavedTextLimit(reason, RECORDING_REASON_LIMIT_CHARS) ||
          undefined,
  }
}

/** Finds the matching prior phase entry from `previousContext`, preferring exact `snapshotId` match and falling back to an unowned (`snapshotId === undefined`) prior entry only for the first observation of a phase. */
function findPriorPhase(
  previousContext: RecordingContext | undefined,
  phase: ContextPhase['phase'],
  snapshotId: string | undefined,
  allowUndefinedSnapshotFallback: boolean,
): ContextPhase | undefined {
  if (!previousContext) return undefined
  const exact = previousContext.phases.find(
    (prior) => prior.phase === phase && prior.snapshotId === snapshotId,
  )
  if (exact || snapshotId === undefined || !allowUndefinedSnapshotFallback)
    return exact
  return previousContext.phases.find(
    (prior) => prior.phase === phase && prior.snapshotId === undefined,
  )
}

/** Finds the saved archive capture entry corresponding to `(phase, snapshotId)`. */
function findArchiveCapture(
  study: RetainedStudy,
  phase: ContextPhase['phase'],
  snapshotId: string | undefined,
): RetainedStudy['captures'][number] | undefined {
  return study.captures.find(
    (capture) =>
      capture.phase === phase &&
      (capture.snapshotId === snapshotId ||
        (snapshotId === undefined && capture.snapshotId === undefined)),
  )
}

/** Resolves failure time/reason while freezing any already-defined `failedMs` or `reason` from `prior`. */
function resolvedMissedImage(
  prior: ContextPhase | undefined,
  records: readonly PhaseRecord[],
  phase: string,
  pageDrawn: false | undefined,
  policy: ContextMaskPolicy,
): { failedMs: number | undefined; reason: string | undefined } {
  if (prior?.failedMs !== undefined || prior?.reason !== undefined)
    return { failedMs: prior.failedMs, reason: prior.reason }
  return missedImageOf(records, phase, pageDrawn, policy)
}

/** Finds `capture.response-received` and `capture.received` events for a phase. */
function phasePixelEvents(records: readonly PhaseRecord[]) {
  return {
    pixels: records.find((event) => event.type === 'capture.response-received'),
    confirmed: records.find((event) => event.type === 'capture.received'),
  }
}

/** Returns the renderer confirmation timestamp matching `expectedHash`, if confirmed. */
function matchingRendererConfirmedMs(
  confirmed: PhaseRecord | undefined,
  expectedHash: string | undefined,
): number | undefined {
  if (!expectedHash || confirmed?.detail.renderer?.hash !== expectedHash)
    return undefined
  return confirmed.elapsedMs
}

/** Computes `pauseVerifiedMs` when an observation pause aligns with a pixel capture receipt. */
function verifiedPauseElapsedMs(
  observation: RetainedStudy['observations'][number] | undefined,
  pixelsMs: number | undefined,
  pixelsPause: unknown,
  allowMissingPixelsEvent: boolean,
): number | undefined {
  if (observation === undefined || pixelsMs === undefined) return undefined
  const pauseAligned =
    (allowMissingPixelsEvent && pixelsPause === undefined) ||
    isDeepStrictEqual(observation.pause, pixelsPause)
  return pauseAligned ? Math.max(pixelsMs, observation.elapsedMs) : undefined
}

/** Builds a phase entry that preserves an already-frozen `hash` from `prior` while allowing a matching `capture.received` to fill `rendererConfirmedMs`. */
function frozenHashPhaseEntry(options: {
  phase: ContextPhase['phase']
  observation: RetainedStudy['observations'][number] | undefined
  records: readonly PhaseRecord[]
  policy: ContextMaskPolicy
  prior: ContextPhase
  requestedMs: number | undefined
}): ContextPhase {
  const { phase, observation, records, policy, prior, requestedMs } = options
  const { pixels, confirmed } = phasePixelEvents(records)
  const missed = resolvedMissedImage(
    prior,
    records,
    phase,
    observation?.pageDrawn,
    policy,
  )
  return {
    phase,
    requestedMs,
    pixelsMs: prior.pixelsMs,
    hash: prior.hash,
    snapshotId: observation?.id,
    pauseVerifiedMs:
      prior.pauseVerifiedMs ??
      verifiedPauseElapsedMs(
        observation,
        prior.pixelsMs,
        pixels?.detail.pause,
        pixels === undefined,
      ),
    rendererConfirmedMs:
      prior.rendererConfirmedMs ??
      matchingRendererConfirmedMs(confirmed, prior.hash),
    failedMs: missed.failedMs,
    reason: missed.reason,
  }
}

/** Builds a phase entry whose newly entering pixel hash was suppressed due to a secret collision. */
function suppressedHashPhaseEntry(options: {
  phase: ContextPhase['phase']
  requestedMs: number | undefined
  snapshotId: string | undefined
  archiveHashWithheld: boolean
  missed: { failedMs?: number; reason?: string }
}): ContextPhase {
  const { phase, requestedMs, snapshotId, archiveHashWithheld, missed } =
    options
  if (archiveHashWithheld) {
    return {
      phase,
      requestedMs,
      snapshotId,
      hashRedacted: true as const,
      failedMs: undefined,
      reason: CAPTURE_HASH_WITHHELD_TEXT,
    }
  }
  return {
    phase,
    requestedMs,
    snapshotId,
    failedMs: missed.failedMs,
    reason: missed.reason,
  }
}

/** Says whether `study`'s learning summary holds a terminal reference step requiring a verified or redacted `after` phase. */
function hasTerminalSummaryStep(study: RetainedStudy): boolean {
  return Boolean(
    study.learningSummary?.content.steps.some(
      (step) =>
        step.reference !== undefined &&
        'kind' in step.reference &&
        step.reference.kind === 'terminal',
    ),
  )
}

/** Handles a suppressed phase hash, throwing {@link RecordingContextWithheldBySecretError} when an unredacted archived `after` capture cannot satisfy a terminal summary step. */
function buildSuppressedFreshPhase(options: {
  study: RetainedStudy
  phase: ContextPhase['phase']
  requestedMs: number | undefined
  snapshotId: string | undefined
  archiveHashWithheld: boolean
  missed: { failedMs?: number; reason?: string }
}): ContextPhase {
  if (
    options.phase === 'after' &&
    !options.archiveHashWithheld &&
    hasTerminalSummaryStep(options.study)
  )
    throw new RecordingContextWithheldBySecretError(
      'Newly entering after-capture hash collides with an active learner secret while the saved archive holds the unredacted capture.',
    )
  return suppressedHashPhaseEntry({
    phase: options.phase,
    requestedMs: options.requestedMs,
    snapshotId: options.snapshotId,
    archiveHashWithheld: options.archiveHashWithheld,
    missed: options.missed,
  })
}

/** Builds a fresh (non-frozen-hash) phase entry, withholding any newly entering pixel hash that collides with active secrets. */
function freshPhaseEntry(options: {
  study: RetainedStudy
  phase: ContextPhase['phase']
  observation: RetainedStudy['observations'][number] | undefined
  records: readonly PhaseRecord[]
  policy: ContextMaskPolicy
  prior: ContextPhase | undefined
  requestedMs: number | undefined
  archiveHashWithheld: boolean
}): ContextPhase {
  const {
    study,
    phase,
    observation,
    records,
    policy,
    prior,
    requestedMs,
    archiveHashWithheld,
  } = options
  const { pixels, confirmed } = phasePixelEvents(records)
  const candidateHash = pixels?.detail.hash
  const missed = resolvedMissedImage(
    prior,
    records,
    phase,
    observation?.pageDrawn,
    policy,
  )
  const suppressHash =
    archiveHashWithheld ||
    (candidateHash !== undefined && policy.isSecretHash(candidateHash))
  if (suppressHash)
    return buildSuppressedFreshPhase({
      study,
      phase,
      requestedMs,
      snapshotId: observation?.id,
      archiveHashWithheld,
      missed,
    })
  return {
    phase,
    requestedMs,
    pixelsMs: pixels?.elapsedMs,
    hash: candidateHash,
    snapshotId: observation?.id,
    pauseVerifiedMs: verifiedPauseElapsedMs(
      observation,
      pixels?.elapsedMs,
      pixels?.detail.pause,
      false,
    ),
    rendererConfirmedMs: matchingRendererConfirmedMs(confirmed, candidateHash),
    failedMs: missed.failedMs,
    reason: missed.reason,
  }
}

/** Says whether the matching archive capture for `(phase, snapshotId)` has `hashRedacted: true`. */
function hasWithheldArchiveCaptureHash(
  study: RetainedStudy,
  phase: ContextPhase['phase'],
  snapshotId: string | undefined,
): boolean {
  const capture = findArchiveCapture(study, phase, snapshotId)
  return Boolean(capture && isCaptureHashWithheld(study.version, capture))
}

/** Resolves `requestedMs` for a phase, preserving any already-frozen timestamp from `prior`. */
function resolvedRequestedMs(
  prior: ContextPhase | undefined,
  records: readonly PhaseRecord[],
): number | undefined {
  if (prior?.requestedMs !== undefined) return prior.requestedMs
  return records.find((event) => event.type === 'capture.requested')?.elapsedMs
}

/** Builds one recording phase entry while freezing already-defined fields from `prior` and withholding newly entering secret pixel hashes. */
function buildPhaseEntry(options: {
  study: RetainedStudy
  phase: ContextPhase['phase']
  observation: RetainedStudy['observations'][number] | undefined
  records: readonly PhaseRecord[]
  policy: ContextMaskPolicy
  prior: ContextPhase | undefined
}): ContextPhase {
  const { study, phase, observation, records, policy, prior } = options
  const requestedMs = resolvedRequestedMs(prior, records)
  if (prior?.hashRedacted === true)
    return suppressedHashPhaseEntry({
      phase,
      requestedMs,
      snapshotId: observation?.id,
      archiveHashWithheld: true,
      missed: { failedMs: prior.failedMs, reason: prior.reason },
    })
  if (prior?.hash !== undefined)
    return frozenHashPhaseEntry({
      phase,
      observation,
      records,
      policy,
      prior,
      requestedMs,
    })
  return freshPhaseEntry({
    study,
    phase,
    observation,
    records,
    policy,
    prior,
    requestedMs,
    archiveHashWithheld: hasWithheldArchiveCaptureHash(
      study,
      phase,
      observation?.id,
    ),
  })
}

/**
 * Joins committed study facts to their own receipt times for {@link RecordingStore}; later interpretations never backdate, and already-defined fields from `previousContext` stay frozen verbatim while newly entering fields are masked and checked against active secrets.
 * Called by {@link StudyService.saveRecordingContext} and {@link StudyWorkspace} atomic checkpoint publication.
 * @param input - The saved study of the checkpoint.
 * @param events - The immutable `eventsSnapshot` captured synchronously with the checkpoint.
 * @param historyRevision - The checkpoint's history revision.
 * @param maskTextOrSecrets - Active learner secret set (or legacy text-masker callback).
 * @param previousContext - Authoritative prior recording context read from disk under the storage lock, if any.
 * @returns The validated recording context ready to stage beside `input`.
 * @example buildRecordingContext(study, events, 3, secrets, previousContext).historyRevision // 3
 */
export function buildRecordingContext(
  input: RetainedStudy,
  events: readonly RecordedEvent[],
  historyRevision: number,
  maskTextOrSecrets: ((text: string) => string) | ReadonlySet<string>,
  previousContext?: RecordingContext,
): RecordingContext {
  const study = decodeRetainedStudy(input, input.workspaceKey),
    { captures: _captures, ...compact } = study
  const policy = maskPolicyOf(maskTextOrSecrets)
  const phases: ContextPhase[] = []
  for (const phase of describeStudy(study).capturePhases) {
    const observations = study.observations.filter(
      (observation) => observation.capturePhase === phase,
    )
    // A repeated phase has one receipt per captured pause; never borrow the first pause's pixels.
    const targets = observations.length ? observations : [undefined]
    for (let index = 0; index < targets.length; index += 1) {
      const observation = targets[index]
      const records = events.flatMap((event) => {
        const parsed = phaseDetailSchema.safeParse(event.detail)
        return parsed.success &&
          parsed.data.phase === phase &&
          (!observation ||
            isDeepStrictEqual(observation.pause, parsed.data.pause) ||
            (observations.length === 1 && parsed.data.pause === undefined))
          ? [{ ...event, detail: parsed.data }]
          : []
      })
      phases.push(
        buildPhaseEntry({
          study,
          phase,
          observation,
          records,
          policy,
          prior: findPriorPhase(
            previousContext,
            phase,
            observation?.id,
            index === 0,
          ),
        }),
      )
    }
  }

  const priorAvailability = new Map(
    (previousContext?.interpretationAvailability ?? []).map((entry) => [
      `${entry.snapshotId}:${entry.id}`,
      entry,
    ]),
  )
  const interpretationAvailability = study.observations.flatMap((observation) =>
    observation.interpretations.map((interpretation) => {
      const frozen = priorAvailability.get(
        `${observation.id}:${interpretation.id}`,
      )
      if (frozen) return frozen
      const saved = events.find((event) => {
        const parsed = interpretationDetailSchema.safeParse(event.detail)
        return (
          event.type === 'agent.explanation-saved' &&
          parsed.success &&
          parsed.data.id === interpretation.id &&
          parsed.data.snapshotId === observation.id
        )
      })
      return {
        id: interpretation.id,
        snapshotId: observation.id,
        elapsedMs: saved?.elapsedMs ?? null,
      }
    }),
  )
  const priorIntervals = new Map(
    (previousContext?.pausedIntervals ?? []).map((interval) => [
      interval.snapshotId,
      interval,
    ]),
  )
  // Seal only intervals with an observed retirement; an open pause supplies its exact receipt point only.
  const pausedIntervals = study.observations.flatMap((observation) => {
    if (!observation.debugger) return []
    const frozen = priorIntervals.get(observation.id)
    if (frozen) return [frozen]
    const boundary = pausedIntervalBoundary(observation, events)
    return boundary
      ? [
          {
            snapshotId: observation.id,
            startMs: observation.elapsedMs,
            endMs: boundary.elapsedMs,
          },
        ]
      : []
  })
  return retainedRecordingContextSchema.parse({
    version: isCrossRuntimeStudy(study)
      ? CROSS_RUNTIME_RECORDING_VERSION
      : CONFIGURED_RECORDING_VERSION,
    workspaceKey: study.workspaceKey,
    studyId: study.id,
    historyRevision,
    studyHash: sha256(JSON.stringify(study)),
    materialSignature: study.materialSignature,
    study: compact,
    interpretationAvailability,
    phases,
    pausedIntervals,
    ...(study.operations
      ? { operations: study.operations.map(recordingOperationOf) }
      : {}),
  })
}
