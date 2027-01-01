import type * as vscode from 'vscode'

import {
  LEARNING_LIBRARY_REFRESH_DEBOUNCE_MS,
  LEARNING_LIBRARY_STATE_CONTEXT_KEY,
  LEARNING_LIBRARY_VIEW_ID,
  SET_CONTEXT_COMMAND,
} from '../constants'
import type {
  SavedReplay,
  SavedReplayList,
} from '../studyWorkspace/savedReplays'
import type { SavedReplaysChange } from '../studyWorkspace/savedReplaysHost'

import {
  LEARNING_LIBRARY_LOADING_MODEL,
  learningLibraryModel,
  type LearningLibraryModel,
} from './learningLibraryModel'
import { thrownMessage } from './thrownMessage'
import { treeItemOfRow } from './treeItemOfRow'

/**
 * Where the Learning Library reads its saved replays from: `disk` reads the storage again, `memory` takes the list this window's Study reader already holds.
 * Made by {@link createLearningLibraryView} for each read, from what caused it, and by {@link SavedReplays.listNamed}, which asks for the names in memory.
 * @example 'disk' // the window got the focus back, and another window may have saved a study
 */
export type LibraryListSource = 'disk' | 'memory'

/** What the view asks of the window. */
export type LearningLibraryViewOptions = {
  /** The editor's API; the view uses its tree, window-focus and context-key surfaces only. */
  editor: Pick<
    typeof vscode,
    | 'commands'
    | 'EventEmitter'
    | 'ThemeIcon'
    | 'TreeItem'
    | 'TreeItemCollapsibleState'
    | 'window'
    | 'workspace'
  >
  /** Lists the saved replays of the Study reader this window holds now ({@link SavedReplays.list}). */
  list: (source: LibraryListSource) => Promise<SavedReplayList>
  /** Writes the hover text of a row ({@link SavedReplays.details}). */
  hoverText: (rowId: string) => Promise<string | undefined>
}

/** The view as the extension's wiring and its commands use it. */
export type LearningLibraryView = {
  /** Reads the storage again and shows it. It never rejects: a read that fails shows its cause in a row. */
  refresh(): Promise<void>
  /** Follows a change the Study reader made or noticed. */
  follow(change: SavedReplaysChange): void
  /** The replay of the selected row, for a row command that a key binding runs without an argument; `undefined` while no replay is selected. */
  selectedRow(): string | undefined
  dispose(): void
}

/**
 * Creates the Learning Library tree view: the saved replays of the opened project, the newest first, one click away from their replay.
 *
 * Why: saved learning had no list of its own; it stood in a select box far down in the Study pane.
 * Trigger: {@link registerLearningLibrary} creates it once per window.
 *
 * It reads only while it is shown: when it comes into view, when the window gets the focus back (another window may have saved or deleted a study) and after a change of this window's Study reader. The tree is told of a change only when a row changed, or of the rows whose hover text may be out of date, so a read with nothing new is silent for screen readers and never moves the selection.
 *
 * @param options - The editor API and the closures that read the saved replays ({@link LearningLibraryViewOptions}).
 * @returns The view's handle ({@link LearningLibraryView}).
 * @example
 * const view = createLearningLibraryView({ editor: vscode, list: (source) => saved.list(source), hoverText: (rowId) => saved.details(rowId) })
 * await view.refresh()
 */
