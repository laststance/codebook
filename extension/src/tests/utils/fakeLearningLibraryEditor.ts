import type { LearningLibraryOptions } from '../../utils/registerLearningLibrary'

import { listenTo } from './listenTo'

/** One row of the fake tree as a test reads it. */
export type FakeLibraryRow = {
  id: string
  label: string
  description?: string
  tooltip?: string
  contextValue?: string
  accessibleName?: string
  icon?: string
  command?: { command: string; arguments: string[] }
}

type FakeItem = {
  label: string
  description?: string
  tooltip?: string
  contextValue?: string
  accessibilityInformation?: { label: string }
  iconPath?: { id: string }
  command?: { command: string; arguments: string[] }
}

/** A Quick Pick the fake editor was asked to show. */
export type ShownQuickPick = {
  items: {
    key: string
    label: string
    description?: string
    detail?: string
  }[]
  title?: string
}

/**
 * Stands in for the editor surface of {@link registerLearningLibrary}: the tree view, the window's focus, the Quick Pick, notices, the clipboard and the command registry.
 * Used by the Learning Library's view and command tests, which drive it without the extension's activation.
 *
 * @param fakeOptions - `isVisible`: whether the side bar shows the view from the start (default `true`).
 * @returns The `editor` to pass, the closures to register with, and what the tests read and press.
 * @example
 * const fake = createFakeLearningLibraryEditor()
 * const library = registerLearningLibrary({ ...fake.options, savedReplays })
 * fake.rows().map((row) => row.label) // => ['Adding a booking']
 */
export function createFakeLearningLibraryEditor(
  fakeOptions: { isVisible?: boolean } = {},
) {
  let isVisible = fakeOptions.isVisible ?? true
  let folders: { name: string }[] | undefined = [{ name: 'project' }]
  const treeChanges: (string[] | undefined)[] = []
  let provider:
    | {
        getChildren(element?: string): string[]
        getTreeItem(id: string): FakeItem
        resolveTreeItem(item: FakeItem, id: string): Promise<FakeItem>
      }
    | undefined
  const visibilityListeners: ((event: { visible: boolean }) => void)[] = []
  const focusListeners: ((state: { focused: boolean }) => void)[] = []
  const folderListeners: (() => void)[] = []
  const contextKeys: Record<string, unknown> = {}
  const runCommands: string[] = []
  const commands = new Map<string, (...args: never[]) => unknown>()
  const notices: { severity: string; message: string; actions: string[] }[] = []
  const quickPicks: ShownQuickPick[] = []
  const clipboard: string[] = []
  const selection: string[] = []
  let answerNotice = (_actions: string[]): string | undefined => undefined
  let pick = (
    _items: ShownQuickPick['items'],
  ): ShownQuickPick['items'][number] | undefined => undefined
  /** The text the view shows above its rows. */
  let viewMessage: string | undefined
  const editorStub = {
    commands: {
      executeCommand: async (
        name: string,
        key?: string,
        value?: unknown,
      ): Promise<void> => {
        if (name === 'setContext' && key !== undefined) contextKeys[key] = value
        else runCommands.push(name)
      },
    },
    env: {
      clipboard: {
        writeText: async (text: string): Promise<void> => {
          clipboard.push(text)
        },
      },
    },
    EventEmitter: class {
      readonly #listeners: (() => void)[] = []
      readonly event = (listener: () => void) =>
        listenTo(this.#listeners, listener)
      fire(rows?: string[]): void {
        treeChanges.push(rows)
        for (const listener of [...this.#listeners]) listener()
      }
      dispose(): void {}
    },
    ThemeIcon: class {
      constructor(readonly id: string) {}
    },
    TreeItem: class {
      constructor(readonly label: string) {}
    },
    TreeItemCollapsibleState: { None: 0 },
    window: {
      createTreeView: (
        _id: string,
        treeOptions: { treeDataProvider: NonNullable<typeof provider> },
      ) => {
        provider = treeOptions.treeDataProvider
        return {
          get visible(): boolean {
            return isVisible
          },
          set message(text: string | undefined) {
            viewMessage = text
          },
          selection,
          onDidChangeVisibility: (
            listener: (typeof visibilityListeners)[number],
          ) => listenTo(visibilityListeners, listener),
          dispose(): void {},
        }
      },
      onDidChangeWindowState: (listener: (typeof focusListeners)[number]) =>
        listenTo(focusListeners, listener),
      showQuickPick: async (
        items: Promise<ShownQuickPick['items']>,
        pickOptions: { title?: string },
      ) => {
        const shown = await items
        quickPicks.push({ items: shown, title: pickOptions.title })
        return pick(shown)
      },
    },
    workspace: {
      get workspaceFolders() {
        return folders
      },
      onDidChangeWorkspaceFolders: (listener: () => void) =>
        listenTo(folderListeners, listener),
    },
  }
  const rowOf = (id: string): FakeLibraryRow => {
    const item = provider!.getTreeItem(id)
    return {
      id,
      label: item.label,
      description: item.description,
      tooltip: item.tooltip,
      contextValue: item.contextValue,
      accessibleName: item.accessibilityInformation?.label,
      icon: item.iconPath?.id,
      command: item.command,
    }
  }
  return {
    /** What a test passes to {@link registerLearningLibrary} beside its saved replays. */
    options: {
      // The stub implements the surface the library uses; the full editor API is far larger.
      editor: editorStub as unknown as LearningLibraryOptions['editor'],
      register: (command, handler) => {
        commands.set(command, handler)
        return { dispose(): void {} }
      },
      showNotice: async (severity, message, ...actions) => {
        notices.push({ severity, message, actions })
        return answerNotice(actions)
      },
    } satisfies Omit<LearningLibraryOptions, 'savedReplays'>,
    rows: (): FakeLibraryRow[] => provider!.getChildren().map(rowOf),
    /** The text above the rows. */
    message: (): string | undefined => viewMessage,
    /** Gives the hover text of a row as the editor asks for it: the item's own, else the resolved one. */
    async hover(id: string): Promise<string | undefined> {
      const item = provider!.getTreeItem(id)
      return item.tooltip ?? (await provider!.resolveTreeItem(item, id)).tooltip
    },
    /** How often the tree was told of a change. */
    treeChanges: (): number => treeChanges.length,
    /** The rows the tree was told of last, whose hover text the editor asks for again; `undefined` for the whole tree. */
    lastChangedRows: (): string[] | undefined => treeChanges.at(-1),
    contextKeys,
    /** The editor commands the library ran, `setContext` left out. */
    runCommands,
    notices,
    quickPicks,
    clipboard,
    /** The rows the learner selected; a test pushes a row's id. */
    selection,
    answerNotices(answer: typeof answerNotice): void {
      answerNotice = answer
    },
    answerQuickPicks(answer: typeof pick): void {
      pick = answer
    },
    /** Runs a registered command as the editor does. */
    async run(command: string, ...args: string[]): Promise<void> {
      const handler = commands.get(command)
      if (!handler) throw new Error(`command '${command}' not found`)
      await handler(...(args as never[]))
    },
    setVisible(visible: boolean): void {
      isVisible = visible
      for (const listener of [...visibilityListeners]) listener({ visible })
    },
    setFocused(focused: boolean): void {
      for (const listener of [...focusListeners]) listener({ focused })
    },
    openFolders(next: { name: string }[] | undefined): void {
      folders = next
      for (const listener of [...folderListeners]) listener()
    },
  }
}
