import {
  CAPTURE_HASH_WITHHELD_TEXT,
  RECORDING_FRAME_PAGE_SIZE,
} from '../constants'
import { StudyError } from '../errors'
import { LearningLibrary } from '../learningLibrary'
import type { RecordingContext } from '../recordingSchemas'
import type { ResourceContent } from '../resources'
import type { StudyService } from '../service'

import { declaredStopOfSnapshot } from './declaredStopOfSnapshot'
import { describeBoundPlace, type BoundPlace } from './describeBoundPlace'
import { explanationPlace, type ExplanationPlace } from './explanationPlace'
import { hasUnmaskedLearnerSecret } from './hasNewlyKnownSecretInObservation'
import { maskLearnerSecretData } from './maskLearnerSecretData'
import { maskLearnerSecretText } from './maskLearnerSecretText'
import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { maskSavedFacts } from './maskSavedFacts'
import {
  assertSafeUnpagedResourceUri,
  maskAllStringsInValue,
  projectLearningSummaryTerminalRefs,
  projectResourceObservationFields,
  projectSavedCitedFactsForResource,
} from './projectResourceSecrets'
import { readMaskedJsonPage } from './readMaskedJsonPage'

/** A saved study as a recording context retains it. */
type SavedStudy = RecordingContext['study']

/** One observation of a saved study. */
type SavedObservation = SavedStudy['observations'][number]

/**
 * Masks what each observation of a recording context holds beside its recorded source text, so a study saved before the shape rules serves no cookie, credential or secret URL query value: the debugger snapshot ({@link maskSavedDebugSnapshot}), the captured values and the facts each explanation cites ({@link maskSavedFacts}). The context's hash was verified when it was read, and its source text stays as recorded.
 * Called by {@link readRecordingResource} before it serves a whole context or the learning resource built from it.
 * @param context - The verified recording context.
 * @returns The context with each observation masked.
 * @example maskSavedContext(context).study.observations[0]?.values // => { 'value:cookieHeader': '[masked]' }
 */
function maskSavedContext(context: RecordingContext): RecordingContext {
  return {
    ...context,
    study: {
      ...context.study,
      observations: context.study.observations.map((observation) => ({
        ...observation,
        values: maskSavedFacts(observation.values),
        interpretations: observation.interpretations.map((interpretation) => ({
          ...interpretation,
          facts: maskSavedFacts(interpretation.facts),
        })),
        ...(observation.debugger && {
          debugger: maskSavedDebugSnapshot(observation.debugger),
        }),
      })),
    },
  }
}

/**
 * Puts a saved observation's declared, requested and bound places together; called by {@link savedObservationResource}.
 * Saved observations follow the declared stop order, so an observation's index names the stop it answers.
 * @param study - The saved study, with all of its observations in commit order.
 * @param observation - The observation.
 * @returns The places of {@link describeBoundPlace}, with the requested line when the saved receipt keeps one, or `undefined` when no stop is declared for the observation.
 * @example
 * savedBoundPlace(context.study, context.study.observations[0])?.isMoved // => true for a stop declared on line 22 that paused on line 23
 */
function savedBoundPlace(
  study: SavedStudy,
  observation: SavedObservation,
): BoundPlace | undefined {
  // Saved observations follow the declared stop order, so an observation's index names the stop it answers.
  const declared = declaredStopOfSnapshot(
      study.configuration,
      study.observations,
      observation.id,
    ),
    requestedLine = observation.source.binding?.requestedLine
  return (
    declared &&
    describeBoundPlace({
      declared,
      bound: observation.source,
      // The saved receipt keeps the requested line only, and only when it differs from the declared line.
      ...(requestedLine !== undefined && {
        armed: { line: requestedLine },
      }),
    })
  )
}

/**
 * Reads the declared position out of a stop's places; called by {@link savedObservationResource} for `requestedSource` and `declaredSource`.
 * @param boundPlace - The places of the observation's stop, if a stop is declared for it.
 * @returns The declared line and column, or `undefined` without a declared stop.
 * @example
 * declaredPlaceOf(boundPlace) // => { line: 22, column: 3 }
 */
