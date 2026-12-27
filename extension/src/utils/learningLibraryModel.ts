import {
  LEARNING_LIBRARY_OPEN_COMMAND,
  REFRESH_LEARNING_LIBRARY_COMMAND,
} from '../constants'
import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import type {
  SavedReplay,
  SavedReplayList,
} from '../studyWorkspace/savedReplays'

import { formatSavedTime } from './formatSavedTime'
import type { TreeRow } from './treeItemOfRow'

/**
 * One row of the Learning Library view. Its id is the replay's key, or `loading` or `failure`; a replay that opens has no hover text here, because it is read when the pointer rests on the row.
 */
type LearningLibraryRow = TreeRow & {
  /** The replay's own version ({@link SavedReplay.version}): a new one makes the editor ask for the hover text again. */
  version?: string
  actions: readonly ('open' | 'repair' | 'delete')[]
}

/** What the view shows; `state` is the context key its welcome texts are chosen by. */
export type LearningLibraryModel = {
  state: 'loading' | 'no-folder' | 'empty' | 'failed' | 'listed'
  rows: readonly LearningLibraryRow[]
}

/** What the view shows until its first list was read. */
export const LEARNING_LIBRARY_LOADING_MODEL: LearningLibraryModel = {
  state: 'loading',
  rows: [
    {
      id: 'loading',
      label: 'Reading saved replays…',
      icon: 'loading~spin',
      actions: [],
    },
  ],
}

/** The icon of each kind of replay; a browser replay has the globe. */
const REPLAY_ICONS: Record<NodeHistoryProfile, string> = {
  'node-test': 'beaker',
  'node-server': 'server',
  'chrome-extension': 'extensions',
  'node-script': 'terminal',
  'rust-test': 'beaker',
  'rust-bin': 'terminal',
  'swift-test': 'beaker',
  'bash-script': 'terminal',
  'php-test': 'beaker',
}

/** What stands before the kind of a replay that does not open. */
const STATE_WORDS: Record<SavedReplay['state'], string | undefined> = {
  openable: undefined,
  recording: 'recording',
  unopenable: 'cannot be opened',
}

/**
 * Gives the icon of a saved replay; the Quick Pick of saved replays shows the same.
 * @param replay - The replay.
 * @returns A codicon's id.
 * @example savedReplayIcon({ state: 'openable', profile: 'rust-test' }) // => 'beaker'
 */
export function savedReplayIcon(
  replay: Pick<SavedReplay, 'state' | 'profile'>,
): string {
  if (replay.state === 'unopenable') return 'warning'
  if (replay.state === 'recording') return 'record'
  return replay.profile ? REPLAY_ICONS[replay.profile] : 'globe'
}

/**
 * Words what stands after a saved replay's label: whether it opens, its kind and when it was saved; the Quick Pick of saved replays shows the same.
 * @param replay - The replay.
 * @returns The words; the kind is left out where it is the label already.
 * @example savedReplayDescription(replay) // => 'Rust test replay · Dec 23, 2026, 2:20 PM'
 */
export function savedReplayDescription(
  replay: Pick<SavedReplay, 'state' | 'kind' | 'label' | 'savedAt'>,
): string {
  return [
    STATE_WORDS[replay.state],
    replay.kind === replay.label ? undefined : replay.kind,
    formatSavedTime(replay.savedAt),
  ]
    .filter((words) => words !== undefined)
    .join(' · ')
}

/**
 * Makes the row of one saved replay.
 * @param replay - The replay.
 * @returns The row. One that does not open offers no Open, and a click on it tells the reason.
 */
function replayRow(replay: SavedReplay): LearningLibraryRow {
  return {
    id: replay.key,
    version: replay.version,
    label: replay.label,
    description: savedReplayDescription(replay),
    ...(replay.reason
      ? { tooltip: `${replay.label}\n\n${replay.reason}` }
      : {}),
    icon: savedReplayIcon(replay),
    command: {
      command: LEARNING_LIBRARY_OPEN_COMMAND,
      arguments: [replay.key],
    },
    actions: [
      ...(replay.state === 'openable' ? (['open'] as const) : []),
      ...(replay.isRepairable ? (['repair'] as const) : []),
      ...(replay.isRemovable ? (['delete'] as const) : []),
    ],
  }
}

/**
 * Makes what the Learning Library view shows of a list; called by {@link createLearningLibraryView} after every read.
 * @param list - The saved replays and why a part of them is missing.
 * @returns
 * - `listed` with one row a replay
 * - `failed` with a row that names the cause and retries, above the replays that could be read
 * - `empty` with no row, so the welcome text shows
 * @example learningLibraryModel({ replays: [] }) // => { state: 'empty', rows: [] }
 */
export function learningLibraryModel(
  list: SavedReplayList,
): LearningLibraryModel {
  const rows = list.replays.map(replayRow)
  if (list.failure !== undefined)
    return {
      state: 'failed',
      rows: [
        {
          id: 'failure',
          label: rows.length
            ? 'Some saved replays could not be read'
            : 'Saved replays could not be read',
          description: 'Retry',
          tooltip: `${list.failure}\n\nSaved files were not changed. Click to read them again.`,
          icon: 'warning',
          command: { command: REFRESH_LEARNING_LIBRARY_COMMAND, arguments: [] },
          actions: [],
        },
        ...rows,
      ],
    }
  return { state: rows.length ? 'listed' : 'empty', rows }
}
