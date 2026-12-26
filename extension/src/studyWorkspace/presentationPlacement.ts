import * as vscode from 'vscode'

import {
  PRESENTATION_READY_TIMEOUT_MS,
  STUDY_EDITOR_GROUP_COUNT,
  STUDY_PRESENTATIONS,
} from '../constants'
import { PlacementRefusalError, StudyError } from '../errors'
import type { PresentationMode } from '../presentationSchemas'
import type { BrowserViewport } from '../runtimeSupport/browserViewport'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { foreignPreviewObstacle } from '../utils/foreignPreviewObstacle'
import { isCodebookPaneViewType } from '../utils/isCodebookPaneViewType'
import { isProportionalEditorLayout } from '../utils/isProportionalEditorLayout'
import { retainEditorReadingPosition } from '../utils/retainEditorReadingPosition'
import { toPixelEditorLayout } from '../utils/toPixelEditorLayout'

import type { MainEditorGrid } from './mainEditorMeasurement'
import type { PresentationPlacementHost } from './presentationPlacementHost'
import { SourceShowEcho, type SourceShowEchoGuard } from './sourceShowEcho'
import { STUDY_PANE_KINDS, tabsWithGroups } from './support'

/** What one placement of the three-pane Study was asked for; {@link StudyWorkspace.placePresentation} fills it. */
interface PresentationPlacementRequest {
  readonly mode: PresentationMode
  readonly signal: AbortSignal
  /** The presentation change's check that its evidence and the work window stand. */
  readonly assertEvidence: () => void
  readonly viewports: readonly BrowserViewport[]
  /** Hands the change the source's focus check and echo as soon as the source has the keyboard, so a later failure may restore the initiating focus only while this exact source anchor still owns it. */
  readonly retainSourceFocus: (
    assertSourceFocus: () => void,
    sourceEcho: SourceShowEchoGuard,
  ) => void
  /** The Application and Study panes the open of the same presentation call arranged in the mode's destinations, `undefined` otherwise. */
  readonly openedPanes:
    | {
        app: vscode.WebviewPanel | undefined
        context: vscode.WebviewPanel | undefined
      }
    | undefined
}

/** A learner's or debugger's preview of a text file, which the placement pins instead of refusing. */
interface PreparedPreview {
  readonly uri: vscode.Uri
  readonly group: vscode.TabGroup
  readonly tab: vscode.Tab
}

/** The source a placement shows, where and until when. */
interface SourceToPlace {
  readonly sourceUri: vscode.Uri
  readonly document: vscode.TextDocument
  /** The cursor the source is shown at. */
  readonly position: vscode.Position
  readonly descriptor: (typeof STUDY_PRESENTATIONS)[PresentationMode]
  readonly signal: AbortSignal
  /** The placement's check of its queue turn, its evidence and the number of groups. */
  readonly assertPlacement: () => void
}

/** Gives the empty range at a position, for a cursor or a whole-line decoration. @example emptyRangeAt(new vscode.Position(11, 0)) // => 12:1 to 12:1 */
const emptyRangeAt = (position: vscode.Position): vscode.Range =>
  new vscode.Range(position, position)

/**
 * The captured source a placement shows with the keyboard while it moves the panes: it knows its editor's own echo of the show from the learner's focus change, gives the source its keyboard back after the echo, and refuses once the learner took the focus or moved the selection.
 *
 * {@link PresentationPlacement} arms one before the show.
 *
 * @example
 * const placed = new PlacedSource(host, { sourceUri, document, position, descriptor, signal, assertPlacement })
 * placed.bind(await placed.show(emptyRangeAt(position)))
 */
class PlacedSource {
  /** VS Code 1.145.2 named the Study pane's group active again 8 ms after a placement's source took the keyboard (Cycle 0094 task 12 take, seq 72 to 76), which refused a chat's first presentation (Cycle 0158 Task 26). The echo reads each change as it arrives, from before the show. */
  readonly echo: SourceShowEcho
  /** The identity of the source's group once the source is shown. */
  private groupIdentity: symbol | undefined
  /** The selection the placement gave the source; another one is the learner's. */
  private selectionSnapshot: string | undefined

