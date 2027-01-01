import type * as vscode from 'vscode'

import {
  COPY_PATHS_ACTION,
  LEARNING_LIBRARY_DELETE_COMMAND,
  LEARNING_LIBRARY_OPEN_COMMAND,
  LEARNING_LIBRARY_REFUSE_MOVED_COMMAND,
  LEARNING_LIBRARY_REPAIR_COMMAND,
  LEARNING_LIBRARY_SHOW_MOVED_COMMAND,
  LEARNING_LIBRARY_VIEW_ID,
  NO_SAVED_REPLAY_MESSAGE,
  OPEN_LEARNING_LIBRARY_COMMAND,
  OPEN_SAVED_REPLAY_COMMAND,
  REFRESH_LEARNING_LIBRARY_COMMAND,
  REFUSE_MOVED_REPLAYS_ACTION,
  RELOAD_WINDOW_COMMAND,
  RETRY_ACTION,
  SHOW_MOVED_REPLAYS_ACTION,
} from '../constants'
import type {
  MovedReplays,
  SavedReplay,
  SavedReplays,
} from '../studyWorkspace/savedReplays'

import {
  movedReplaysQuestion,
  savedReplayDescription,
  savedReplayIcon,
} from './learningLibraryModel'
import {
  createLearningLibraryView,
  type LearningLibraryView,
  type LearningLibraryViewOptions,
} from './learningLibraryView'
import type { NoticeSeverity } from './showPlainNotice'

/** What the Learning Library asks of the window. */
export type LearningLibraryOptions = {
  editor: LearningLibraryViewOptions['editor'] & Pick<typeof vscode, 'env'>
  /** Registers a command of this window ({@link registerPlainCommand}). */
  register: (
    command: string,
    handler: (...args: never[]) => unknown,
  ) => vscode.Disposable
  /** Shows a notification; resolves with the pressed button. */
  showNotice: (
    severity: NoticeSeverity,
    message: string,
    ...actions: string[]
  ) => Thenable<string | undefined>
  /** Gives the saved replays of the Study reader this window holds now. */
  savedReplays: () => Promise<SavedReplays>
}

/** The Learning Library as the extension's activation uses it. */
type LearningLibrary = {
  /** Follows a change of this window's Study reader; given to every reader the window makes. */
  follow: LearningLibraryView['follow']
  /** Offers the saved replays in a Quick Pick and opens the chosen one. */
  pickSavedReplay(): Promise<void>
  /** The view and its commands, for `context.subscriptions`. */
  disposables: vscode.Disposable[]
}

/** An item of the Quick Pick of saved replays. */
type SavedReplayItem = vscode.QuickPickItem & { key: string }

/**
 * Makes the Quick Pick item of a saved replay, with the words of its row in the view; its second line is the reason it does not open, else the learner's question, which typing also finds.
 * @param editor - The editor's API.
 * @param replay - The replay.
 * @returns The item.
 */
function pickItemOf(
  editor: LearningLibraryOptions['editor'],
  replay: SavedReplay,
): SavedReplayItem {
  const detail =
    replay.reason ??
    (replay.question === replay.label ? undefined : replay.question)
  return {
    key: replay.key,
    label: replay.label,
    description: savedReplayDescription(replay),
    ...(detail ? { detail } : {}),
    iconPath: new editor.ThemeIcon(savedReplayIcon(replay)),
  }
}

/**
 * Opens the replay of a row, or tells why it does not open.
 * @param options - The window's closures.
 * @param key - The row's key.
 * @example await openReplay(options, 'rust-test:a_b')
 */
async function openReplay(
  options: LearningLibraryOptions,
  key: string,
): Promise<void> {
  const saved: SavedReplays = await options.savedReplays()
  const refusal = await saved.open(key)
  if (refusal) void options.showNotice('warning', refusal)
}

/**
 * Deletes the study of a row through the Study pane's own dialog and tells the outcome, which the pane shows only while it is open.
 * @param options - The window's closures.
 * @param key - The row's key.
 * @example await deleteStudy(options, 'browser:a_b')
 */
async function deleteStudy(
  options: LearningLibraryOptions,
  key: string,
): Promise<void> {
  const saved: SavedReplays = await options.savedReplays()
  const removal = await saved.remove(key)
  if (!removal?.text) return
  // A window without a Trash deletes nothing and lists the files to remove by hand.
  const paths = removal.files ?? []
  const choice = await options.showNotice(
    removal.status === 'moved' ? 'information' : 'warning',
    removal.text,
    ...(paths.length ? [COPY_PATHS_ACTION] : []),
  )
  if (choice === COPY_PATHS_ACTION)
    await options.editor.env.clipboard.writeText(paths.join('\n'))
}

/**
 * Lists the replays of a moved project in the opened one: gives them to this folder and reloads the window, whose stores are made for one library.
 * @param options - The window's closures.
 * @param key - What the learner was asked about.
 * @returns Whether the window reloads; a notice says why nothing changed otherwise.
 * @example await showMovedReplays(options, moved.key)
 */
async function showMovedReplays(
  options: LearningLibraryOptions,
  key: string,
): Promise<boolean> {
  const saved: SavedReplays = await options.savedReplays()
  const refusal = await saved.showMoved(key)
  if (refusal) {
    void options.showNotice('warning', refusal)
    return false
  }
  await options.editor.commands.executeCommand(RELOAD_WINDOW_COMMAND)
  return true
}

/**
 * Keeps the answer *No* about the replays of a moved project.
 * @param options - The window's closures.
 * @param key - What the learner was asked about.
 * @example await refuseMovedReplays(options, moved.key)
 */
async function refuseMovedReplays(
  options: LearningLibraryOptions,
  key: string,
): Promise<void> {
  const saved: SavedReplays = await options.savedReplays()
  const failure = await saved.refuseMoved(key)
  if (failure) void options.showNotice('warning', failure)
}

