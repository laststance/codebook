import * as vscode from 'vscode'

import {
  MAX_SOURCE_DOCUMENTS,
  STUDY_PRESENTATIONS,
  STUDY_SOURCE_SCHEME,
} from '../constants'
import { isStackFrameItem } from '../runtimeSupport/utils/isStackFrameItem'
import type { StudyWorkspace } from '../studyWorkspace'
import type { StudyViewMessage } from '../ui/studyHtml'
import { capturedSourceDeclaredPath } from '../utils/capturedSourceDeclaredPath'
import { capturedSourceUriPath } from '../utils/capturedSourceUriPath'
import { configuredObservationPosition } from '../utils/configuredObservationPosition'
import { isLiveSourceViewUri } from '../utils/isLiveSourceViewUri'
import { normalizeNativeSourceText } from '../utils/normalizeNativeSourceText'

import type { SourceRenderHost } from './sourceRenderHost'
import type { RecordedSourceReturn } from './support'

type LayoutReceipt = NonNullable<StudyWorkspace['layoutReceipt']>

/** Where an explicit reentry may put the source back: the receipt names the column, and the Wiki's and an agent's entry never reopen a tab the learner closed. */
export interface SourcePlacement {
  kind: 'reentry'
  receipt: LayoutReceipt
  keepsClosedSourceClosed?: boolean
}

/** What one render of the selected captured source was asked for; {@link StudyWorkspace.renderSelection} fills it. */
interface SourceRenderRequest {
  /** The rendering revision the render took; a newer one supersedes it. */
  readonly revision: number
  /** The reader's lifetime at the request; a Close ends it. */
  readonly lifetime: number
  readonly preserveFocus: boolean
  readonly signal: AbortSignal | undefined
  readonly placement: SourcePlacement | undefined
  readonly recordedSourceReturn: RecordedSourceReturn | undefined
  /** Whether the selection had an observation when the render was asked for: a gap in a recording has no stopped line. */
  readonly hasObservation: boolean
}

/** The capture a render shows: the selection's message, its source and study, and the address that always keeps these bytes. */
interface ShownCapture {
  readonly message: StudyViewMessage
  readonly source: StudyViewMessage['model']['source']
  readonly study: ReturnType<StudyWorkspace['selectedStudy']>
  readonly declaredPosition:
    ReturnType<typeof configuredObservationPosition> | undefined
  readonly canonicalUri: vscode.Uri
}

/** The address the native editor shows the capture at, with what the provider held there before and the input the render must not take over. */
interface ClaimedSourceView {
  readonly uri: vscode.Uri
  readonly followsSourceView: boolean
  readonly previousViewText: string | undefined
  readonly previousCanonicalText: string | undefined
  /** The view the render began with. */
  readonly currentView: StudyWorkspace['sourceView']
  readonly inputGuard: ReturnType<StudyWorkspace['historicalInputGuard']>
}

/** The open documents of a render: the shown one, and the immutable one a live view takes its language from. */
interface PreparedSource {
  readonly capture: ShownCapture
  readonly view: ClaimedSourceView
  readonly document: vscode.TextDocument
  readonly canonicalDocument: vscode.TextDocument | undefined
}

/** The source as the native editor shows it, and what the show has to give back. */
interface ShownSource {
  readonly editor: vscode.TextEditor
  readonly position: vscode.Position
  readonly targetColumn: vscode.ViewColumn
  /** The column of the reentry's receipt, when the render showed the source there. */
  readonly reentryColumn: vscode.ViewColumn | undefined
  /** Whether the same input already stood visible at the column, so nothing was revealed. */
  readonly wasVisible: boolean
  readonly takesPausedFocus: boolean
  readonly beforeReveal: Awaited<
    ReturnType<StudyWorkspace['studyLayoutBeforeReveal']>
  >
}

/**
 * One render of the selected captured source: it prepares the source's documents, shows them in their native tab and commits source, Application and Study together, so each phase is read on its own.
 *
 * {@link StudyWorkspace.renderSelection} makes one for every revision it takes and runs it as that render's turn. Every phase ends the render when a newer revision, a Close or a study being opened took over; the phases hand on to the next one, so nothing runs between them.
 *
 * @example
 * const render = new SourceRender(this.sourceRenderHost, request)
 * await render.run().finally(() => render.retirePendingDisplay())
 */