  constructor(
    private readonly host: PresentationPlacementHost,
    private readonly source: SourceToPlace,
  ) {
    const { assertPlacement, descriptor, signal, sourceUri } = source
    this.echo = new SourceShowEcho({
      sourceColumn: descriptor.sourceColumn,
      activeColumn: () => vscode.window.tabGroups.activeTabGroup.viewColumn,
      isOwnPaneInFront: () => {
        const front = vscode.window.tabGroups.activeTabGroup.activeTab
        return Boolean(
          front &&
          host.isCodebookPaneInput(front.input, ...STUDY_PANE_KINDS) &&
          host.isOwnPaneOrSourceTab(front),
        )
      },
      isSourceInFront: () => {
        const front = vscode.window.tabGroups.activeTabGroup.activeTab
        return (
          front?.input instanceof vscode.TabInputText &&
          front.input.uri.toString() === sourceUri.toString()
        )
      },
      isSourceFocused: () => this.isFocused(),
      showSource: async () => {
        await host.showWithinPlacement(this.show(), signal, sourceUri)
        assertPlacement()
      },
      assertSourceFocus: () => this.assertFocused(),
      refuse: () => {
        host.yieldFocusToLearner()
        throw new PlacementRefusalError(
          'Native focus changed while presentation panes moved; the learner focus was preserved.',
        )
      },
    })
    host.armedSourceShowEcho = this.echo
  }

  /**
   * Shows the source in its column with the keyboard.
   * @param selection - The selection to give it; left out when the source is shown again, which keeps the learner's cursor.
   * @returns The shown editor.
   * @example const editor = await placed.show(emptyRangeAt(position))
   */
  show(selection?: vscode.Range): Thenable<vscode.TextEditor> {
    return this.host.showTextDocumentNoted(this.source.document, {
      viewColumn: this.source.descriptor.sourceColumn,
      preserveFocus: false,
      preview: false,
      ...(selection && { selection }),
    })
  }

  /**
   * Binds the display to a known cursor before anything else is awaited; later learner input cannot become our restoration baseline. Called right after the first {@link show} answered.
   * @param editor - The shown editor.
   * @throws When the learner moved the selection before the show answered.
   * @example placed.bind(editor)
   */
  bind(editor: vscode.TextEditor): void {
    this.echo.answered(performance.now())
    this.source.assertPlacement()
    // An echo that arrived before the show answered leaves no active text editor; the shown editor's own selection still binds.
    if (
      !this.isRequestedSelection(editor.selections) ||
      (!this.isRequestedSelection(
        vscode.window.activeTextEditor?.selections ?? [],
      ) &&
        !this.echo.accepts())
    ) {
      this.host.yieldFocusToLearner()
      throw new Error(
        'Native source selection changed before its display response; the newer learner selection was preserved.',
      )
    }
    this.host.sourceGroup = this.groupInItsColumn()
    this.groupIdentity =
      this.host.sourceGroup &&
      this.host.editorGroupIdentities.get(this.host.sourceGroup)
    this.selectionSnapshot = JSON.stringify(editor.selections)
    this.assertFocused()
  }

  /** Says whether a selection is the single cursor the show asked for. @example this.isRequestedSelection(editor.selections) */
  private isRequestedSelection(
    selections: readonly vscode.Selection[],
  ): boolean {
    const [selection] = selections,
      { position } = this.source
    return Boolean(
      selections.length === 1 &&
      selection?.anchor.isEqual(position) &&
      selection.active.isEqual(position),
    )
  }

