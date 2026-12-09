import { isDeepStrictEqual } from 'node:util'

import { z } from 'zod'

import {
  CONFIGURED_RECORDING_VERSION,
  CROSS_RUNTIME_RECORDING_VERSION,
  RECORDING_REASON_LIMIT_CHARS,
} from '../constants'
import {
  retainedRecordingContextSchema,
  recordingHashSchema,
  type RecordingContext,
} from '../recordingSchemas'
import type { RetainedStudy } from '../retainedStudySchemas'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { decodeRetainedStudy } from './decodeRetainedStudy'
import { describeStudy } from './describeStudy'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { pausedIntervalBoundary } from './pausedIntervalBoundary'
import { recordingOperationOf } from './recordingOperationOf'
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
/** The detail of a `snapshot.committed` entry; a journal written before Cycle 0171 names no `pausedMs`. */
const committedSnapshotDetailSchema = z.object({
  snapshotId: z.string(),
  pausedMs: z.number().finite().nonnegative().optional(),
})

/** One capture entry of a phase and pause, with its detail read by {@link phaseDetailSchema}. */
type PhaseRecord = RecordedEvent & { detail: z.infer<typeof phaseDetailSchema> }

/**
 * Gives when a phase's image was missed and why: a failed capture's reason, or for an image that was never taken (`capture.unavailable`) the sentence its capture reads ({@link unavailableImageReasonOf}).
 * Why it exists: the replay shows that reason at the stop instead of an earlier frame ({@link projectRecording}), and before Cycle 0170 only `capture.failed` kept one, so a server stop whose page had drawn nothing showed the frame of an earlier page. Called by {@link buildRecordingContext} for each phase entry.
 * @param records - The capture entries of the phase and pause.
 * @param phase - The capture phase.
 * @param pageDrawn - The pause's saved observation's `pageDrawn`; `undefined` when it holds none or the phase has no observation.
 * @returns `failedMs` and `reason` (cut to {@link RECORDING_REASON_LIMIT_CHARS}), each `undefined` when the image was not missed.
 * @example missedImageOf([{ type: 'capture.unavailable', elapsedMs: 3995, detail: { phase: 'paused-server', reason: 'page-not-drawn' } }], 'paused-server', false).reason // => 'The browser had not drawn the requested page yet: …'
 */
function missedImageOf(
  records: readonly PhaseRecord[],
  phase: string,
  pageDrawn: false | undefined,
): { failedMs: number | undefined; reason: string | undefined } {
  const failed = records.find((event) => event.type === 'capture.failed'),
    unavailable = records.find((event) => event.type === 'capture.unavailable')
  // A failed capture keeps its own error; an image never taken keeps the sentence its capture reads.
  const reason =
    failed?.detail.reason ??
    (unavailable &&
      unavailableImageReasonOf(phase, unavailable.detail.reason, pageDrawn))
  return {
    failedMs: (failed ?? unavailable)?.elapsedMs,
    reason: reason?.slice(0, RECORDING_REASON_LIMIT_CHARS),
  }
}

/**
 * Gives when the run first received a stop's pause, for that stop's phase whose image was never taken: the `pausedMs` of the stop's `snapshot.committed` entry.
 * Why it exists: at a stop without an image the replay shows a frame recorded from the pause on and replaces an earlier one with the stop's reason ({@link projectRecording}); the observation's own time is its commit, after the stop's inspection and the image's 3 s wait, and the image request also comes after the inspection, so a frame recorded during the pause was replaced (Cycle 0171, Task 2). A phase with an image keeps no pause time, because Codebook 0.2.166 and older refuse the key (decision D2). Called by {@link buildRecordingContext} for each phase entry.
 * @param events - The run's journal.
 * @param snapshotId - The phase's observation's id; `undefined` for a phase of no stop.
 * @param hasPixels - Whether the phase's image arrived (`capture.response-received`).
 * @returns
 * - The `pausedMs` the stop's `snapshot.committed` entry names, for a stop's phase without pixels
 * - `undefined` for a phase of no stop, a phase with pixels, or a journal whose entry names no `pausedMs` (a run of Codebook 0.2.166 or older)
 * @example pausedMsOf([{ type: 'snapshot.committed', elapsedMs: 4600, detail: { snapshotId: 'server-session:1', pausedMs: 1000 } }], 'server-session:1', false) // => 1000
 */
function pausedMsOf(
  events: readonly RecordedEvent[],
  snapshotId: string | undefined,
  hasPixels: boolean,
): number | undefined {
  // Only a stop's phase without an image keeps its pause time.
  if (snapshotId === undefined || hasPixels) return undefined
  for (const event of events) {
    const committed = committedSnapshotDetailSchema.safeParse(event.detail).data
    // The stop's own commit names its pause time; another stop's commit, or an entry of another type, is skipped.
    if (
      event.type === 'snapshot.committed' &&
      committed?.snapshotId === snapshotId
    )
      return committed.pausedMs
  }
  return undefined
}

/** Joins committed study facts to their own receipt times for {@link RecordingStore}; later interpretations never backdate. @example buildRecordingContext(study, events, 3).historyRevision // 3 */
export function buildRecordingContext(
  input: RetainedStudy,
  events: readonly RecordedEvent[],
  historyRevision: number,
): RecordingContext {
  const study = decodeRetainedStudy(input, input.workspaceKey),
    { captures: _captures, ...compact } = study
  const phases: RecordingContext['phases'][number][] = []
  for (const phase of describeStudy(study).capturePhases) {
    const observations = study.observations.filter(
      (observation) => observation.capturePhase === phase,
    )
    // A repeated phase has one receipt per captured pause; never borrow the first pause's pixels.
    for (const observation of observations.length
      ? observations
      : [undefined]) {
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
      const request = records.find(
          (event) => event.type === 'capture.requested',
        ),
        pixels = records.find(
          (event) => event.type === 'capture.response-received',
        )
      const confirmed = records.find(
          (event) => event.type === 'capture.received',
        ),
        missed = missedImageOf(records, phase, observation?.pageDrawn)
      const pauseMatches =
        observation &&
        pixels &&
        isDeepStrictEqual(observation.pause, pixels.detail.pause)
      phases.push({
        phase,
        pausedMs: pausedMsOf(events, observation?.id, pixels !== undefined),
        requestedMs: request?.elapsedMs,
        pixelsMs: pixels?.elapsedMs,
        hash: pixels?.detail.hash,
        snapshotId: observation?.id,
        pauseVerifiedMs: pauseMatches
          ? Math.max(pixels.elapsedMs, observation.elapsedMs)
          : undefined,
        rendererConfirmedMs:
          pixels?.detail.hash &&
          confirmed?.detail.renderer?.hash === pixels.detail.hash
            ? confirmed.elapsedMs
            : undefined,
        failedMs: missed.failedMs,
        reason: missed.reason,
      })
    }
  }

  const interpretationAvailability = study.observations.flatMap((observation) =>
    observation.interpretations.map((interpretation) => {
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
  // Seal only intervals with an observed retirement; an open pause supplies its exact receipt point only.
  const pausedIntervals = study.observations.flatMap((observation) => {
    if (!observation.debugger) return []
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
