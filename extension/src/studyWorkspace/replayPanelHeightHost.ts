import {
  PRESENTATION_READY_TIMEOUT_MS,
  REPLAY_PANEL_HEIGHT_KEY,
} from '../constants'
import type { StudyWorkspace } from '../studyWorkspace'
import { isOneRowOfColumns } from '../utils/isOneRowOfColumns'
import { settledWithin } from '../utils/settledWithin'

import { panelHeightRecordSchema } from './panelHeightRecord'
import type { ReplayBottomPanel } from './replayBottomPanel'
import type { ReplayPanelHeightHost } from './replayPanelHeight'

/**
 * Gives {@link ReplayPanelHeight} live access to the workspace: the strip's view, the replay that is shown, the editor's commands and the record that outlives a reload.
 *
 * Called once by the workspace's field initialiser; reaches private members with bracket access, which the type checker allows.
 * A disposed reader has no panel any more: {@link StudyWorkspace.dispose} waits a second for the height, and what is still under way then sends the editor nothing and leaves the record as it stands, because both belong to the reader that took its place.
 *
 * @param workspace - The workspace the part belongs to.
 * @param panel - Whose the bottom panel is.
 * @returns A host whose members read the workspace at call time.
 * @example
 * private readonly replayPanelHeight = new ReplayPanelHeight(createReplayPanelHeightHost(this, this.replayPanel))
 */
export function createReplayPanelHeightHost(
  workspace: StudyWorkspace,
  panel: ReplayBottomPanel,
): ReplayPanelHeightHost {
  // Read at call time: the workspace's fields are made before its context is there.
  const store = () => workspace['context'].workspaceState
  return {
    isStripShown: () => Boolean(workspace['moments']?.visible),
    isReplaysPanel: () => panel.isClaimed(),
    isUntouched: () => panel.isUntouched(),
    isReplayShown: () =>
      !workspace['disposed'] &&
      !workspace['closing'] &&
      workspace['summaryComposition'] &&
      workspace['showsReplay'](),
    isReplayOver: () =>
      !workspace['disposed'] &&
      !workspace['closing'] &&
      workspace['returningCurrent'] === undefined &&
      // A closed reader keeps the replay it showed last selected.
      !(workspace['opened'] && workspace['showsReplay']()) &&
      !workspace['replayOpening'].isEntryUnderWay(),
    yieldPanel: (): void => panel.forget(),
    hasOneRow: async () =>
      isOneRowOfColumns(await workspace['readEditorLayout']()),
    readPaneHeight: () => workspace['readApplicationHeight'](),
    // An editor that never answers holds up neither a run nor a close. A command alone is sent by its name: the editor tells the learner of a failure inside a batch, and a refusal here.
    run: async ([first, ...others]): Promise<void> => {
      if (workspace['disposed'])
        throw new Error('The reader of this bottom panel has ended.')
      await settledWithin(
        typeof first === 'string' && !others.length
          ? workspace['executeEditorCommand'](first)
          : workspace['executeEditorCommand']('runCommands', {
              commands: [first, ...others],
            }),
        PRESENTATION_READY_TIMEOUT_MS,
      )
    },
    noteOwnResize: (): Promise<void> => panel.noteOwnResize(),
    readRecord: () => {
      const saved = panelHeightRecordSchema.safeParse(
        store().get<unknown>(REPLAY_PANEL_HEIGHT_KEY),
      )
      return saved.success ? saved.data : undefined
    },
    // A storage that fails costs only the way back after a reload.
    keepRecord: (record): void => {
      if (workspace['disposed']) return
      void store()
        .update(REPLAY_PANEL_HEIGHT_KEY, record)
        .then(undefined, () => undefined)
    },
  }
}