  /** Finds the group that stands in the source's column now. @example host.sourceGroup = placed.groupInItsColumn() */
  groupInItsColumn(): vscode.TabGroup | undefined {
    return vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === this.source.descriptor.sourceColumn,
    )
  }

  /** Says whether the source has the keyboard in its own group; only a verified logical survivor may replace the focused group's native wrapper. @example placed.isFocused() */
  private isFocused(): boolean {
    const activeEditor = vscode.window.activeTextEditor
    return (
      activeEditor?.document.uri.toString() ===
        this.source.sourceUri.toString() &&
      activeEditor.viewColumn === this.source.descriptor.sourceColumn &&
      this.groupIdentity !== undefined &&
      this.host.editorGroupIdentities.get(
        vscode.window.tabGroups.activeTabGroup,
      ) === this.groupIdentity
    )
  }

  /** Takes the active editor's selection as the source's own after the placement restored it, so final focus can leave only this owned source. @example placed.takeSelection() */
  takeSelection(): void {
    this.selectionSnapshot = JSON.stringify(
      vscode.window.activeTextEditor?.selections,
    )
  }

  /**
   * Refuses the placement once the learner took the focus or moved the selection: later learner input ends ownership, and nothing is moved again or restored over it. The editor's echo of the source show is no focus change of the learner's.
   * @throws The refusal, once the focus was yielded to the learner.
   * @example placed.assertFocused()
   */
  readonly assertFocused = (): void => {
    const sameFocus = this.isFocused()
    if (
      sameFocus &&
      JSON.stringify(vscode.window.activeTextEditor?.selections) ===
        this.selectionSnapshot
    )
      return
    if (!sameFocus && this.echo.accepts()) return
    this.host.yieldFocusToLearner()
    throw new Error(
      sameFocus
        ? 'Native source selection changed while presentation panes moved; the learner selection was preserved.'
        : 'Native focus changed while presentation panes moved; the learner focus was preserved.',
    )
  }

  /**
   * Gives the source its keyboard back after an echo while the panes stand in their columns; runs after the pane step and after each await that follows: a pane the learner moved while the source was shown again refuses before the layout is written.
   * @throws When a group or pane moved meanwhile.
   * @example await placed.giveKeyboardBackInPlace()
   */
  async giveKeyboardBackInPlace(): Promise<void> {
    const groups = vscode.window.tabGroups.all.map((group) => ({
      group,
      column: group.viewColumn,
    }))
    if (!(await this.echo.giveKeyboardBack())) return
    if (
      !this.host.sameEditorGroups(groups, vscode.window.tabGroups.all) ||
      !this.host.panesStandAt(this.source.descriptor)
    )
      throw new PlacementRefusalError(
        'Native panes changed before layout confirmation.',
      )
  }
}

/**
 * One placement of the three-pane Study: it pins the previews in the way, shows the source with the keyboard, creates the panes in their columns, writes the layout and certifies it, each phase read on its own. No renderer ACK runs under its lock.
 *
 * {@link StudyWorkspace.placePresentation} makes one for a presentation change and runs it.
 *
 * @example
 * const assertSourceFocus = await new PresentationPlacement(this.presentationPlacementHost, request).run()
 */
export class PresentationPlacement {
  private readonly descriptor: (typeof STUDY_PRESENTATIONS)[PresentationMode]
  /** The layout queue's check that this turn is still wanted, once the turn began. */
  private assertQueued: () => void = () => {}
  /** How many groups other editor parts have (a chat), once the main editor was measured. */
  private otherGroupCount = 0

  constructor(
    private readonly host: PresentationPlacementHost,
    private readonly request: PresentationPlacementRequest,
  ) {
    this.descriptor = STUDY_PRESENTATIONS[request.mode]
  }

  /**
   * Places the panes in the layout queue.
   * @returns The check that the source still has the keyboard as the placement left it.
   * @throws When the evidence, the window or the panes changed, or the learner took the focus; the arrangement is then preserved as it stands.
   * @example const assertSourceFocus = await placement.run()
   */
  async run(): Promise<() => void> {
    const { assertEvidence, signal } = this.request
    const { revision, sourceUri } = this.host
    if (!sourceUri)
      throw new Error('No selected immutable source is available.')
    const assertSourcePlacement = this.host.retainPresentationPlacement(
      'placePresentation/assertSourcePlacement',
    )
    const document = await vscode.workspace.openTextDocument(sourceUri)
    signal.throwIfAborted()
    assertEvidence()
    assertSourcePlacement()
    if (sourceUri !== this.host.sourceUri || revision !== this.host.revision)
      throw new Error(
        'The selected source changed before it could be arranged.',
      )
    const assertSourceFocus = await this.host.withLayout(
      signal,
      (_lifetime, assertCurrent) => {
        this.assertQueued = assertCurrent
        return this.place(sourceUri, document, assertSourcePlacement)
      },
    )
    return assertSourceFocus
  }

