import type { LearningItemId } from '../domainTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type {
  CitationSourceStates,
  StudyProjection,
  StudyProjectionInput,
} from '../studyModel'

import { citationLearningState } from './citationLearningState'
import { describeStudy, type StudyDescriptor } from './describeStudy'
import { isNoStudySelection } from './isNoStudySelection'
import { movedStopDeclaredLine } from './movedStopDeclaredLine'

/** What the source pane shows without a captured source, by whether no study is open ({@link isNoStudySelection}). */
const SOURCE_PLACEHOLDERS: Readonly<Record<string, string>> = {
  true: '// No study is open. The source of a run opens beside this file.\n',
  false:
    '// Configured source is unavailable. Open the article or retry preparation.\n',
}

type Study = NonNullable<StudyProjectionInput['study']>
type Observation = Study['observations'][number]
type LearningItem = StudyProjection['selectedItem']
/** The citations of the article a study is bound to; none before it was bound. */
type Citations = NonNullable<Study['descriptor']>['anchors'] | undefined

/**
 * Gives the source the pane shows: the selected stop's own, else the declared one with the line the first stop is expected on, else a sentence; called by {@link projectConfiguredStudy}.
 * @param study - The selected study, if any.
 * @param observation - The selected stop, if any.
 * @param expectedLine - The line the live run's first stop is expected to pause on; `undefined` for any other study.
 * @param placeholder - The sentence for a study without a copied source ({@link SOURCE_PLACEHOLDERS}).
 * @returns The text, its hash and the line to mark.
 * @example shownSourceOf(study, undefined, 42, placeholder).line // => 42 before the first pause of a live run
 */
function shownSourceOf(
  study: Study | undefined,
  observation: Observation | undefined,
  expectedLine: number | undefined,
  placeholder: string,
): StudyProjection['source'] {
  if (observation) return observation.source
  const declared = study?.configuration.source
  const captured = study?.descriptor?.sources.find(
    (source) => source.path === declared?.path,
  )
  // Before the first pause of the live run the highlight stands where the stop is expected: a binding the adapter acknowledged, else the line the breakpoint was requested at. Any other study shows its declared line.
  return captured && declared
    ? { ...captured, line: expectedLine ?? declared.line }
    : { text: placeholder, hash: sha256(placeholder), line: 1 }
}

/**
 * Compares the article's citations with the workspace of today; called by {@link projectConfiguredStudy}.
 * @param anchors - The article's citations.
 * @param states - What the workspace holds of each cited source, once it was read.
 * @returns Whether every cited source can be read now, whether one changed since, and the citations with the hashes of today.
 * @example citedSourcesNow(undefined, undefined) // => { isAvailable: false, isChanged: false, currentAnchors: [] }
 */
function citedSourcesNow(
  anchors: Citations,
  states: CitationSourceStates | undefined,
) {
  const isAvailable = Boolean(
    anchors &&
    states &&
    anchors.every((anchor) =>
      states.some(
        (state) =>
          state.path === anchor.path &&
          state.hash === anchor.hash &&
          state.status !== 'unavailable' &&
          state.currentHash,
      ),
    ),
  )
  const isChanged = Boolean(
    anchors &&
    states?.some(
      (state) =>
        anchors.some(
          (anchor) => anchor.path === state.path && anchor.hash === state.hash,
        ) && state.status === 'changed',
    ),
  )
  const currentAnchors =
    anchors?.map((anchor) => ({
      ...anchor,
      hash:
        states?.find(
          (state) => state.path === anchor.path && state.hash === anchor.hash,
        )?.currentHash ?? anchor.hash,
    })) ?? []
  return { isAvailable, isChanged, currentAnchors }
}

/**
 * Gives the learner's progress on the article as its sources are now; called by {@link projectConfiguredStudy}. The historical checkbox keeps its own immutable context.
 * @param item - The learning item.
 * @param progress - The learner's saved decisions, once they were read.
 * @param sources - The cited sources today ({@link citedSourcesNow}).
 * @param wasUnderstood - Whether the learner had understood the sources the study holds.
 * @returns The item with its state, to review once a source it was understood with changed.
 * @example itemProgressOf(item, progress, { ...sources, isChanged: true }, true).reviewNeeded // => true
 */