/**
 * Asks in a notice about the replays of a moved project, for {@link pickSavedReplay}, which has no list to show.
 * @param options - The window's closures.
 * @param moved - The project that is asked about.
 * @example await askAboutMovedReplays(options, moved)
 */
async function askAboutMovedReplays(
  options: LearningLibraryOptions,
  moved: MovedReplays,
): Promise<void> {
  const answer = await options.showNotice(
    'information',
    // The notice has no room to say beside its button what the button does.
    `${movedReplaysQuestion(moved)} ${SHOW_MOVED_REPLAYS_ACTION} reloads this window.`,
    SHOW_MOVED_REPLAYS_ACTION,
    REFUSE_MOVED_REPLAYS_ACTION,
  )
  if (answer === SHOW_MOVED_REPLAYS_ACTION)
    await showMovedReplays(options, moved.key)
  if (answer === REFUSE_MOVED_REPLAYS_ACTION) {
    await refuseMovedReplays(options, moved.key)
    await options.editor.commands.executeCommand(
      REFRESH_LEARNING_LIBRARY_COMMAND,
    )
  }
}

/**
 * Offers the saved replays in a Quick Pick and opens the chosen one; asks about the replays of a moved project or says how to get one when none is saved, and offers a retry when none could be read.
 * @param options - The window's closures.
 * @example await pickSavedReplay(options)
 */
async function pickSavedReplay(options: LearningLibraryOptions): Promise<void> {
  const saved: SavedReplays = await options.savedReplays()
  const { replays, moved, failure } = await saved.list('disk')
  if (!replays.length) {
    if (moved) return askAboutMovedReplays(options, moved)
    if (failure === undefined) {
      void options.showNotice('information', NO_SAVED_REPLAY_MESSAGE)
      return
    }
    const choice = await options.showNotice(
      'error',
      `Codebook could not read the saved replays: ${failure}`,
      RETRY_ACTION,
    )
    return choice === RETRY_ACTION ? pickSavedReplay(options) : undefined
  }
  const picked = await options.editor.window.showQuickPick<SavedReplayItem>(
    // The box shows at once; its items follow when their names were read.
    saved
      .listNamed()
      .then((named) =>
        named.replays.map((replay) => pickItemOf(options.editor, replay)),
      ),
    {
      title: 'Open Saved Replay',
      // A box without the replays that could not be read says so.
      placeHolder:
        failure === undefined
          ? 'Type a part of the question or the title'
          : 'Some saved replays could not be read; the Learning Library names the cause',
      matchOnDescription: true,
      matchOnDetail: true,
    },
  )
  if (picked) await openReplay(options, picked.key)
}

/**
 * Registers the Learning Library: its view and the commands that open, refresh and search it and act on its rows.
 *
 * Why: a learner who comes back finds a saved replay in one step, from the Activity Bar or the Command Palette.
 * Trigger: `activate()` calls it once per window. An editor without tree views gets the commands without the view.
 *
 * A row command takes the row it was pressed on; run by a key the learner bound, it takes the selected row.
 *
 * @param options - The window's closures ({@link LearningLibraryOptions}).
 * @returns The library's handle ({@link LearningLibrary}).
 * @example
 * const learningLibrary = registerLearningLibrary({ editor: vscode, register: registerCommand, showNotice, savedReplays })
 * context.subscriptions.push(...learningLibrary.disposables)
 */
export function registerLearningLibrary(
  options: LearningLibraryOptions,
): LearningLibrary {
  const { editor, register } = options
  const view = Reflect.has(editor.window ?? {}, 'createTreeView')
    ? createLearningLibraryView({
        editor,
        list: async (source) => {
          const saved: SavedReplays = await options.savedReplays()
          return saved.list(source)
        },
        hoverText: async (rowId) => {
          const saved: SavedReplays = await options.savedReplays()
          return saved.details(rowId)
        },
      })
    : undefined
  /** Makes the handler of a row command. */
  const onRow =
    (act: typeof openReplay) =>
    async (rowId?: string): Promise<void> => {
      const key = rowId ?? view?.selectedRow()
      if (key !== undefined) await act(options, key)
    }
  return {
    follow: (change) => view?.follow(change),
    pickSavedReplay: (): Promise<void> => pickSavedReplay(options),
    disposables: [
      ...(view ? [{ dispose: (): void => view.dispose() }] : []),
      // The editor makes this command for every view; it opens the side bar as well.
      register(OPEN_LEARNING_LIBRARY_COMMAND, () =>
        editor.commands.executeCommand(`${LEARNING_LIBRARY_VIEW_ID}.focus`),
      ),
      register(OPEN_SAVED_REPLAY_COMMAND, () => pickSavedReplay(options)),
      register(REFRESH_LEARNING_LIBRARY_COMMAND, () => view?.refresh()),
      register(LEARNING_LIBRARY_OPEN_COMMAND, onRow(openReplay)),
      register(LEARNING_LIBRARY_REPAIR_COMMAND, async (rowId?: string) => {
        const saved: SavedReplays = await options.savedReplays()
        const failure = await saved.repair(rowId ?? view?.selectedRow())
        if (failure) void options.showNotice('warning', failure)
      }),
      register(LEARNING_LIBRARY_DELETE_COMMAND, onRow(deleteStudy)),
      register(LEARNING_LIBRARY_SHOW_MOVED_COMMAND, async (key: string) => {
        if (!(await showMovedReplays(options, key))) await view?.refresh()
      }),
      register(LEARNING_LIBRARY_REFUSE_MOVED_COMMAND, async (key: string) => {
        await refuseMovedReplays(options, key)
        await view?.refresh()
      }),
    ],
  }
}