  /**
   * Shows the source and moves the panes around it; the queue turn of {@link run}, whose second half is {@link settleLayout}.
   * @param sourceUri - The captured source.
   * @param document - Its open document.
   * @param assertSourcePlacement - Refuses once the panes moved since the request.
   * @returns The source's focus check.
   * @example return this.place(sourceUri, document, assertSourcePlacement)
   */
  private async place(
    sourceUri: vscode.Uri,
    document: vscode.TextDocument,
    assertSourcePlacement: () => void,
  ): Promise<() => void> {
    assertSourcePlacement()
    const { contextPanel } = this.host,
      { signal } = this.request
    if (!this.host.app || !contextPanel)
      throw new Error('The three retained Study panes are unavailable.')
    const { sourceColumn } = this.host.studyPanePositions()
    const source = vscode.window.visibleTextEditors.find(
      (editor) =>
        editor.document.uri.toString() === sourceUri.toString() &&
        editor.viewColumn === sourceColumn,
    )
    const selections = source?.selections,
      restoreReadingPosition = retainEditorReadingPosition(source)
    // Pinning replaces Cursor's group and tab objects, so every preview is kept before any tab or group reference is kept below.
    await this.host.assertPreviewsKept(signal)
    const preparedPreviews = this.preparedPreviews()
    // Reject previews that cannot be kept before even borrowing focus to identify the native editor part.
    const grid = await this.host.readMainEditorGrid(signal, () => {
      this.assertQueued()
      this.request.assertEvidence()
    })
    this.assertRoomForPanes(grid)
    // Native debugger stops open prepared repository files as previews even while the captured reader is active, and a learner's single click opens a workspace file as one; both stay, pinned.
    for (const prepared of preparedPreviews)
      await this.pinPreparedPreview(prepared)
    this.assertPreviewOwnership()
    // Native relocation can flatten the nested grid and omit its height; retain both axes before moving panes.
    const assertBeforeMove = this.host.retainPresentationPlacement(
      'placePresentation/assertBeforeMove',
    )
    const retainedLayout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.assertPlacement()
    assertBeforeMove()
    this.assertPreviewOwnership()
    // Scope remains verified while geometry is provisional; empty foreign wrappers must not acquire a new identity.
    this.host.presentationEditorScope = {
      signal,
      lifetime: this.host.lifetime,
      mainCount: this.otherGroupCount
        ? grid.groups.length
        : STUDY_EDITOR_GROUP_COUNT,
      overlappingPanes: new Map(),
    }
    this.host.layoutReceipt = undefined
    // Occupy the source destination to prevent empty-group renumbering and keep focus off moving webviews.
    this.host.presentationMovedFocus = true
    const position =
      selections?.[0]?.active ??
      document.validatePosition(this.stoppedLineStart())
    const placed = new PlacedSource(this.host, {
      sourceUri,
      document,
      position,
      descriptor: this.descriptor,
      signal,
      assertPlacement: () => this.assertPlacement(),
    })
    const editor = await placed.show(emptyRangeAt(position))
    placed.bind(editor)
    this.request.retainSourceFocus(placed.assertFocused, placed.echo)
    if (
      grid.groups.length < STUDY_EDITOR_GROUP_COUNT &&
      contextPanel.viewColumn !== this.descriptor.contextColumn
    )
      await this.moveStudyPane(contextPanel, placed)
    // The panes the same call's open arranged are kept while they still stand there; others are created again.
    if (!this.keepsOpenedPanes())
      await this.host.replacePresentationPanels(
        this.request.mode,
        signal,
        () => {
          this.assertPlacement()
          this.assertPreviewOwnership()
          placed.assertFocused()
        },
        this.request.viewports,
        // Runs before each pane the placement creates and while a created pane waits to register.
        async () => {
          await placed.echo.giveKeyboardBack()
        },
      )
    await this.settleLayout(placed, {
      sourceUri,
      editor,
      grid,
      retainedLayout,
      selections,
      restoreReadingPosition,
    })
    return placed.assertFocused
  }

  /** Refuses once the queue turn, the evidence or the number of groups changed; asked after every native effect. @example this.assertPlacement() */
  private assertPlacement(): void {
    this.assertQueued()
    this.request.assertEvidence()
    if (
      vscode.window.tabGroups.all.length >
      STUDY_EDITOR_GROUP_COUNT + this.otherGroupCount
    )
      throw new Error(
        'An editor group was added during placement; it was preserved.',
      )
  }

  /** Names the start of the line the shown study stopped at. @example this.stoppedLineStart() */
  private stoppedLineStart(): vscode.Position {
    return new vscode.Position(this.host.message().model.source.line - 1, 0)
  }

  /** Says whether a preview tab is one of the Codebook panes the placement moves itself. @example this.isOwnedPreview(tab) */
  private isOwnedPreview(tab: vscode.Tab): boolean {
    return (
      tab.input instanceof vscode.TabInputWebview &&
      isCodebookPaneViewType(
        tab.input.viewType,
        'codebook.scopedBrowser',
        'codebook.studyContext',
      )
    )
  }