function itemProgressOf(
  item: LearningItem,
  progress: StudyProjectionInput['progress'],
  sources: ReturnType<typeof citedSourcesNow>,
  wasUnderstood: boolean,
): StudyProjection['progressByItem'][number] {
  const understanding = citationLearningState(
    progress,
    item.id,
    sources.currentAnchors,
  )
  return {
    ...item,
    ...understanding,
    known: Boolean(progress) && sources.isAvailable,
    understood: sources.isAvailable && understanding.understood,
    reviewNeeded:
      understanding.reviewNeeded || (sources.isChanged && wasUnderstood),
  }
}

/** Gives a learning item with the participant and phase of the stop the reader shows it at; called by {@link projectConfiguredStudy}. @example itemAtStop(item, undefined) // => item, as the article declares it */
function itemAtStop(
  item: LearningItem,
  observation: Observation | undefined,
): LearningItem {
  if (!observation) return item
  const { participant, capturePhase } = observation
  return { ...item, participant, capturePhase }
}

/** Says whether a study is the one the live run writes; asked by {@link projectConfiguredStudy}. @example isStudyOfRun(study, undefined) // => false */
function isStudyOfRun(
  study: Study | undefined,
  live: StudyProjectionInput['live'],
): boolean {
  if (!study || !live) return false
  return study.instanceId === live.instanceId && study.runId === live.runId
}

/**
 * Finds the pause of the live run that can be continued now; called by {@link livePauseFieldsOf}. A browser pause comes before a server pause.
 * @param live - The live run, if any.
 * @returns The participant and its pause; neither when nothing can be continued.
 * @example resumablePauseOf(undefined) // => { participant: undefined, pause: undefined }
 */
function resumablePauseOf(live: StudyProjectionInput['live']) {
  const browser = live?.participants.browser,
    server = live?.participants.server
  if (browser?.resumable)
    return { participant: 'browser' as const, pause: browser }
  if (server?.resumable)
    return { participant: 'server' as const, pause: server }
  return { participant: undefined, pause: undefined }
}

/**
 * Names the learning item the live run is paused at; called by {@link livePauseFieldsOf}.
 * @param itemId - The item of the pause, if any.
 * @param liveItems - The items of the live run's article, once it is known.
 * @param selectedItem - The item the reader shows.
 * @returns The title the live article gives it, else the shown item's when it is that one.
 * @example pausedItemTitleOf(selectedItem.id, undefined, selectedItem) // => selectedItem.title
 */
function pausedItemTitleOf(
  itemId: LearningItemId | undefined,
  liveItems: StudyDescriptor['items'] | undefined,
  selectedItem: LearningItem,
): string | undefined {
  const liveTitle = liveItems?.find((item) => item.id === itemId)?.title
  if (liveTitle !== undefined) return liveTitle
  return itemId === selectedItem.id ? selectedItem.title : undefined
}

/**
 * Gives what the reader says of the live run's pause, and the arguments that continue it only while it shows that very stop; called by {@link projectConfiguredStudy}.
 * @param input - The projection's input, for the live run and its article.
 * @param selectedItem - The item the reader shows.
 * @param shownStop - The stop the reader shows, when it is one of the live run.
 * @returns The pause's participant, item and address, each `undefined` when nothing can be continued, and whether the shown stop is that pause.
 * @example livePauseFieldsOf(input, selectedItem, undefined).continueArguments // => undefined beside a stop of an earlier run
 */
function livePauseFieldsOf(
  { live, liveDescriptor }: StudyProjectionInput,
  selectedItem: LearningItem,
  shownStop: Observation | undefined,
) {
  const { participant, pause } = resumablePauseOf(live)
  const matching =
    shownStop !== undefined &&
    shownStop.snapshotUri === pause?.snapshotUri &&
    shownStop.itemId === pause.itemId
  return {
    currentParticipant: participant,
    currentItemId: pause?.itemId,
    currentItemTitle: pausedItemTitleOf(
      pause?.itemId,
      liveDescriptor?.items,
      selectedItem,
    ),
    currentSnapshotUri: pause?.snapshotUri,
    matching,
    continueArguments: matching ? pause?.continueArguments : undefined,
  }
}

