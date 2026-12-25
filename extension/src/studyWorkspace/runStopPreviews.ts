import type * as vscode from 'vscode'

/** One preview tab the editor's debugger opened for a stop. */
interface NotedStopPreview {
  readonly sessionId: string
  /** Whether the stop ledger called a stop of that session Codebook's while the note stood. */
  isCodebooks: boolean
}

/** What the window showed when a stop was read, before the editor opened the stop's file. */
interface WindowAtStop {
  readonly documents: ReadonlySet<string>
  readonly columns: ReadonlySet<symbol | undefined>
}

/**
 * Remembers the preview tabs, and the columns, the editor's debugger opened for the stops of Codebook's runs, so that a replay can take away the column such a file stands in alone beside the recorded source.
 *
 * A tab is a run's only when nothing speaks for the learner: its file was open nowhere when the stop was read, it is the stop's own paused file, the stop ledger calls a stop of that session Codebook's, and it is still a preview nobody edited or pinned. A column is a run's only when it was not there when the stop was read: the debugger also opens files in an empty column of the learner's. Owned by {@link StudyWorkspace}; its stop tracker ({@link PresentationGuards}) tells it each stop and frame, and its tab listener each change.
 *
 * @example
 * const previews = new RunStopPreviews(textUriOf, identityOf)
 * previews.noteStop('bash-run', vscode.window.tabGroups.all)
 * previews.noteFrame('bash-run', vscode.window.tabGroups.all, (uri) => uri.path.endsWith('/dw'))
 * previews.confirm(() => true)
 * previews.isRunColumn(dwColumn) // => true
 */
export class RunStopPreviews {
  /** The window at each session's latest stop. */
  private readonly windowAtStop = new Map<string, WindowAtStop>()
  /** The previews opened for a stop, by document. */
  private readonly noted = new Map<string, NotedStopPreview>()
  /** The columns the editor added for those previews. */
  private readonly addedColumns = new Set<symbol>()

  /**
   * @param textUriOf - Names a text tab's document, `undefined` for every other tab; the owner passes it, because only the editor's own class tells such an input.
   * @param identityOf - Names a group through the new objects Cursor gives it.
   */
  constructor(
    private readonly textUriOf: (tab: vscode.Tab) => vscode.Uri | undefined,
    private readonly identityOf: (group: vscode.TabGroup) => symbol | undefined,
  ) {}

  /**
   * Keeps which files and columns were open when a stop was read; one among them is the learner's, or an earlier stop's.
   * @param sessionId - The session that stopped.
   * @param groups - The editor's groups now.
   * @example previews.noteStop(session.id, vscode.window.tabGroups.all)
   */
  noteStop(sessionId: string, groups: readonly vscode.TabGroup[]): void {
    this.windowAtStop.set(sessionId, {
      documents: this.textTabUris(groups),
      columns: new Set(groups.map(this.identityOf)),
    })
  }

  /**
   * Notes the preview the editor opened for a stop, once it reported the stop's frame.
   * @param sessionId - The session of the frame.
   * @param groups - The editor's groups now.
   * @param isPausedFile - Whether a document is the one the session is paused in.
   * @example previews.noteFrame(session.id, vscode.window.tabGroups.all, (uri) => handOver.showsPausedFileOf(session.id, uri))
   */
  noteFrame(
    sessionId: string,
    groups: readonly vscode.TabGroup[],
    isPausedFile: (uri: vscode.Uri) => boolean,
  ): void {
    const before = this.windowAtStop.get(sessionId)
    // A session that stopped before this reader followed it says nothing about what was open.
    if (!before) return
    for (const group of groups)
      for (const tab of group.tabs) {
        const uri = this.cleanPreviewUri(tab)
        if (!uri || before.documents.has(uri.toString()) || !isPausedFile(uri))
          continue
        this.noted.set(uri.toString(), { sessionId, isCodebooks: false })
        const column = this.identityOf(group)
        if (column && !before.columns.has(column)) this.addedColumns.add(column)
      }
  }

  /**
   * Takes the ledger's word for the notes that wait for it: a run records whose stop it was only after it read the stop's values.
   * @param isCodebooksStop - Whether a session's latest stop is Codebook's.
   * @example previews.confirm((sessionId) => codebookStopLedger.isCodebookCausedStop(sessionId))
   */
  confirm(isCodebooksStop: (sessionId: string) => boolean): void {
    for (const note of this.noted.values())
      note.isCodebooks ||= isCodebooksStop(note.sessionId)
  }

  /** Drops what was kept for a session that ended; its previews stay noted. @example previews.forgetSession(session.id) */
  forgetSession(sessionId: string): void {
    this.windowAtStop.delete(sessionId)
  }

  /**
   * Drops the notes of files that have no tab any more, and of columns that are gone: a file the learner opens again is theirs.
   * @param groups - The editor's groups now.
   * @example previews.forgetClosed(vscode.window.tabGroups.all)
   */
  forgetClosed(groups: readonly vscode.TabGroup[]): void {
    // Most windows never note a preview: their tabs need no reading.
    if (!this.noted.size) return
    const open = this.textTabUris(groups)
    for (const uri of [...this.noted.keys()])
      if (!open.has(uri)) this.noted.delete(uri)
    const standing = new Set(groups.map(this.identityOf))
    for (const column of [...this.addedColumns])
      if (!standing.has(column)) this.addedColumns.delete(column)
  }

  /**
   * Says whether the editor added a column for a run's stops and only such stops' files stand in it.
   * @param group - A group of the window.
   * @returns `true` for such a column; `false` for an empty one, one that was there before the stop, and one with any other tab.
   * @example previews.isRunColumn(dwColumn) // => false once notes.ts stands in it too
   */
  isRunColumn(group: vscode.TabGroup): boolean {
    const column = this.identityOf(group)
    return (
      column !== undefined &&
      this.addedColumns.has(column) &&
      group.tabs.length > 0 &&
      group.tabs.every((tab) => this.isRunPreview(tab))
    )
  }

  /**
   * Says whether a tab is a preview the debugger opened for a stop of a Codebook run and nobody took over since.
   * @param tab - A tab of the window.
   * @returns `true` for such a tab; `false` for every other one.
   * @example this.isRunPreview(group.activeTab) // => false once the learner kept or edited it
   */
  private isRunPreview(tab: vscode.Tab): boolean {
    const uri = this.cleanPreviewUri(tab)
    return Boolean(uri && this.noted.get(uri.toString())?.isCodebooks)
  }

  /**
   * Names the document of a preview tab nobody worked in.
   * @param tab - A tab of the window.
   * @returns The `file:` document; `undefined` for a kept, pinned or edited tab and for a tab that shows no file.
   * @example this.cleanPreviewUri(tab)?.fsPath // => '/repo/scripts/dw'
   */
  private cleanPreviewUri(tab: vscode.Tab): vscode.Uri | undefined {
    if (!tab.isPreview || tab.isPinned || tab.isDirty) return undefined
    const uri = this.textUriOf(tab)
    return uri?.scheme === 'file' ? uri : undefined
  }

  /** Lists the documents of every text tab, in every state. @example this.textTabUris(vscode.window.tabGroups.all) // => Set { 'file:///repo/notes.ts' } */
  private textTabUris(groups: readonly vscode.TabGroup[]): Set<string> {
    return new Set(
      groups
        .flatMap((group) => group.tabs)
        .flatMap((tab) => this.textUriOf(tab)?.toString() ?? []),
    )
  }
}