function declaredPlaceOf(
  boundPlace: BoundPlace | undefined,
): { line: number; column: number } | undefined {
  return (
    boundPlace && {
      line: boundPlace.declaredLine,
      column: boundPlace.declaredColumn,
    }
  )
}

/**
 * Puts Codebook's own place of a moved stop beside each of its explanations, whatever their text says; called by {@link savedObservationResource}.
 * @param interpretations - The observation's saved explanations.
 * @param movedPlace - The place of a stop the debugger bound on another line than declared, or `undefined` for a stop that paused where it was declared.
 * @returns The explanations, each with `boundPlace` for a moved stop; the same list otherwise.
 * @example
 * interpretationsBesidePlace(observation.interpretations, undefined) === observation.interpretations // => true
 */
function interpretationsBesidePlace(
  interpretations: SavedObservation['interpretations'],
  movedPlace: ExplanationPlace | undefined,
): Array<
  SavedObservation['interpretations'][number] & {
    boundPlace?: ExplanationPlace
  }
> {
  return movedPlace
    ? interpretations.map((interpretation) => ({
        ...interpretation,
        boundPlace: movedPlace,
      }))
    : interpretations
}

/**
 * Builds what the learning resource of a saved recording says about one observation; called by {@link readRecordingResource} for every observation of the saved study.
 * @param study - The saved study, with all of its observations in commit order.
 * @param observation - The observation.
 * @returns The observation's id, time, bound source, declared source (also under its earlier name `requestedSource`), values and explanations; `place` and `armed` only for a stop whose places differ.
 * @example
 * savedObservationResource(context.study, context.study.observations[0]).source // => { hash: 'a1b2…', line: 23, column: 5 }
 */
function savedObservationResource(
  study: SavedStudy,
  observation: SavedObservation,
) {
  const boundPlace = savedBoundPlace(study, observation),
    declaredPlace = declaredPlaceOf(boundPlace),
    // Codebook's own place of a moved stop stands beside each of its explanations, whatever their text says.
    movedPlace = explanationPlace(boundPlace)
  return {
    id: observation.id,
    elapsedMs: observation.elapsedMs,
    // Only for a stop the debugger bound on another line than declared: the sentence that names the paused line.
    place: boundPlace?.place,
    // The position the debugger bound and paused at, as the live inspection resource reports it; cite this one.
    source: {
      hash: observation.source.hash,
      line: observation.source.line,
      column: observation.source.column,
    },
    // requestedSource keeps its meaning (the declared position); declaredSource says it under its own name.
    requestedSource: declaredPlace,
    declaredSource: declaredPlace,
    armed: boundPlace?.armed,
    values: observation.values,
    unavailableValues:
      'unavailableValues' in observation
        ? observation.unavailableValues
        : undefined,
    interpretations: interpretationsBesidePlace(
      observation.interpretations,
      movedPlace,
    ),
  }
}

/** Projects one recording context phase for `/context`, redacting any persisted `hash` that collides with an active secret and masking identifier-aware `snapshotId` and string fields (`phase`, `reason`). */
function projectContextPhaseForResource<
  Phase extends RecordingContext['phases'][number],
>(phase: Phase, secrets: ReadonlySet<string>): Phase {
  if (
    phase.hash !== undefined &&
    hasUnmaskedLearnerSecret(phase.hash, secrets)
  ) {
    return maskLearnerSecretData(
      {
        phase: phase.phase,
        ...(phase.requestedMs !== undefined
          ? { requestedMs: phase.requestedMs }
          : {}),
        ...(phase.snapshotId !== undefined
          ? { snapshotId: phase.snapshotId }
          : {}),
        hashRedacted: true as const,
        reason: CAPTURE_HASH_WITHHELD_TEXT,
      },
      secrets,
    ) as Phase
  }
  return maskLearnerSecretData(phase, secrets)
}