export class SourceRender {
  /** The display this render announced before its show, until {@link retirePendingDisplay} takes it back. */
  private pendingDisplay: StudyWorkspace['pendingSourceDisplay']

  constructor(
    private readonly host: SourceRenderHost,
    private readonly request: SourceRenderRequest,
  ) {}

  /**
   * Prepares the documents of the selected capture and chooses its column, then shows it; {@link StudyWorkspace.renderSelection} runs it once the earlier render ended.
   * @returns Once the source is shown and committed, or the render was superseded.
   * @throws The signal's reason, the lifetime error, or why the source could not be shown.
   * @example await render.run()
   */
  async run(): Promise<void> {
    const { lifetime, placement } = this.request
    this.assertWanted()
    if (this.isSuperseded()) return
    const capture = this.captureOfSelection(),
      view = this.claimSourceView(capture)
    // Read the canonical language while its captured bytes are cached; later pruning may legitimately evict that recoverable URI.
    const canonicalDocument = isLiveSourceViewUri(view.uri)
      ? await vscode.workspace.openTextDocument(capture.canonicalUri)
      : undefined
    this.host.assertLifetime(lifetime)
    if (this.isSuperseded()) return
    this.boundDocumentCache(capture, view)
    const document = await vscode.workspace.openTextDocument(view.uri)
    this.assertWanted()
    if (this.isSuperseded()) return
    // Native I/O can outlive a learner's replacement or pin; recheck before any reveal or content event.
    this.recheckHistoricalInput(view)
    let reentryColumn: vscode.ViewColumn | undefined
    // Reentry cannot overwrite a learner move during source I/O: it shows the source at the receipt's column only while the receipt still holds.
    if (placement?.kind === 'reentry') {
      const layout = await this.readMainEditorLayout()
      this.assertWanted()
      if (this.isSuperseded() || lifetime !== this.host.lifetime) return
      reentryColumn = this.columnOfReceipt(placement.receipt, layout)
    }
    await this.show(
      { capture, view, document, canonicalDocument },
      reentryColumn,
    )
  }

  /**
   * Takes back the display this render announced; the last step of its turn, also after a failure or a cancellation. A newer render's announcement stays.
   * @example render.retirePendingDisplay()
   */
  retirePendingDisplay(): void {
    if (
      this.pendingDisplay &&
      this.host.pendingSourceDisplay === this.pendingDisplay
    )
      this.host.pendingSourceDisplay = undefined
  }

  /** Throws the caller's cancellation. @example this.assertWanted() */
  private assertWanted(): void {
    this.request.signal?.throwIfAborted()
  }

  /** Says whether a newer render, a Close or a study being opened took over; every phase asks it after an await. @example if (this.isSuperseded()) return */
  private isSuperseded(): boolean {
    return this.host.isRenderSuperseded(this.request.revision)
  }

  /** Says whether the reader this render began in is closing or closed. @example if (this.isReaderClosed()) return */
  private isReaderClosed(): boolean {
    return this.host.closing || this.request.lifetime !== this.host.lifetime
  }

  /**
   * Reads the capture the selection names now; the first step of {@link run}.
   * @returns The message with its source, its study and the immutable address of these bytes.
   * @example const capture = this.captureOfSelection()
   */
  private captureOfSelection(): ShownCapture {
    const message = this.host.message(true)
    const itemId = message.model.selection.itemId,
      source = message.model.source,
      study = this.host.selectedStudy(true)
    const declaredPosition =
      study &&
      configuredObservationPosition(study, message.model.observation?.id)
    // Pre-observation placeholders are transient; retaining them would pull replay back to an obsolete source pane.
    const retainedSource = study?.descriptor?.sources.some(
      (captured) =>
        captured.path === declaredPosition?.path &&
        captured.hash === source.hash,
    )
    const canonicalUri = vscode.Uri.from({
      scheme: STUDY_SOURCE_SCHEME,
      authority: this.host.library!.workspaceKey,
      path: capturedSourceUriPath({
        owner:
          message.model.observation || retainedSource
            ? study!.id
            : 'source-derived',
        itemId,
        hash: source.hash,
        declaredPath: declaredPosition?.path,
        fallbackName: `${itemId.split('/').at(-1)}.mts`,
      }),
    })
    return { message, source, study, declaredPosition, canonicalUri }
  }