  /**
   * Words the refusal for a preview in the way: a moved pane replaces the preview tab of its destination group, so the refusal names that tab, its group and how to clear it: the shared obstacle text, or, for a preview the next attempt pins by itself, only that it was left alone.
   * @param tab - The preview.
   * @param group - Its group.
   * @param openedWhileArranging - Whether it was opened after the placement listed the previews.
   * @returns The refusal.
   * @example throw this.refusePreview(tab, group)
   */
  private refusePreview(
    tab: vscode.Tab,
    group: vscode.TabGroup,
    openedWhileArranging = false,
  ): StudyError {
    const isPinnedNextTime =
      tab.input instanceof vscode.TabInputText && !tab.isDirty
    return new StudyError(
      'PRESENTATION_UNAVAILABLE',
      openedWhileArranging && isPinnedNextTime
        ? `The preview tab "${this.host.editorTabName(tab)}" was opened while the Codebook panes were being arranged and was left as it is. Change the presentation again.`
        : foreignPreviewObstacle(
            this.host.editorTabName(tab),
            group.viewColumn,
          ),
    )
  }

  /** Refuses for a preview opened while the placement waited: it belongs to the learner, including its current focus. @example this.assertPreviewOwnership() */
  private assertPreviewOwnership(): void {
    const foreignPreview = tabsWithGroups().find(
      ({ tab }) => tab.isPreview && !this.isOwnedPreview(tab),
    )
    if (!foreignPreview) return
    this.host.yieldFocusToLearner()
    throw this.refusePreview(foreignPreview.tab, foreignPreview.group, true)
  }

  /**
   * Lists the previews of text files the editor did not keep: a debugger stop opens a cited workspace file as a clean preview and a learner's single click opens any file as one; both are kept by pinning instead of refusing the selection.
   * @returns Each with its group and tab.
   * @example const preparedPreviews = this.preparedPreviews()
   */
  private preparedPreviews(): PreparedPreview[] {
    return tabsWithGroups().flatMap(({ group, tab }) =>
      tab.isPreview &&
      !this.isOwnedPreview(tab) &&
      tab.input instanceof vscode.TabInputText
        ? [{ uri: tab.input.uri, group, tab }]
        : [],
    )
  }