/** Projects one saved observation of `/context` in a single pass so `masked: true` never double-masks emitted `[masked]` tokens or leaks `*Id`/`*Key` hex values. */
function projectContextObservationForResource(
  study: SavedStudy,
  observation: SavedObservation,
  secrets: ReadonlySet<string>,
): SavedObservation {
  const stopInspections =
    declaredStopOfSnapshot(
      study.configuration,
      study.observations,
      observation.id,
    )?.stop.inspections ?? []
  const unavailableValues =
    'unavailableValues' in observation
      ? observation.unavailableValues
      : undefined
  const projectedFields = projectResourceObservationFields({
    values: observation.values,
    unavailableValues,
    stopInspections,
    secrets,
    rekey: false,
    maskStrings: true,
  })
  const maskedObs = maskLearnerSecretData(
    { ...observation, values: {}, interpretations: [] },
    secrets,
  )
  return {
    ...maskedObs,
    source: {
      ...observation.source,
      scriptUrl: maskLearnerSecretText(observation.source.scriptUrl, secrets),
    },
    values: projectedFields.values,
    ...(projectedFields.unavailableValues !== undefined && {
      unavailableValues: projectedFields.unavailableValues,
    }),
    interpretations: observation.interpretations.map((interpretation) => {
      const { facts, ...interpRest } = interpretation
      return {
        ...maskLearnerSecretData(interpRest, secrets),
        facts: projectSavedCitedFactsForResource(
          facts,
          stopInspections,
          secrets,
          { rekey: false, maskStrings: true },
        ),
      }
    }),
  }
}

/** Projects a verified recording context for `/context` in one single pass (redacting colliding `phases[].hash` and summary terminal `captureHash`, masking exact secret scalars, `{ type }` markers, `source.scriptUrl`, and prose) ready for `masked: true`. */
function projectContextForResource<Context extends RecordingContext>(
  context: Context,
  secrets: ReadonlySet<string>,
): Context {
  if (secrets.size === 0) return context
  const learningSummary =
    'learningSummary' in context.study && context.study.learningSummary
      ? {
          ...context.study.learningSummary,
          content: projectLearningSummaryTerminalRefs(
            context.study.learningSummary.content,
            secrets,
          ),
        }
      : undefined
  const { phases, study, ...restContext } = context
  const maskedContextRest = maskLearnerSecretData(restContext, secrets)
  const maskedStudyRest = maskLearnerSecretData(
    {
      ...study,
      ...(learningSummary ? { learningSummary } : {}),
      observations: [],
    },
    secrets,
  )
  return {
    ...maskedContextRest,
    phases: phases.map((phase) =>
      projectContextPhaseForResource(phase, secrets),
    ),
    study: {
      ...maskedStudyRest,
      observations: study.observations.map((observation) =>
        projectContextObservationForResource(study, observation, secrets),
      ),
    },
  } as Context
}

/** Projects one saved observation of `/learning` in a single pass before pagination: re-keying secret keys to `inspection:<index>`, masking exact secret scalars and `{ type }` markers, and masking all strings once without double-masking `[masked]`. */
function finalizedLearningObservation(
  study: SavedStudy,
  observation: SavedObservation,
  secrets: ReadonlySet<string>,
) {
  const resource = savedObservationResource(study, observation)
  if (secrets.size === 0) return resource
  const stopInspections =
    declaredStopOfSnapshot(
      study.configuration,
      study.observations,
      observation.id,
    )?.stop.inspections ?? []
  const { values, unavailableValues, interpretations, ...rest } = resource
  const maskedRest = maskAllStringsInValue(rest, secrets)
  const projectedFields = projectResourceObservationFields({
    values,
    unavailableValues,
    stopInspections,
    secrets,
    rekey: true,
    maskStrings: true,
  })
  const projectedInterpretations = interpretations.map((interpretation) => {
    const { facts, ...interpRest } = interpretation
    return {
      ...maskAllStringsInValue(interpRest, secrets),
      facts: projectSavedCitedFactsForResource(
        facts,
        stopInspections,
        secrets,
        {
          rekey: true,
          maskStrings: true,
        },
      ),
    }
  })
  return {
    ...maskedRest,
    values: projectedFields.values,
    unavailableValues: projectedFields.unavailableValues,
    interpretations: projectedInterpretations,
  }
}