  /**
   * Chooses the address the native editor shows the capture at and gives the provider its bytes; called by {@link run} before any document is opened.
   * @param capture - The capture to show.
   * @returns The claimed address with what stood there before.
   * @throws When a background update would replace a recorded input the learner pinned or closed.
   * @example const view = this.claimSourceView(capture)
   */
  private claimSourceView(capture: ShownCapture): ClaimedSourceView {
    const { canonicalUri, message, source, study } = capture,
      { placement, preserveFocus } = this.request
    // Canonical source resources always retain their captured bytes, even when the native live view follows a later file.
    const previousCanonicalText = this.host.documents.get(
      canonicalUri.toString(),
    )
    this.host.documents.set(canonicalUri.toString(), source.text)
    // Recorded moments reuse the same native input; immutable resources remain separate from this display.
    const followsSourceView =
      this.host.recordingActive ||
      (this.host.liveComposition && message.model.selection.follow)
    const currentView = this.host.sourceView
    // Historical background updates protect the current native input before provider bytes can change.
    const inputGuard = this.host.historicalInputGuard(
      preserveFocus,
      placement,
      currentView,
      study?.id,
    )
    this.assertGuardedInput(currentView, inputGuard)
    const uri =
      followsSourceView && study
        ? this.host.sourceViewUri(canonicalUri, study.id, preserveFocus)
        : canonicalUri
    const previousViewText = this.host.documents.get(uri.toString())
    // Existing displays keep their published provider bytes through acquisition; a cancelled seek must not become a later pin rollback.
    const updatesExistingView =
      isLiveSourceViewUri(uri) && previousViewText !== undefined
    if (!updatesExistingView)
      this.host.documents.set(uri.toString(), source.text)
    return {
      uri,
      followsSourceView,
      previousViewText,
      previousCanonicalText,
      currentView,
      inputGuard,
    }
  }

  /**
   * Refuses to go on over a recorded input the guard protects; asked when the view is claimed and by {@link recheckHistoricalInput}.
   * @param currentView - The view the render began with, also when a pinned copy makes the render show a new display ({@link StudyWorkspace.sourceViewUri}): that display has no tab before it is shown, so only the original's tab tells whether the learner closed it.
   * @param inputGuard - What the guard protects.
   * @example this.assertGuardedInput(view.currentView, view.inputGuard)
   */
  private assertGuardedInput(
    currentView: ClaimedSourceView['currentView'],
    inputGuard: ClaimedSourceView['inputGuard'],
  ): void {
    if (inputGuard === 'off' || !currentView) return
    this.host.assertRecordedSourceInput(
      currentView.uri,
      this.host.admitsRecordedSourceReturn(
        currentView.uri,
        this.request.recordedSourceReturn,
      ),
      inputGuard,
    )
  }

  /**
   * Rechecks the native historical input that the guard protects before this render's effects, restoring its cached capture on refusal; called before every native effect.
   * @param view - The claimed view.
   * @example this.recheckHistoricalInput(view)
   */
  private recheckHistoricalInput(view: ClaimedSourceView): void {
    try {
      this.assertGuardedInput(view.currentView, view.inputGuard)
    } catch (error) {
      // A rejected late update retains the provider bytes of the protected prior capture too.
      if (view.previousViewText !== undefined)
        this.host.documents.set(view.uri.toString(), view.previousViewText)
      throw error
    }
  }

  /**
   * Keeps the provider's cache of captured bytes within its bound; called by {@link run} before the shown document is opened.
   * @param capture - The capture to show.
   * @param view - Its claimed view, whose bytes stay.
   * @throws When only pinned views are left to evict; the render's own new entries are taken back first.
   * @example this.boundDocumentCache(capture, view)
   */
  private boundDocumentCache(
    capture: ShownCapture,
    view: ClaimedSourceView,
  ): void {
    const { documents } = this.host,
      shown = view.uri.toString()
    // Native documents retain their own visible bytes; the provider cache must remain bounded across edits.
    for (const cached of documents.keys()) {
      if (documents.size <= MAX_SOURCE_DOCUMENTS) break
      // Opaque pinned views have no saved-hash fallback; their provider bytes cannot be evicted.
      if (cached !== shown && !this.host.isPinnedSourceView(cached))
        documents.delete(cached)
    }
    // All remaining entries are protected pinned views; refuse growth rather than evicting their immutable bytes.
    if (documents.size > MAX_SOURCE_DOCUMENTS) {
      if (view.previousViewText === undefined) documents.delete(shown)
      if (view.previousCanonicalText === undefined)
        documents.delete(capture.canonicalUri.toString())
      throw new Error(
        'Captured source view capacity is full. Close or unpin an older captured view and Retry.',
      )
    }
  }

