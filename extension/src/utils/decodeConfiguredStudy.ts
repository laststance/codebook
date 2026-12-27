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
import type { WorkspaceKey } from '../domainTypes'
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
 * Says whether an image entry is the one of a pause: it names the pause, or the study holds that one observation and the entry names none, as older formats wrote it.
 * Called by {@link assertUndrawnPausesKeepNoImage} and {@link assertCompletedImages}.
 * @param study - The study being decoded.
 * @param capture - One image entry of the study.
 * @param observation - The pause.
 * @returns `true` for an entry of the pause's own phase and identity.
 * @example isImageOfPause(study, { phase: 'paused-browser', status: 'captured', base64, hash }, study.observations[0]) // => true in a study of one observation
 */
function isImageOfPause(
  study: ConfiguredStudy,
  capture: ConfiguredStudy['captures'][number],
  observation: ConfiguredStudy['observations'][number],
): boolean {
  return (
    capture.phase === observation.capturePhase &&
    (capture.snapshotId === observation.id ||
      (study.observations.length === 1 && !capture.snapshotId))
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
          isImageOfPause(study, capture, observation),
      ),
  )
  if (contradicted)
    throw new Error(
      'Configured pause with pageDrawn false lacks its absent image.',
    )
}

/**
 * Refuses an image entry that does not name the pause it belongs to as the study's format does; called by {@link assertImages} for each entry.
 * @param study - The study being decoded.
 * @param capture - One image entry of the study.
 * @throws For a server pause in a browser study, a pause of another phase or none, and a pause image without the identity its format needs.
 * @example assertImageOwner(study, { phase: 'paused-browser', snapshotId: 'gone:9', status: 'absent', reason: '…' }) // throws 'Configured image belongs to another observation.'
 */
function assertImageOwner(
  study: ConfiguredStudy,
  capture: ConfiguredStudy['captures'][number],
): void {
  const isCrossRuntime = isCrossRuntimeStudy(study)
  if (!isCrossRuntime && capture.phase === 'paused-server')
    throw new Error('Browser archive cannot contain server captures.')
  if (capture.snapshotId) {
    if (
      !study.observations.some(
        (observation) =>
          observation.id === capture.snapshotId &&
          observation.capturePhase === capture.phase,
      )
    )
      throw new Error('Configured image belongs to another observation.')
    return
  }
  // Only the image of a pause needs an identity; the pictures before and after the operation are one each.
  if (!capture.phase.startsWith('paused-')) return
  if (isCrossRuntime && capture.status === 'captured')
    throw new Error(
      'Cross-runtime pause image needs an exact snapshot identity.',
    )
  if (study.captures.some((value) => value.snapshotId))
    throw new Error(
      'Configured image phase mixes legacy and snapshot identities.',
    )
}

/**
 * Refuses image entries that belong to no pause of the study, stand twice, or whose picture is not the saved one; called by {@link decodeConfiguredStudy}.
 * @param study - The study being decoded.
 * @throws When {@link assertImageOwner} refuses an entry, a phase and identity stand twice, or a captured picture is too large, no canonical base64 or of another hash.
 * @example assertImages({ ...study, captures: [image, image] }) // throws 'Configured study has duplicate image phases.'
 */
function assertImages(study: ConfiguredStudy): void {
  const phases = new Set<string>()
  for (const capture of study.captures) {
    assertImageOwner(study, capture)
    const identity = `${capture.phase}:${capture.snapshotId ?? ''}`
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
}

/**
 * Refuses a learning summary that cites a result picture the study does not hold; called by {@link decodeConfiguredStudy}.
 * @param study - The study being decoded.
 * @throws When a cited picture is no captured image after the operation; for a picture whose hash is withheld, when no such image was captured or withheld.
 * @example assertCitedResultImages({ ...study, captures: [] }) // throws 'Learning summary result frame changed.' for a summary that cites its result
 */
function assertCitedResultImages(study: ConfiguredStudy): void {
  const resultImages = study.captures.filter(({ phase }) => phase === 'after')
  for (const { reference } of study.learningSummary?.content.steps ?? []) {
    // A step without a reference, or one that cites a stop, cites no result picture.
    if (!reference || 'snapshotUri' in reference) continue
    const isKept =
      'captureHash' in reference
        ? resultImages.some(
            (capture) =>
              capture.status === 'captured' &&
              capture.hash === reference.captureHash,
          )
        : resultImages.some(
            (capture) =>
              capture.status === 'captured' ||
              isCaptureHashWithheld(study.version, capture),
          )
    if (!isKept) throw new Error('Learning summary result frame changed.')
  }
}

/**
 * Says whether an image entry may stand without its picture in a completed study: the two kinds of pauses that had none to take, and a picture whose hash is withheld.
 * Called by {@link assertCompletedImages}.
 * @param study - The study being decoded.
 * @param capture - One image entry of the study.
 * @returns `false` for any other missing or failed image.
 * @example mayLackPicture(study, { phase: 'after', status: 'failed', reason: '…' }) // => false
 */
function mayLackPicture(
  study: ConfiguredStudy,
  capture: ConfiguredStudy['captures'][number],
): boolean {
  return (
    isPreparationWithoutApplication(study, capture) ||
    isServerPauseBeforeFirstDraw(study, capture) ||
    isCaptureHashWithheld(study.version, capture)
  )
}

/**
 * Refuses a completed study that lacks an image it owes: one before the operation, one after it and one of each pause; called by {@link decodeConfiguredStudy} for a demonstrated study.
 * @param study - The study being decoded.
 * @throws When an entry is missing or in excess, or has no picture without one of the reasons of {@link mayLackPicture}.
 * @example assertCompletedImages({ ...study, captures: [] }) // throws 'Configured completed study is missing required evidence.'
 */
function assertCompletedImages(study: ConfiguredStudy): void {
  const requiredPhases = [
    'before',
    'after',
    ...study.observations.map((observation) => observation.capturePhase),
  ]
  const requiredImages =
    CONFIGURED_CAPTURE_PHASES.length - 1 + study.observations.length
  if (
    study.captures.length !== requiredImages ||
    study.captures.some(
      (capture) =>
        capture.status !== 'captured' && !mayLackPicture(study, capture),
    ) ||
    !requiredPhases.every((phase) =>
      study.captures.some((capture) => capture.phase === phase),
    ) ||
    study.observations.some(
      (observation) =>
        !study.captures.some((capture) =>
          isImageOfPause(study, capture, observation),
        ),
    )
  )
    throw new Error('Configured completed study is missing required evidence.')
}

/** Validates configured history for storage/replay without consulting current files or granting live pause authority. @example decodeConfiguredStudy(archive, workspaceKey).profile // 'repository-browser' */
export function decodeConfiguredStudy(
  value: unknown,
  workspaceKey: WorkspaceKey,
): ConfiguredStudy {
  // The format number is read before the schema: a study of a newer Codebook is refused as such, not with a schema error.
  assertReadableStudyFormat(value)
  const study = configuredStudySchema.parse(value)
  validateConfiguredStudyEvidence(study, workspaceKey)
  assertArchiveFormat28Fields(study)
  if (!study.descriptor && study.captures.length)
    throw new Error('Configured evidence has no bound descriptor.')
  assertImages(study)
  assertUndrawnPausesKeepNoImage(study)
  assertCitedResultImages(study)
  // Archive success retains all images; recording contexts reference their independently verified journal instead.
  if (study.finalOutcome === 'demonstrated') assertCompletedImages(study)
  return study
}