export function createLearningLibraryView(
  options: LearningLibraryViewOptions,
): LearningLibraryView {
  const { editor } = options
  const treeChanges = new editor.EventEmitter<string[] | undefined>()
  let model: LearningLibraryModel = LEARNING_LIBRARY_LOADING_MODEL
  /** The replays read last, which stay listed below the cause when a later read fails as a whole. */
  let lastReplays: readonly SavedReplay[] = []
  /** What the next read takes the rows from; `disk` includes `memory`. */
  let wantedSource: LibraryListSource | undefined
  /** Whether the next model is told to the tree although its rows are the same, so the hover texts are read again. */
  let areHoverTextsStale = false
  /** The rows whose hover text the editor holds since the tree was told last; it asks for none twice. */
  const hoveredRows = new Set<string>()
  let reading: Promise<void> | undefined
  let followTimer: NodeJS.Timeout | undefined
  let isDisposed = false

  const setStateKey = (state: LearningLibraryModel['state']): void => {
    void editor.commands.executeCommand(
      SET_CONTEXT_COMMAND,
      LEARNING_LIBRARY_STATE_CONTEXT_KEY,
      state,
    )
  }
  setStateKey(model.state)

  const treeView = editor.window.createTreeView<string>(
    LEARNING_LIBRARY_VIEW_ID,
    {
      treeDataProvider: {
        onDidChangeTreeData: treeChanges.event,
        getChildren: (element) =>
          element ? [] : model.rows.map((row) => row.id),
        getTreeItem: (rowId) => treeItemOfRow(editor, rowId, model.rows),
        // The editor asks once the pointer rests on a row without a hover text.
        resolveTreeItem: async (item, rowId) => {
          // Without it the editor shows the label, which still names the replay.
          item.tooltip = await options.hoverText(rowId).catch(() => undefined)
          hoveredRows.add(rowId)
          return item
        },
      },
    },
  )

  /**
   * Shows a model. The tree is told of every row when one changed, and after a read of the storage of the rows alone whose hover text the editor holds: another window may have marked their steps as understood, which no row says.
   * @param next - What the view shows from now on.
   * @param source - Where its rows come from.
   */
  const show = (
    next: LearningLibraryModel,
    source: LibraryListSource,
  ): void => {
    if (isDisposed) return
    if (next.state !== model.state) setStateKey(next.state)
    if (next.message !== model.message) treeView.message = next.message
    const isChanged = JSON.stringify(next.rows) !== JSON.stringify(model.rows)
    model = next
    const staleRows = source === 'disk' ? [...hoveredRows] : []
    if (!isChanged && !areHoverTextsStale && !staleRows.length) return
    const isWholeTree = isChanged || areHoverTextsStale
    areHoverTextsStale = false
    hoveredRows.clear()
    treeChanges.fire(isWholeTree ? undefined : staleRows)
  }

  /** Reads the list once from the given source and shows it, or the cause of its failure. */
  const readOnce = async (source: LibraryListSource): Promise<void> => {
    // Saved learning belongs to a project; the welcome text asks for one.
    if (!editor.workspace.workspaceFolders?.length) {
      lastReplays = []
      show({ state: 'no-folder', rows: [] }, source)
      return
    }
    try {
      const list = await options.list(source)
      lastReplays = list.replays
      show(learningLibraryModel(list), source)
    } catch (cause) {
      show(
        learningLibraryModel({
          replays: lastReplays,
          failure: thrownMessage(cause),
        }),
        source,
      )
    }
  }

  /** Reads now; what is asked for while a read runs becomes one more read after it. */
  const read = (source: LibraryListSource): Promise<void> => {
    if (isDisposed) return Promise.resolve()
    if (wantedSource !== 'disk') wantedSource = source
    reading ??= (async () => {
      // The first await keeps the clearing below after the assignment of this read.
      await Promise.resolve()
      try {
        while (wantedSource && !isDisposed) {
          const taken = wantedSource
          wantedSource = undefined
          await readOnce(taken)
        }
      } finally {
        reading = undefined
      }
    })()
    return reading
  }

  /** Reads after a moment, so a burst of changes becomes one read; the first change sets the time, so a run that keeps changing cannot put it off. */
  const readSoon = (source: LibraryListSource): void => {
    if (isDisposed) return
    if (wantedSource !== 'disk') wantedSource = source
    followTimer ??= setTimeout(() => {
      followTimer = undefined
      void read(wantedSource ?? 'memory')
    }, LEARNING_LIBRARY_REFRESH_DEBOUNCE_MS)
  }

  const subscriptions: vscode.Disposable[] = [
    treeChanges,
    treeView,
    treeView.onDidChangeVisibility(({ visible }) => {
      if (visible) void read('disk')
    }),
    editor.window.onDidChangeWindowState(({ focused }) => {
      if (focused && treeView.visible) void read('disk')
    }),
    // The Study reader of the new folders is made by another listener of this event.
    editor.workspace.onDidChangeWorkspaceFolders(() => {
      if (treeView.visible) readSoon('disk')
    }),
  ]
  if (treeView.visible) void read('disk')

  return {
    refresh: (): Promise<void> => read('disk'),
    follow(change): void {
      // A hidden view reads the storage when it is shown again, and the editor then asks for every hover text anew.
      if (change === 'understanding') areHoverTextsStale = true
      if (treeView.visible) readSoon('memory')
    },
    selectedRow: () =>
      lastReplays.find(({ key }) => key === treeView.selection[0])?.key,
    dispose(): void {
      isDisposed = true
      clearTimeout(followTimer)
      for (const subscription of subscriptions) subscription.dispose()
    },
  }
}