  /**
   * Reads the main editor's layout for a reentry, which may begin in a separate chat part: its source destination is validated against the actual main grid.
   * @returns The layout measured in the layout queue.
   * @example const layout = await this.readMainEditorLayout()
   */
  private readMainEditorLayout(): Promise<unknown> {
    const { signal } = this.request
    return this.host.withLayout(signal, async (_lifetime, assertCurrent) => {
      const grid = await this.host.readMainEditorGrid(signal, assertCurrent)
      assertCurrent()
      grid.assertUnchanged()
      return grid.layout
    })
  }

  /**
   * Says where a reentry's receipt puts the source; a receipt that no longer describes the window is given up.
   * @param receipt - The receipt the reentry named.
   * @param layout - The main editor's layout now.
   * @returns The receipt's source column while its groups, panes and sizes hold; otherwise `undefined`.
   * @example const reentryColumn = this.columnOfReceipt(placement.receipt, layout)
   */
  private columnOfReceipt(
    receipt: LayoutReceipt,
    layout: unknown,
  ): vscode.ViewColumn | undefined {
    if (receipt !== this.host.layoutReceipt) return undefined
    if (
      JSON.stringify(layout) === receipt.signature &&
      this.host.sameEditorGroups(receipt.groups, vscode.window.tabGroups.all) &&
      this.host.sameStudyPanePositions(
        receipt.panes,
        receipt.sourceTargetColumn,
      )
    )
      return receipt.sourceTargetColumn
    this.host.layoutReceipt = undefined
    return undefined
  }

  /**
   * Finds the group that shows the source already, so a render keeps the source where it stands.
   * @param uri - The address to show.
   * @returns The last rendered source group, else the active one of several, else the first; `undefined` when no group shows the source.
   * @example const targetColumn = this.groupShowingSource(uri)?.viewColumn
   */
  private groupShowingSource(uri: vscode.Uri): vscode.TabGroup | undefined {
    const addresses = [uri.toString(), this.host.sourceUri?.toString()]
    const sourceGroups = vscode.window.tabGroups.all.filter((group) =>
      group.tabs.some(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          addresses.includes(tab.input.uri.toString()),
      ),
    )
    const { editorGroupIdentities, sourceGroup } = this.host
    // Retain the last rendered source group through wrapper resync without adopting an older duplicate.
    const sourceGroupIdentity =
      sourceGroup && editorGroupIdentities.get(sourceGroup)
    return (
      sourceGroups.find(
        (group) =>
          group === sourceGroup ||
          (sourceGroupIdentity &&
            editorGroupIdentities.get(group) === sourceGroupIdentity),
      ) ??
      sourceGroups.find(
        (group) => group === vscode.window.tabGroups.activeTabGroup,
      ) ??
      sourceGroups[0]
    )
  }

