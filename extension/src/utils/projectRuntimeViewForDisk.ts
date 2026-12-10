import { REDACTION_MASK } from '../constants'
import type { ConfiguredRuntimeView } from '../runtime'

import { declaredStopOfSnapshot } from './declaredStopOfSnapshot'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { projectResourceObservationFields } from './projectResourceSecrets'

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
 * Projects a {@link ConfiguredRuntimeView} against active window-wide learner secrets before persisting `runtime.json` at run teardown.
 * Why it exists: `evidence.save` runs generic string masking (`maskLearnerSecretData`), which leaves exact numeric/boolean scalars in `snapshots[].values`, skips `snapshots[].source.scriptUrl` inside sealed source objects, and exempts 64-hex capture hashes via `IDENTIFIER_KEY`. Called by {@link ConfiguredBrowserRun.persist}.
 * @param view - The live runtime view to persist.
 * @param secrets - Active window-wide learner secrets at teardown time.
 * @returns A view safe to serialize to `runtime.json` without disclosing newly known learner secrets.
 * @example projectRuntimeViewForDisk(run.view(), new Set(['123456']))
 */
export function projectRuntimeViewForDisk(
  view: ConfiguredRuntimeView,
  secrets: ReadonlySet<string>,
): ConfiguredRuntimeView {
  if (secrets.size === 0) return view
  const snapshots = view.snapshots.map((snapshot) => {
    const stopInspections =
      declaredStopOfSnapshot(
        view.definition.configuration,
        view.snapshots,
        snapshot.id,
      )?.stop.inspections ?? []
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
      source: {
        ...snapshot.source,
        scriptUrl: maskLearnerSecretText(snapshot.source.scriptUrl, secrets),
      },
      values: projectedFields.values,
      ...(projectedFields.unavailableValues !== undefined
        ? { unavailableValues: projectedFields.unavailableValues }
        : {}),
    }
  })
  return {
    ...view,
    snapshots,
    captures: projectCaptureMapForDisk(view.captures, secrets),
    ...(view.snapshotCaptures !== undefined
      ? {
          snapshotCaptures: projectCaptureMapForDisk(
            view.snapshotCaptures,
            secrets,
          ),
        }
      : {}),
  }
}