  /**
   * Refuses a main editor the three panes do not fit in, before any effect, and notes the groups of other editor parts.
   * @param grid - The measured main editor.
   * @throws When the learner has more groups than the Study, or fewer beside another editor part.
   * @example this.assertRoomForPanes(grid)
   */
  private assertRoomForPanes(grid: MainEditorGrid): void {
    if (grid.groups.length > STUDY_EDITOR_GROUP_COUNT)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'More than three editor groups are open. Keep your tabs and consolidate groups, or use Focus application/source/explanation.',
      )
    this.otherGroupCount =
      vscode.window.tabGroups.all.length - grid.groups.length
    if (grid.groups.length < STUDY_EDITOR_GROUP_COUNT && this.otherGroupCount)
      throw new StudyError(
        'PRESENTATION_UNAVAILABLE',
        'The main editor has fewer than three groups beside another editor part. Focus the main editor and restore its panes before changing presentation.',
      )
  }

  /**
   * Pins one prepared preview where it stands, without the keyboard.
   * @param prepared - The preview as it was listed.
   * @throws When the editor cannot open its document again, or the learner changed the preview meanwhile.
   * @example await this.pinPreparedPreview(prepared)
   */
  private async pinPreparedPreview({
    group,
    tab,
    uri,
  }: PreparedPreview): Promise<void> {
    const { signal } = this.request
    const assertPreparedPlacement = this.host.retainPresentationPlacement(
      'placePresentation/assertPreparedPlacement',
    )
    const document = await Promise.resolve(
      vscode.workspace.openTextDocument(uri),
    ).catch(() => {
      // A text tab whose document the editor cannot open again cannot be pinned through the API.
      throw this.refusePreview(tab, group)
    })
    this.assertPlacement()
    assertPreparedPlacement()
    if (
      document.isDirty ||
      !vscode.window.tabGroups.all.includes(group) ||
      !group.tabs.includes(tab) ||
      tab.isDirty
    )
      throw new Error(
        'The prepared preview changed before it could be retained.',
      )
    await this.host.showTextDocumentNoted(document, {
      viewColumn: group.viewColumn,
      preserveFocus: true,
      preview: false,
    })
    this.assertPlacement()
    await waitUntil(
      () =>
        group.tabs.some(
          (candidate) =>
            candidate.input instanceof vscode.TabInputText &&
            candidate.input.uri.toString() === uri.toString() &&
            !candidate.isPreview,
        ),
      'prepared source preview retained',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
    this.assertPlacement()
  }

  /**
   * Moves only the owned Study pane into its column after the source occupies column two, so its new group cannot close on creation.
   * @param panel - The Study pane.
   * @param placed - The shown source, which keeps the keyboard.
   * @example await this.moveStudyPane(contextPanel, placed)
   */
  private moveStudyPane(
    panel: vscode.WebviewPanel,
    placed: PlacedSource,
  ): Promise<unknown> {
    const { contextColumn } = this.descriptor
    this.host.revealPane(panel, contextColumn, true)
    return waitUntil(
      () => {
        this.assertPlacement()
        placed.assertFocused()
        const input = vscode.window.tabGroups.all.find(
          (group) => group.viewColumn === contextColumn,
        )?.activeTab?.input
        return (
          this.host.contextPanel === panel &&
          panel.viewColumn === contextColumn &&
          vscode.window.tabGroups.all.length === STUDY_EDITOR_GROUP_COUNT &&
          input instanceof vscode.TabInputWebview &&
          isCodebookPaneViewType(input.viewType, 'codebook.studyContext')
        )
      },
      'owned explanation destination',
      PRESENTATION_READY_TIMEOUT_MS,
      this.request.signal,
    )
  }

  /** Says whether the panes the same call's open arranged still stand in the mode's columns, so they are not created a second time. @example if (!this.keepsOpenedPanes()) … */
  private keepsOpenedPanes(): boolean {
    const { openedPanes } = this.request
    return (
      this.standsKept(
        openedPanes?.app,
        this.host.app,
        this.descriptor.appColumn,
        'codebook.scopedBrowser',
      ) &&
      this.standsKept(
        openedPanes?.context,
        this.host.contextPanel,
        this.descriptor.contextColumn,
        'codebook.studyContext',
      )
    )
  }

  /**
   * Says whether a pane is the same pane, in its destination, visible, pinned, in front there and the window's only pane tab of its kind.
   * A second pane tab of the kind (a restored one behind it) makes the pane no longer the window's only one: creating them again refuses it, as before.
   * @param panel - The pane the open arranged.
   * @param current - The reader's pane now.
   * @param column - Its column in the mode.
   * @param kind - Its view type.
   * @returns `true` when the placement can keep it.
   * @example this.standsKept(openedPanes?.app, host.app, 1, 'codebook.scopedBrowser')
   */
  private standsKept(
    panel: vscode.WebviewPanel | undefined,
    current: vscode.WebviewPanel | undefined,
    column: number,
    kind: string,
  ): boolean {
    const front = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === column,
    )?.activeTab
    if (
      !panel ||
      panel !== current ||
      panel.viewColumn !== column ||
      !panel.visible ||
      !front ||
      front.isPreview
    )
      return false
    const tabsOfKind = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .filter((tab) => this.host.isCodebookPaneInput(tab.input, kind))
    return tabsOfKind.length === 1 && tabsOfKind[0] === front
  }

  /**
   * Writes the mode's layout around the placed panes, restores the source's reading position and certifies the final descriptor; the second half of {@link place}.
   * @param placed - The shown source.
   * @param before - What the placement kept of the source and the grid before it moved anything.
   * @throws When a pane, a group or the focus changed before the layout was confirmed.
   * @example await this.settleLayout(placed, before)
   */
  private async settleLayout(
    placed: PlacedSource,
    before: {
      sourceUri: vscode.Uri
      editor: vscode.TextEditor
      grid: MainEditorGrid
      retainedLayout: unknown
      selections: readonly vscode.Selection[] | undefined
      restoreReadingPosition: ReturnType<typeof retainEditorReadingPosition>
    },
  ): Promise<void> {
    const { signal } = this.request,
      { editor, grid, sourceUri } = before,
      { layout: modeLayout } = this.descriptor
    const isOwnPaneEcho = (): boolean => placed.echo.accepts()
    await placed.giveKeyboardBackInPlace()
    const { app, contextPanel: context } = this.host
    if (!app || !context)
      throw new Error('The current presentation panes were closed.')
    this.assertPreviewOwnership()
    if (before.selections) editor.selections = before.selections
    placed.takeSelection()
    this.markStoppedLine(sourceUri)
    this.host.sourceGroup = placed.groupInItsColumn()
    const assertAfterMove = this.host.retainPresentationPlacement(
      'placePresentation/assertAfterMove',
      true,
      false,
      isOwnPaneEcho,
    )
    const measuredLayout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.assertPlacement()
    assertAfterMove()
    placed.assertFocused()
    await placed.giveKeyboardBackInPlace()
    // Minimum-size native groups may opt out of proportional expansion; supply actual pixels when both axes are measured.
    await this.host.executeEditorCommand(
      'vscode.setEditorLayout',
      toPixelEditorLayout(modeLayout, measuredLayout) ??
        toPixelEditorLayout(modeLayout, before.retainedLayout) ??
        modeLayout,
    )
    this.assertPlacement()
    placed.assertFocused()
    await placed.giveKeyboardBackInPlace()
    const assertSettling = this.host.retainPresentationPlacement(
      'placePresentation/assertSettling',
      true,
      false,
      isOwnPaneEcho,
    )
    await waitUntil(
      async () => {
        const actual = await this.host.executeEditorCommand<unknown>(
          'vscode.getEditorLayout',
        )
        this.assertPlacement()
        assertSettling()
        placed.assertFocused()
        return isProportionalEditorLayout(modeLayout, actual)
      },
      'presentation grid proportions',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
    this.assertPlacement()
    placed.assertFocused()
    await placed.giveKeyboardBackInPlace()
    const assertConfirmed = this.host.retainPresentationPlacement(
      'placePresentation/assertConfirmed',
      true,
      false,
      isOwnPaneEcho,
    )
    /** Refuses unless the source or one of the placed panes has the keyboard. */
    const assertOwnFocus = (): void => {
      if (!app.active && !context.active) placed.assertFocused()
    }
    // Relocation and resizing can replace the native view state; restore a visible anchor only after both settle.
    assertOwnFocus()
    await before.restoreReadingPosition(editor, signal)
    this.assertPlacement()
    assertConfirmed()
    assertOwnFocus()
    const layout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    this.assertPlacement()
    assertConfirmed()
    assertOwnFocus()
    // An echo during the reading restore or this read leaves the keyboard in a pane: the source gets it back before the layout is confirmed.
    await placed.giveKeyboardBackInPlace()
    if (
      !isProportionalEditorLayout(modeLayout, layout) ||
      !grid.preservesOtherParts(STUDY_EDITOR_GROUP_COUNT)
    )
      throw new Error(
        'Native layout or another editor part changed while retaining presentation panels.',
      )
    this.certify(app, context, sourceUri, layout)
  }

  /** Marks the stopped line in every visible copy of the source. @example this.markStoppedLine(sourceUri) */
  private markStoppedLine(sourceUri: vscode.Uri): void {
    if (!this.host.highlight) return
    for (const visible of vscode.window.visibleTextEditors)
      if (visible.document.uri.toString() === sourceUri.toString())
        visible.setDecorations(this.host.highlight, [
          emptyRangeAt(this.stoppedLineStart()),
        ])
  }

  /**
   * Certifies the placed panes as the reader's layout; the last step of {@link settleLayout}.
   * @param app - The placed Application pane.
   * @param context - The placed Study pane.
   * @param sourceUri - The placed source.
   * @param layout - The layout the editor answered last.
   * @throws When a pane or the source is another one or stands elsewhere.
   * @example this.certify(app, context, sourceUri, layout)
   */
  private certify(
    app: vscode.WebviewPanel,
    context: vscode.WebviewPanel,
    sourceUri: vscode.Uri,
    layout: unknown,
  ): void {
    const panes = this.host.studyPanePositions()
    if (
      panes.app !== app ||
      panes.context !== context ||
      panes.appColumn !== this.descriptor.appColumn ||
      panes.contextColumn !== this.descriptor.contextColumn ||
      panes.sourceColumn !== this.descriptor.sourceColumn ||
      this.host.sourceUri !== sourceUri
    )
      throw new Error('Native panes changed before layout confirmation.')
    this.host.layoutReceipt = {
      mode: 'study',
      signature: JSON.stringify(layout),
      groups: vscode.window.tabGroups.all.map((group) => ({
        group,
        column: group.viewColumn,
      })),
      panes,
    }
    this.host.repositoryLayoutRestored = undefined
    this.host.errors.delete('layout')
  }
}