  /**
   * Shows the prepared source in its native tab, then publishes a live view's bytes or accepts the shown tab; the second phase of a render.
   * @param prepared - The documents of the render.
   * @param reentryColumn - The column a reentry's receipt named, if it still holds.
   * @throws The guard's refusal, or the refusal to replace the native editor a selected debugger frame uses.
   * @example await this.show(prepared, undefined)
   */
  private async show(
    prepared: PreparedSource,
    reentryColumn: vscode.ViewColumn | undefined,
  ): Promise<void> {
    const { capture, document, view } = prepared,
      { lifetime, placement, preserveFocus, revision } = this.request
    const targetColumn =
      reentryColumn ??
      this.groupShowingSource(view.uri)?.viewColumn ??
      STUDY_PRESENTATIONS[this.host.presentationMode].sourceColumn
    const position = new vscode.Position(capture.source.line - 1, 0)
    const beforeReveal = await this.host.studyLayoutBeforeReveal(
      Boolean(placement),
    )
    this.recheckHistoricalInput(view)
    // Same-input updates do not reveal a hidden editor area; an owned recorded seek restores the panel explicitly.
    if (this.host.recordingActive && beforeReveal?.isAreaHidden) {
      await this.host.executeEditorCommand(
        'workbench.action.toggleMaximizedPanel',
      )
      this.host.assertLifetime(lifetime)
      this.assertWanted()
      if (revision !== this.host.revision) return
    }
    if (this.isReaderClosed()) return
    this.recheckHistoricalInput(view)
    this.assertDebuggerEditorKept(targetColumn, document.uri)
    // Over the file that holds the keyboard (the debugger's at a live pause, or the learner's sign) the source takes that focus: hiding that editor while preserving the focus would leave it nowhere.
    const takesPausedFocus =
      preserveFocus &&
      this.host.replacesEditorFocusedByPause(targetColumn, document.uri)
    this.pendingDisplay = { uri: view.uri, revision, lifetime }
    this.host.pendingSourceDisplay = this.pendingDisplay
    const visibleEditor = this.visibleEditorOfView(view.uri, targetColumn)
    const groupsBeforeShow = this.host.identifiedEditorGroups()
    // Updating an existing input neither replaces its DOM editor nor guesses whether source, chat or a view owns the keyboard.
    const editor =
      visibleEditor ??
      (await this.host.showTextDocumentNoted(document, {
        viewColumn: targetColumn,
        preserveFocus: preserveFocus && !takesPausedFocus,
        preview: false,
        selection: new vscode.Range(position, position),
      }))
    // A column beyond the main grid makes the editor create a group for the source: that group is Codebook's (finding 597).
    this.host.noteGroupCreatedForSource(groupsBeforeShow, targetColumn)
    const shown: ShownSource = {
      editor,
      position,
      targetColumn,
      reentryColumn,
      wasVisible: visibleEditor !== undefined,
      takesPausedFocus,
      beforeReveal,
    }
    if (isLiveSourceViewUri(view.uri))
      await this.publishLiveView(prepared, shown)
    else await this.accept(prepared, shown)
  }

  /**
   * Refuses a background render that would replace the editor a selected debugger frame uses: the frame can own either source or list input, and replacing its editor cannot safely preserve both.
   * @param targetColumn - The column the source would be shown in.
   * @param uri - The address of the source.
   * @throws When the learner's file stands in front there while a debugger frame is selected.
   * @example this.assertDebuggerEditorKept(2, document.uri)
   */
  private assertDebuggerEditorKept(
    targetColumn: vscode.ViewColumn,
    uri: vscode.Uri,
  ): void {
    if (
      this.request.preserveFocus &&
      this.host.hasLiveRun() &&
      !this.host.recordingActive &&
      !this.host.frameCameWithStop &&
      isStackFrameItem(vscode.debug.activeStackItem) &&
      !this.host.learnerWorksInActiveEditor() &&
      this.host.isLearnersFileInFrontAt(targetColumn, uri)
    )
      throw new Error(
        'The native source editor was kept open. Choose Focus Captured Source to show the capture.',
      )
  }

  /**
   * Finds the visible editor of a live view that a background update can write into without showing it again.
   * @param uri - The view's address.
   * @param targetColumn - The column the view belongs in.
   * @returns The editor, or `undefined` when the source has to be shown: for an explicit entry or placement, an immutable capture, and a view that is not visible there.
   * @example const visibleEditor = this.visibleEditorOfView(view.uri, 2)
   */
  private visibleEditorOfView(
    uri: vscode.Uri,
    targetColumn: vscode.ViewColumn,
  ): vscode.TextEditor | undefined {
    const { placement, preserveFocus } = this.request
    if (!preserveFocus || placement || !isLiveSourceViewUri(uri))
      return undefined
    return vscode.window.visibleTextEditors.find(
      (visible) =>
        visible.document.uri.toString() === uri.toString() &&
        visible.viewColumn === targetColumn,
    )
  }

