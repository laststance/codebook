import { REDACTION_MASK } from '../constants'
import type { ConfiguredRuntimeView } from '../runtime'

import { declaredStopOfSnapshot } from './declaredStopOfSnapshot'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { maskJournalDetail } from './maskJournalDetail'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { projectResourceObservationFields } from './projectResourceSecrets'
import { withScriptUrlMasked } from './withScriptUrlMasked'

/** A single captured stop snapshot on {@link ConfiguredRuntimeView}. */
type RuntimeSnapshot = ConfiguredRuntimeView['snapshots'][number]

/** One participant view (`browser` or `server`) on {@link ConfiguredRuntimeView}. */
type ParticipantView = ConfiguredRuntimeView['participants']['browser']

/** Redacts a capture entry's `renderer.hash` when it collides with an active learner secret. */
function projectCaptureForDisk<
  Capture extends ConfiguredRuntimeView['captures'][string],
>(capture: Capture, secrets: ReadonlySet<string>): Capture {
  if (!capture?.renderer?.hash) return capture
  if (!hasUnmaskedLearnerSecret(capture.renderer.hash, secrets)) return capture
  return {
    ...capture,
    renderer: { ...capture.renderer, hash: REDACTION_MASK },
  }
}

/** Projects a capture record map (`captures` or `snapshotCaptures`), redacting colliding `renderer.hash` values. */
function projectCaptureMapForDisk(
  captures: ConfiguredRuntimeView['captures'],
  secrets: ReadonlySet<string>,
): ConfiguredRuntimeView['captures'] {
  return Object.fromEntries(
    Object.entries(captures).map(([key, capture]) => [
      key,
      projectCaptureForDisk(capture, secrets),
    ]),
  )
}

/**
 * Projects a single live {@link RuntimeSnapshot} against active window-wide learner secrets before persisting `snapshot*.json` or `runtime.json` to disk.
 * Why it exists: `evidence.save` runs generic string masking (`maskLearnerSecretData`), which leaves exact numeric/boolean scalars in `values`, never re-keys colliding dynamic inspection keys, and skips `source.scriptUrl` inside sealed source objects. Called by {@link ConfiguredBrowserRun.inspect} and {@link projectRuntimeViewForDisk}.
 * @param snapshot - The captured stop snapshot to persist.
 * @param configuration - The run's declared configuration for resolving stop inspection slots.
 * @param allSnapshots - Ordered run snapshots used to locate the declared stop for `snapshot.id`.
 * @param secrets - Active window-wide learner secrets at write time.
 * @returns A snapshot safe to serialize to disk without disclosing known learner secrets.
 * @example projectSnapshotForDisk(snapshot, definition.configuration, snapshots, new Set(['123456']))
 */
export function projectSnapshotForDisk(
  snapshot: RuntimeSnapshot,
  configuration: ConfiguredRuntimeView['definition']['configuration'],
  allSnapshots: readonly RuntimeSnapshot[],
  secrets: ReadonlySet<string>,
): RuntimeSnapshot {
  if (secrets.size === 0) return snapshot
  const stopInspections =
    declaredStopOfSnapshot(configuration, allSnapshots, snapshot.id)?.stop
      .inspections ?? []
  const projectedFields = projectResourceObservationFields({
    values: snapshot.values,
    unavailableValues: snapshot.unavailableValues,
    stopInspections,
    secrets,
    rekey: true,
    maskStrings: true,
  })
  return {
    ...snapshot,
    source: withScriptUrlMasked(snapshot.source, (scriptUrl) =>
      maskLearnerSecretText(scriptUrl, secrets),
    ),
    values: projectedFields.values,
    ...(projectedFields.unavailableValues !== undefined
      ? { unavailableValues: projectedFields.unavailableValues }
      : {}),
  }
}

/** Projects one participant view's live `snapshot` (reusing the already-projected copy when present in `projectedById`). */
function projectParticipantForDisk(
  participant: ParticipantView,
  projectedById: ReadonlyMap<string, RuntimeSnapshot>,
  view: ConfiguredRuntimeView,
  secrets: ReadonlySet<string>,
): ParticipantView {
  if (!participant.snapshot) return participant
  const projected =
    projectedById.get(participant.snapshot.id) ??
    projectSnapshotForDisk(
      participant.snapshot,
      view.definition.configuration,
      [...view.snapshots, participant.snapshot],
      secrets,
    )
  return { ...participant, snapshot: projected }
}

/** Re-projects earlier journal events embedded on `view.events` against current `secrets` so capture/viewport digests recorded before a later secret do not leak into `runtime.json`. */
function projectEventsForDisk(
  events: ConfiguredRuntimeView['events'],
  secrets: ReadonlySet<string>,
): ConfiguredRuntimeView['events'] {
  return events.map((event) =>
    event.detail === undefined
      ? event
      : {
          ...event,
          detail: maskJournalDetail(event.type, event.detail, secrets),
        },
  )
}

/**
 * Projects a {@link ConfiguredRuntimeView} against active window-wide learner secrets before persisting `runtime.json`.
 * Why it exists: `evidence.save` runs generic string masking (`maskLearnerSecretData`), which leaves exact numeric/boolean scalars and colliding keys in `snapshots` / `participants.*.snapshot`, skips `source.scriptUrl` inside sealed source objects, and exempts 64-hex capture hashes in `captures`, `snapshotCaptures`, and `events` via `IDENTIFIER_KEY`. Called by {@link ConfiguredBrowserRun.persist}.
 * @param view - The live runtime view to persist.
 * @param secrets - Active window-wide learner secrets at write time.
 * @returns A view safe to serialize to `runtime.json` without disclosing newly known learner secrets.
 * @example projectRuntimeViewForDisk(run.view(), new Set(['123456']))
 */
export function projectRuntimeViewForDisk(
  view: ConfiguredRuntimeView,
  secrets: ReadonlySet<string>,
): ConfiguredRuntimeView {
  if (secrets.size === 0) return view
  const snapshots = view.snapshots.map((snapshot) =>
    projectSnapshotForDisk(
      snapshot,
      view.definition.configuration,
      view.snapshots,
      secrets,
    ),
  )
  const projectedById = new Map(
    snapshots.map((snapshot) => [snapshot.id, snapshot]),
  )
  return {
    ...view,
    snapshots,
    participants: {
      browser: projectParticipantForDisk(
        view.participants.browser,
        projectedById,
        view,
        secrets,
      ),
      ...(view.participants.server !== undefined
        ? {
            server: projectParticipantForDisk(
              view.participants.server,
              projectedById,
              view,
              secrets,
            ),
          }
        : {}),
    },
    captures: projectCaptureMapForDisk(view.captures, secrets),
    ...(view.snapshotCaptures !== undefined
      ? {
          snapshotCaptures: projectCaptureMapForDisk(
            view.snapshotCaptures,
            secrets,
          ),
        }
      : {}),
    events: projectEventsForDisk(view.events, secrets),
  }
}
