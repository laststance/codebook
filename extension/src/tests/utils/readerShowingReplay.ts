import type { StudyService } from '../../service'

/** The reader revision the stub reports, which the refusal text names as `expectedRevision`. */
export const REPLAY_READER_REVISION = 4

/**
 * Installs a presentation controller on a service whose open reader shows a saved replay, so the reader does not follow the current run.
 * Used by the per-profile start tests, which pin what an open replay means to a start; no reader, workspace or editor is involved.
 * @param service - The service whose starts meet the reader.
 * @param returnsForRun - Whether the reader can return to the current run when a run asks it to make way.
 * @returns `waysMade`: for each run that asked the reader to make way, whether that run needs the reader, in order.
 * @example
 * const reader = readerShowingReplay(harness.service)
 * await startFakeNodeServerRun(harness)
 * reader.waysMade // => [false]
 */
export function readerShowingReplay(
  service: StudyService,
  returnsForRun = true,
): {
  readonly waysMade: readonly boolean[]
} {
  let followingCurrentRun = false
  const waysMade: boolean[] = []
  const unused = (): never => {
    throw new Error(
      'This presentation call is not part of the start under test.',
    )
  }
  service.presentationController = {
    presentationState: () =>
      ({
        state: 'open',
        reader: {
          followingCurrentRun,
          contentRevision: REPLAY_READER_REVISION,
        },
      }) as unknown as ReturnType<
        NonNullable<StudyService['presentationController']>['presentationState']
      >,
    readPresentationState: unused,
    changePresentation: unused,
    returnToCurrent: unused,
    makeWayForRun: async (needsReader): Promise<void> => {
      waysMade.push(needsReader)
      if (needsReader && returnsForRun) followingCurrentRun = true
    },
    assertPresentationIdle: () => undefined,
    nodeHistoryLearningMaterialSaved: unused,
    replayControlAccepted: unused,
    markAgentRecordingOpen: unused,
    publishLearningSave: () => undefined,
    shownReplayStudyId: unused,
  }
  return { waysMade }
}

/** The refusal text for {@link REPLAY_READER_REVISION}, hard-coded so a test pins the wording the agent reads. */
export const REPLAY_READER_REFUSAL =
  "The run was not started: the reader shows saved history and does not follow the current run (reader.followingCurrentRun is false), so none of this run's captures would be displayed. Call codebook_return_current with expectedRevision 4 (reader.contentRevision), then start again with a new key."