  /**
   * Publishes the capture's bytes, language and annotation in the shown live view, then accepts it; the third phase of a render that shows a view whose bytes follow the selection.
   * @param prepared - The documents of the render.
   * @param shown - The shown view.
   * @throws When the view was pinned during its update, or its bytes did not arrive.
   * @example await this.publishLiveView(prepared, shown)
   */
  private async publishLiveView(
    prepared: PreparedSource,
    shown: ShownSource,
  ): Promise<void> {
    const { canonicalDocument, capture, document, view } = prepared,
      { lifetime, revision, signal } = this.request,
      { editor, position } = shown
    this.assertWanted()
    if (this.isSuperseded()) return
    this.assertUnpinned(view)
    // Only an admitted native input starts publication of new view bytes.
    this.host.documents.set(view.uri.toString(), capture.source.text)
    try {
      await this.host.updateSourceViewBytes(
        editor,
        capture.source.text,
        revision,
        lifetime,
        signal,
      )
    } catch (error) {
      // Cancellation/refusal keeps the provider aligned with the actual display, including a still-visible pinned capture.
      this.host.documents.set(view.uri.toString(), editor.document.getText())
      throw error
    }
    this.host.assertLifetime(lifetime)
    if (revision !== this.host.revision) return
    if (
      canonicalDocument &&
      document.languageId !== canonicalDocument.languageId
    )
      await vscode.languages.setTextDocumentLanguage(
        document,
        canonicalDocument.languageId,
      )
    this.host.assertLifetime(lifetime)
    if (revision !== this.host.revision) return
    // The native annotation names the selected capture without adding a header to its source bytes.
    editor.setDecorations(this.host.sourceIdentity!, [
      this.host.sourceIdentityDecoration(
        capture.message.model,
        capture.source,
        capture.declaredPosition,
        position,
      ),
    ])
    if (shown.wasVisible)
      editor.revealRange(new vscode.Range(position, position))
    await this.accept(prepared, shown)
  }

  /**
   * Keeps the earlier bytes of a view the learner pinned while it was being updated: pinning during native I/O freezes the previously displayed bytes before any provider event can mutate that model.
   * @param view - The claimed view.
   * @throws When the view is pinned and showed a capture before.
   * @example this.assertUnpinned(view)
   */
  private assertUnpinned(view: ClaimedSourceView): void {
    if (
      view.previousViewText === undefined ||
      !this.host.isPinnedSourceView(view.uri.toString())
    )
      return
    this.host.documents.set(view.uri.toString(), view.previousViewText)
    throw new Error(
      'The captured source was pinned during its update. Unpin it and Retry to follow the current pause.',
    )
  }

  /**
   * Gives keyboard and layout back after the show, takes the shown tab as the reader's source and closes the captures it replaces; the last phase of a render, which commits it.
   * @param prepared - The documents of the render.
   * @param shown - The shown source.
   * @throws When the editor shows other bytes than the capture, or an obsolete captured tab could not close.
   * @example await this.accept(prepared, shown)
   */
  private async accept(
    prepared: PreparedSource,
    shown: ShownSource,
  ): Promise<void> {
    const { capture, view } = prepared
    if (this.isReaderClosed()) return
    // The chat that had the keyboard before this pause gets it back; without one the learner is told once where the keyboard is. A render that was asked for with the keyboard is the learner's choice of the source: no return follows it, and the chat's record ends.
    if (this.request.preserveFocus && !shown.wasVisible)
      await this.host.settleKeyboardAtPause(shown.takesPausedFocus)
    await this.host.giveLayoutOfBeforeRevealBack(
      shown.beforeReveal,
      shown.targetColumn,
      !shown.wasVisible,
    )
    if (this.isReaderClosed()) return
    this.rememberSourceGroup(view.uri, shown.targetColumn)
    this.assertWanted()
    if (this.isSuperseded()) return
    if (
      normalizeNativeSourceText(shown.editor.document.getText()) !==
      normalizeNativeSourceText(capture.source.text)
    )
      throw new Error(
        'Displayed captured source does not match the selected observation.',
      )
    const previousUri = this.host.sourceUri
    this.host.sourceUri = view.uri
    // A display that replaced a pinned copy becomes the reader's view only now that it is shown.
    this.host.adoptSourceView(
      view.uri,
      capture.study?.id,
      view.followsSourceView,
    )
    this.markStoppedLine(view.uri, shown.position)
    const obsolete = this.obsoleteCaptures(
      view.uri,
      previousUri,
      capture.declaredPosition?.path,
    )
    if (obsolete.size) {
      const tabs = this.unpinnedTabsOf(obsolete)
      if (tabs.length && !(await vscode.window.tabGroups.close(tabs, true)))
        throw new Error('Obsolete source-derived reader could not close.')
      this.assertWanted()
      this.forgetUnshownCaptures(obsolete)
    }
    // A reentry that showed the source below the Application closes the copy it left in a learner's group, so the capture keeps one tab (row 627).
    if (shown.reentryColumn !== undefined)
      await this.host.retireMovedSourceCopies(view.uri, shown.reentryColumn)
    if (!this.isSuperseded()) this.commit(capture)
  }