/** Builds the single-pass finalized `/learning` payload ready for {@link readMaskedJsonPage}. */
function finalizedLearningPayload(
  studyId: string,
  contextHash: string,
  context: RecordingContext,
  secrets: ReadonlySet<string>,
) {
  const projectedSummary =
    'learningSummary' in context.study && context.study.learningSummary
      ? {
          ...context.study.learningSummary,
          content: projectLearningSummaryTerminalRefs(
            context.study.learningSummary.content,
            secrets,
          ),
        }
      : undefined
  const outer = {
    studyId,
    contextHash,
    historyRevision: context.historyRevision,
    studyHash: context.studyHash,
    materialSignature: context.materialSignature,
    historical: true,
    learningSummary: projectedSummary,
    interpretationAvailability: context.interpretationAvailability,
    pausedIntervals: context.pausedIntervals,
  }
  const maskedOuter =
    secrets.size > 0 ? maskAllStringsInValue(outer, secrets) : outer
  return {
    ...maskedOuter,
    observations: context.study.observations.map((observation) =>
      finalizedLearningObservation(context.study, observation, secrets),
    ),
  }
}

/** Resolves only current-instance canonical library/recording resources, using bounded pages and pinned context hashes. @example await readRecordingResource(service, recordingUri) */
export async function readRecordingResource(
  service: StudyService,
  uri: string,
): Promise<ResourceContent> {
  const url = new URL(uri),
    store = service.recordings
  if (url.hostname !== service.instanceId)
    throw new StudyError(
      'STALE_INSTANCE',
      'Recording discovery belongs to a different server instance.',
    )
  if (
    url.toString() !== uri ||
    url.protocol !== 'codebook:' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    url.port
  )
    throw new StudyError(
      'INVALID_REFERENCE',
      'Use a returned canonical recording URI.',
    )
  if (!store)
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      'Recording storage is unavailable in this workspace.',
    )
  const json = (value: unknown): ResourceContent => ({
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(value),
  })
  const recordingUri = (studyId: string) =>
    `codebook://${service.instanceId}/studies/${studyId}/recording`
  if (url.pathname === '/library') {
    const [studies, recordings] = await Promise.all([
      new LearningLibrary(store.learningDirectory, store.workspaceKey).list(),
      store.list(),
    ])
    const entries = new Map(
      studies.map((study) => [
        study.id,
        {
          studyId: study.id,
          study,
          recording: recordings.find((value) => value.studyId === study.id),
          recordingUri: recordingUri(study.id),
        },
      ]),
    )
    return json({
      instanceId: service.instanceId,
      workspaceKey: store.workspaceKey,
      verification:
        'Catalog metadata only; read a recording to verify its journal and frame hashes.',
      entries: [
        ...entries.values(),
        ...recordings
          .filter((recording) => !entries.has(recording.studyId))
          .map((recording) => ({
            studyId: recording.studyId,
            recording,
            recordingUri: recordingUri(recording.studyId),
          })),
      ],
      playbackUri: `codebook://${service.instanceId}/playback`,
    })
  }
  if (url.pathname === '/playback')
    return json({
      instanceId: service.instanceId,
      ...service.playbackController?.state(),
      available: Boolean(service.playbackController),
      uri,
      libraryUri: `codebook://${service.instanceId}/library`,
    })
  const match =
    /^\/studies\/([a-f0-9-]{36}_[a-f0-9-]{36})\/recording(?:\/(frames\/(?:0|[1-9]\d*)|frame\/[a-f0-9]{64}|context\/[a-f0-9]{64}(?:\/learning(?:\/pages\/[a-f0-9]{64}\/(?:0|[1-9]\d*))?)?))?$/.exec(
      url.pathname,
    )
  if (!match?.[1])
    throw new StudyError(
      'INVALID_REFERENCE',
      'Unknown recording resource; copy a returned canonical URI.',
    )
  const studyId = match[1],
    suffix = match[2],
    base = recordingUri(studyId)
  try {
    if (suffix?.startsWith('context/')) {
      const [, contextHash, selection, ...page] = suffix.split('/')
      const saved = await store.readContext(studyId, contextHash)
      // Sample learner secrets after disk I/O completes so secrets registered mid-read are never missed.
      const secretSnapshot = service.snapshotLearnerSecrets()
      const context = maskSavedContext(saved.context)
      if (!selection) {
        assertSafeUnpagedResourceUri(uri, secretSnapshot.secrets)
        return {
          ...json(projectContextForResource(context, secretSnapshot.secrets)),
          masked: true,
          maskedEpoch: secretSnapshot.epoch,
        }
      }
      return readMaskedJsonPage(
        service,
        `${base}/context/${contextHash}/learning`,
        finalizedLearningPayload(
          studyId,
          contextHash!,
          context,
          secretSnapshot.secrets,
        ),
        page.length ? page.join('/') : undefined,
        { secretSnapshot, alreadyMaskedPayload: true },
      )
    }
    const index = await (suffix
      ? store.readResourceIndex(studyId)
      : store.read(studyId))
    if (!suffix) {
      let contextHash: string | undefined, contextReason: string | undefined
      try {
        contextHash = (await store.readContext(studyId)).hash
      } catch (error) {
        contextReason = String(error)
      }
      return json({
        header: index.header,
        status: index.status,
        reason: index.reason,
        endMs: index.endMs,
        lastVerifiedMs: index.lastVerifiedMs,
        frameCount: index.entries.filter((entry) => entry.type === 'frame')
          .length,
        lastSequence: index.entries.at(-1)?.sequence ?? 0,
        framesUri: `${base}/frames/0`,
        contextUri: contextHash ? `${base}/context/${contextHash}` : undefined,
        learningUri: contextHash
          ? `${base}/context/${contextHash}/learning`
          : undefined,
        contextReason,
        playbackUri: `codebook://${service.instanceId}/playback`,
        historical: true,
      })
    }
    if (suffix.startsWith('frames/')) {
      const cursor = Number(suffix.slice('frames/'.length))
      if (!Number.isSafeInteger(cursor))
        throw new StudyError(
          'INVALID_REFERENCE',
          'Frame cursor is outside its integer range.',
        )
      const entries = index.entries
          .filter((entry) => entry.sequence > cursor)
          .slice(0, RECORDING_FRAME_PAGE_SIZE),
        last = entries.at(-1)?.sequence ?? cursor
      return json({
        entries: entries.map((entry) =>
          entry.type === 'frame'
            ? { ...entry, uri: `${base}/frame/${entry.hash}` }
            : entry,
        ),
        afterSequence: cursor,
        lastSequence: last,
        verification:
          'Current sealed journal identity with a pinned verified index; individual PNG bytes are reverified when fetched. Recording metadata and playback Open perform fresh full verification.',
        nextUri: index.entries.some((entry) => entry.sequence > last)
          ? `${base}/frames/${last}`
          : undefined,
        status: index.status,
        endMs: index.endMs,
      })
    }
    const hash = suffix.slice('frame/'.length)
    if (
      !index.entries.some(
        (entry) => entry.type === 'frame' && entry.hash === hash,
      )
    )
      throw new StudyError(
        'INVALID_REFERENCE',
        'This frame does not belong to the recording journal.',
      )
    return {
      uri,
      mimeType: 'image/png',
      blob: (await store.readFrame(studyId, hash)).toString('base64'),
    }
  } catch (error) {
    if (error instanceof StudyError) throw error
    throw new StudyError(
      'EVIDENCE_UNAVAILABLE',
      String(error),
      `Read ${base} or codebook://${service.instanceId}/library for current recording/context references. No execution was started.`,
    )
  }
}