/**
 * Finds the saved picture of a stop; called by {@link projectConfiguredStudy}.
 * @param study - The study that holds the stop.
 * @param observation - The stop.
 * @returns Its image entry; an entry without a stop's identity counts for the one stop of an older study.
 * @example imageOfStop(study, study.observations[0])?.status // => 'captured'
 */
function imageOfStop(
  study: Study,
  observation: Observation,
): StudyProjection['image'] {
  return study.captures.find(
    (capture) =>
      capture.phase === observation.capturePhase &&
      (capture.snapshotId === observation.id ||
        (study.observations.length === 1 && !capture.snapshotId)),
  )
}

/**
 * Names the pictures a study lacks, in the words of the reader; called by {@link projectConfiguredStudy}.
 * @param study - The study.
 * @param phases - The phases its profile takes a picture of.
 * @param itemTitle - The title of the learning item.
 * @returns One title for each phase without a captured picture.
 * @example missingImageTitlesOf({ ...study, captures: [] }, ['before', 'after'], 'Theme') // => ['Before action', 'Theme result']
 */
function missingImageTitlesOf(
  study: Study,
  phases: StudyDescriptor['capturePhases'],
  itemTitle: string,
): string[] {
  const titles: Readonly<Record<string, string>> = {
    before: 'Before action',
    after: `${itemTitle} result`,
  }
  return phases
    .filter(
      (phase) =>
        !study.captures.some(
          (capture) => capture.phase === phase && capture.status === 'captured',
        ),
    )
    .map((phase) => titles[phase] ?? itemTitle)
}

/** Projects one sealed browser item and its complete citation ledger for {@link projectStudy}, never granting control to another run. @example projectConfiguredStudy(input).progressByItem.length // 1 */
export function projectConfiguredStudy(
  input: StudyProjectionInput,
): StudyProjection {
  const { selection, progress } = input
  if (selection.profile !== 'repository-browser')
    throw new Error('Configured selection is required.')
  const study = input.study?.id === selection.studyId ? input.study : undefined
  const descriptor = describeStudy(study ?? selection),
    declaredItem = descriptor.items[0]!
  if (selection.itemId !== declaredItem.id)
    throw new Error('Selected item belongs to another configured article.')
  const observation = study?.observations.findLast(
    // An exact historical visit cannot silently substitute another capture of the same learning item.
    (value) =>
      value.itemId === selection.itemId &&
      (input.observationId === undefined || value.id === input.observationId),
  )
  const selectedItem = itemAtStop(declaredItem, observation)
  const isLiveRun = isStudyOfRun(study, input.live)
  const noStudySelected = isNoStudySelection(selection)
  const anchors = study?.descriptor?.anchors
  const citedSources = citedSourcesNow(anchors, input.citationSources)
  const selectedUnderstanding = {
    ...citationLearningState(progress, selection.itemId, anchors ?? []),
    known: Boolean(progress && anchors),
  }
  const itemProgress = itemProgressOf(
    selectedItem,
    progress,
    citedSources,
    selectedUnderstanding.understood,
  )
  return {
    selection,
    selectedItem,
    observation,
    source: shownSourceOf(
      study,
      observation,
      isLiveRun ? input.plannedStopLine : undefined,
      SOURCE_PLACEHOLDERS[String(noStudySelected)]!,
    ),
    noStudySelected,
    sourceDeclaredLine: movedStopDeclaredLine(study, observation),
    currentSourceAvailable: citedSources.isAvailable,
    sourceChanged: citedSources.isChanged,
    selectedUnderstanding,
    progressByItem: [itemProgress],
    understoodCount: itemProgress.understood ? 1 : 0,
    reviewCount: itemProgress.reviewNeeded ? 1 : 0,
    ...livePauseFieldsOf(
      input,
      selectedItem,
      isLiveRun ? observation : undefined,
    ),
    image: study && observation && imageOfStop(study, observation),
    scenarioProgress: study && {
      lastObservedTitle: observation ? selectedItem.title : undefined,
      unverifiedLinkCount: 0,
      missingImageTitles: missingImageTitlesOf(
        study,
        descriptor.capturePhases,
        selectedItem.title,
      ),
    },
  }
}