  /**
   * Remembers the group that shows the source now; accepted placement is retained before a cancellation, while observation, source and value commits still require the current intent.
   * @param uri - The shown address.
   * @param column - The column it was shown in.
   * @example this.rememberSourceGroup(view.uri, shown.targetColumn)
   */
  private rememberSourceGroup(
    uri: vscode.Uri,
    column: vscode.ViewColumn,
  ): void {
    this.host.sourceGroup =
      vscode.window.tabGroups.all.find(
        (group) =>
          group.viewColumn === column &&
          group.tabs.some(
            (tab) =>
              tab.input instanceof vscode.TabInputText &&
              tab.input.uri.toString() === uri.toString(),
          ),
      ) ?? this.host.sourceGroup
  }

  /**
   * Marks the stopped line in every visible copy of the source: each describes the same selected capture. A gap in a recording has none.
   * @param uri - The shown address.
   * @param position - The start of the stopped line.
   * @example this.markStoppedLine(view.uri, shown.position)
   */
  private markStoppedLine(uri: vscode.Uri, position: vscode.Position): void {
    if (!this.host.highlight) return
    for (const visibleEditor of vscode.window.visibleTextEditors) {
      if (visibleEditor.document.uri.toString() === uri.toString())
        visibleEditor.setDecorations(
          this.host.highlight,
          this.host.recordingActive && !this.request.hasObservation
            ? []
            : [new vscode.Range(position, position)],
        )
    }
  }

  /**
   * Names the captures the shown source replaces: the transient source-derived revision shown before and every earlier capture of the same file (another run or study, also one shown several studies ago), so each source keeps one captured tab. The file is the declared path: two routes' `page.tsx` share a tab name and keep a tab each.
   * @param uri - The shown address.
   * @param previousUri - The address shown before.
   * @param declaredPath - The declared path of the shown source, if any.
   * @returns The addresses whose tabs are obsolete; a tab the learner pinned stays open all the same ({@link unpinnedTabsOf}).
   * @example const obsolete = this.obsoleteCaptures(uri, previousUri, 'src/auth.ts')
   */
  private obsoleteCaptures(
    uri: vscode.Uri,
    previousUri: vscode.Uri | undefined,
    declaredPath: string | undefined,
  ): Set<string> {
    const shown = uri.toString(),
      obsolete = new Set<string>()
    for (const tab of vscode.window.tabGroups.all.flatMap(
      (group) => group.tabs,
    )) {
      if (
        !(tab.input instanceof vscode.TabInputText) ||
        !this.host.ownsCapturedSourceTab(tab) ||
        tab.input.uri.toString() === shown
      )
        continue
      const isSameFile =
        declaredPath !== undefined &&
        capturedSourceDeclaredPath(tab.input.uri.path) === declaredPath
      if (isLiveSourceViewUri(tab.input.uri) || isSameFile)
        obsolete.add(tab.input.uri.toString())
    }
    const previous = previousUri?.toString()
    if (
      previous !== undefined &&
      previous !== shown &&
      previousUri?.path.startsWith('/source-derived/')
    )
      obsolete.add(previous)
    return obsolete
  }

  /** Lists the tabs of obsolete captures that may close: a tab the learner pinned stays. @example this.unpinnedTabsOf(obsolete) */
  private unpinnedTabsOf(addresses: ReadonlySet<string>): vscode.Tab[] {
    return vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter(
        (tab) =>
          !tab.isPinned &&
          tab.input instanceof vscode.TabInputText &&
          addresses.has(tab.input.uri.toString()),
      )
  }

  /** Drops the provider's bytes of obsolete captures no tab shows any more; a pinned tab keeps showing its capture, so its bytes stay. @example this.forgetUnshownCaptures(obsolete) */
  private forgetUnshownCaptures(addresses: ReadonlySet<string>): void {
    const stillShown = this.host.shownTextTabAddresses()
    for (const address of addresses)
      if (!stillShown.has(address)) this.host.documents.delete(address)
  }

  /**
   * Commits the shown source with the Application of the same selection and ends the loading state; the last step of {@link accept}.
   * @param capture - The shown capture.
   * @example this.commit(capture)
   */
  private commit(capture: ShownCapture): void {
    const { revision } = this.request
    this.host.presentApplication({ ...capture.message, loading: false })
    if (revision !== this.host.revision || this.host.closing) return
    this.host.sourceRevision = revision
    this.host.loading = false
    this.host.failedSelectionKey = undefined
    this.host.errors.delete('reader')
    this.host.publish()
  }
}
