import {
  configuredStudySchema,
  type ConfiguredStudy,
} from '../configuredStudySchemas'
import {
  CONFIGURED_CAPTURE_PHASES,
  IMAGE_LIMIT_BYTES,
  MODULE_EVALUATION_STUDY_VERSION,
  PAGE_NOT_DRAWN_STUDY_VERSION,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { assertReadableStudyFormat } from './assertReadableStudyFormat'
import {
  assertArchiveFormat28Fields,
  isCaptureHashWithheld,
} from './format28Fields'
import { isCrossRuntimeStudy } from './isCrossRuntimeStudy'
import { effectiveEvidenceFormatOf } from './studyFormatOfConfiguration'
import { validateConfiguredStudyEvidence } from './validateConfiguredStudyEvidence'

/**
 * Says whether an image entry is the deliberate gap of a pause in Codebook's own preparation request: the application was not yet available, so the pause is saved with an `absent` image and the replay shows none.
 * Called by {@link decodeConfiguredStudy} so a demonstrated format 12 study may hold such a gap; any other missing image still voids the study.
 * @param study - The study being decoded.
 * @param capture - One image entry of the study.
 * @returns `true` for an `absent` image that belongs to an observation with `attribution: "preparation"`.
 * @example isPreparationWithoutApplication(study, { phase: 'paused-server', snapshotId: 'a:1', status: 'absent', reason: '…' }) // => true
 */
function isPreparationWithoutApplication(
  study: ConfiguredStudy,
  capture: ConfiguredStudy['captures'][number],
): boolean {
  return (
    // Formats 12 and 13 both keep the preparation attribution.
    study.version >= MODULE_EVALUATION_STUDY_VERSION &&
    capture.status === 'absent' &&
    study.observations.some(
      (observation) =>
        observation.id === capture.snapshotId &&
        observation.attribution === 'preparation',
    )
  )
}

/**
 * Says whether an image entry is the deliberate gap of a server stop that paused before the browser drew anything of the requested page: there was no image to take, so the pause is saved with an `absent` image and the replay shows none.
 * Called by {@link decodeConfiguredStudy} so a demonstrated format 27 study may hold such a gap; any other missing image still voids the study.
 * @param study - The study being decoded.
 * @param capture - One image entry of the study.
 * @returns `true` for an `absent` server-pause image of a format 27 study whose observation holds `pageDrawn: false`.
 * @example isServerPauseBeforeFirstDraw(study, { phase: 'paused-server', snapshotId: 'a:1', status: 'absent', reason: '…' }) // => true
 */
function isServerPauseBeforeFirstDraw(
  study: ConfiguredStudy,
  capture: ConfiguredStudy['captures'][number],
): boolean {
  return (
    effectiveEvidenceFormatOf(study) === PAGE_NOT_DRAWN_STUDY_VERSION &&
    capture.status === 'absent' &&
    !isCaptureHashWithheld(study.version, capture) &&
    capture.phase === 'paused-server' &&
    study.observations.some(
      (observation) =>
        observation.id === capture.snapshotId &&
        observation.pageDrawn === false,
    )
  )
}

/**
 * Refuses a pause that says the browser had drawn nothing of its page (`pageDrawn: false`) unless its own image entry is the absent one.
 * Why it exists: the field says the stop owes no image because there was none to take, so a captured or failed image of the same pause, or none at all, contradicts it, and a demonstrated study would reopen claiming both (Cycle 0170, `/gstack-ship` pass 1). Called by {@link decodeConfiguredStudy} after the image entries were checked.
 * @param study - The study being decoded.
 * @throws When an observation with `pageDrawn: false` has no `absent` image of its own.
 * @example assertUndrawnPausesKeepNoImage({ ...study, captures: [{ phase: 'paused-server', snapshotId: 'a:1', status: 'captured', base64, hash }] }) // throws 'Configured pause with pageDrawn false lacks its absent image.'
 */
function assertUndrawnPausesKeepNoImage(study: ConfiguredStudy): void {
  const contradicted = study.observations.some(
    (observation) =>
      observation.pageDrawn === false &&
      !study.captures.some(
        (capture) =>
          capture.status === 'absent' &&
          !isCaptureHashWithheld(study.version, capture) &&
          capture.phase === observation.capturePhase &&
          // A study of one observation may name its image by phase alone, as the completeness check below allows.
          (capture.snapshotId === observation.id ||
            (study.observations.length === 1 && !capture.snapshotId)),
      ),
  )
  if (contradicted)
    throw new Error(
      'Configured pause with pageDrawn false lacks its absent image.',
    )
}

/** Validates configured history for storage/replay without consulting current files or granting live pause authority. @example decodeConfiguredStudy(archive, workspaceKey).profile // 'repository-browser' */
export function decodeConfiguredStudy(
  value: unknown,
  workspaceKey: string,
): ConfiguredStudy {
  // The format number is read before the schema: a study of a newer Codebook is refused as such, not with a schema error.
  assertReadableStudyFormat(value)
  const study = configuredStudySchema.parse(value)
  validateConfiguredStudyEvidence(study, workspaceKey)
  assertArchiveFormat28Fields(study)
  if (!study.descriptor && study.captures.length)
    throw new Error('Configured evidence has no bound descriptor.')
  const phases = new Set<string>()
  for (const capture of study.captures) {
    if (!isCrossRuntimeStudy(study) && capture.phase === 'paused-server')
      throw new Error('Browser archive cannot contain server captures.')
    const identity = `${capture.phase}:${capture.snapshotId ?? ''}`
    if (
      capture.snapshotId &&
      !study.observations.some(
        (observation) =>
          observation.id === capture.snapshotId &&
          observation.capturePhase === capture.phase,
      )
    )
      throw new Error('Configured image belongs to another observation.')
    if (
      isCrossRuntimeStudy(study) &&
      capture.phase.startsWith('paused-') &&
      capture.status === 'captured' &&
      !capture.snapshotId
    )
      throw new Error(
        'Cross-runtime pause image needs an exact snapshot identity.',
      )
    if (
      capture.phase.startsWith('paused-') &&
      !capture.snapshotId &&
      study.captures.some((value) => value.snapshotId)
    )
      throw new Error(
        'Configured image phase mixes legacy and snapshot identities.',
      )
    if (phases.has(identity))
      throw new Error('Configured study has duplicate image phases.')
    phases.add(identity)
    if (capture.status !== 'captured') continue
    const bytes = Buffer.from(capture.base64, 'base64')
    if (
      bytes.length > IMAGE_LIMIT_BYTES ||
      bytes.toString('base64') !== capture.base64 ||
      sha256(bytes) !== capture.hash
    )
      throw new Error('Configured captured image changed.')
  }
  assertUndrawnPausesKeepNoImage(study)
  for (const step of study.learningSummary?.content.steps ?? []) {
    const reference = step.reference
    if (!reference) continue
    if ('captureHash' in reference) {
      if (
        !study.captures.some(
          (capture) =>
            capture.phase === 'after' &&
            capture.status === 'captured' &&
            capture.hash === reference.captureHash,
        )
      )
        throw new Error('Learning summary result frame changed.')
      continue
    }
    if (
      'captureHashRedacted' in reference &&
      !study.captures.some(
        (capture) =>
          capture.phase === 'after' &&
          (capture.status === 'captured' ||
            isCaptureHashWithheld(study.version, capture)),
      )
    )
      throw new Error('Learning summary result frame changed.')
  }
  // Archive success retains all images; recording contexts reference their independently verified journal instead.
  if (study.finalOutcome === 'demonstrated') {
    const requiredPhases = [
      'before',
      'after',
      ...new Set(
        study.observations.map((observation) => observation.capturePhase),
      ),
    ]
    const requiredImages =
      CONFIGURED_CAPTURE_PHASES.length - 1 + study.observations.length
    if (
      study.captures.length !== requiredImages ||
      study.captures.some(
        (capture) =>
          capture.status !== 'captured' &&
          !isPreparationWithoutApplication(study, capture) &&
          !isServerPauseBeforeFirstDraw(study, capture) &&
          !isCaptureHashWithheld(study.version, capture),
      ) ||
      !requiredPhases.every((phase) =>
        study.captures.some((capture) => capture.phase === phase),
      ) ||
      study.observations.some(
        (observation) =>
          !study.captures.some(
            (capture) =>
              capture.phase === observation.capturePhase &&
              (capture.snapshotId === observation.id ||
                (study.observations.length === 1 && !capture.snapshotId)),
          ),
      )
    )
      throw new Error(
        'Configured completed study is missing required evidence.',
      )
  }
  return study
}
