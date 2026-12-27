import { adoptLateNameOfAcquiredGroup } from './adoptLateNameOfAcquiredGroup'
import { adoptOwnQuietCopyShow } from './adoptOwnQuietCopyShow'
import { adoptWikiGroupReturn } from './adoptWikiGroupReturn'
import { isLearnersSelectionIn } from './isLearnersSelectionIn'

/** Separates the requested text and tab receipts so native notification order cannot admit another learner target. */
export interface RepositoryFocusTarget {
  matchesEditor(): boolean
  matchesGroup(): boolean
  /** Lets citation display acquire its initial caret before the requested selection without changing layout targets. @example target.matchesEditorIdentity?.() */
  matchesEditorIdentity?: () => boolean
  /** Confirms the requested citation tab before its group activates; used only by {@link RepositoryReader.openSource}'s native focus receipt. @example target.matchesPreparedTab?.() */
  matchesPreparedTab?: () => boolean
  /** Says that {@link matchesGroup} holds only through the group the editor still names from before the target took the keyboard, as Cursor names its chat part's group until its tab model is rebuilt (Cycle 0046 row 660); the receipt then follows the editor's later name of the target's own group once. @example target.namesStaleGroup?.() // => true right after the measurement focused the first group beside Cursor's chat part */
  namesStaleGroup?: () => boolean
}

/** A place of the native focus as a receipt compares it: the active text editor with its selections, and the named group with its front tab, each serialized. */
type NativeFocusPlace = { editor: string; group: string }

/** A selection change of the editor, as far as it tells whose it is. */
type SelectionChange = NonNullable<Parameters<typeof isLearnersSelectionIn>[0]>

/** What a receipt reads of the editor window and of the reader that asked for it; every answer is the present one. */
interface NativeFocusWindow {
  place(): NativeFocusPlace
  activeTextEditor(): Parameters<typeof isLearnersSelectionIn>[1]
  /** Retains the selected text tab as it stands; the answer says whether it is still there unchanged. */
  retainSelectedTextEditor(): () => boolean
  /** Whether the editor itself selected this Wiki's group: it leaves the text editor active, where a learner's choice takes its keyboard. */
  isWikiSelectedBesideTextEditor(): boolean
  /** Whether the reader's own quiet show of a citation's copy explains the named group. */
  isOwnQuietCopyShowPlace(): boolean
}

/**
 * Follows the native activation of a requested citation, which the editor reports in stages, until its text editor and its group are both there; made by {@link NativeFocusReceipt} for a target.
 * Each component advances once: an observed third state, a selection detour or a retreat is a departure.
 * @example
 * const acquisition = new FocusAcquisition(target, placeBefore)
 * acquisition.observe(place, true, true) // => { isAcquired: true, isDeparted: false }
 */
class FocusAcquisition {
  private editorAcquired = false
  private groupAcquired = false
  private missingEditorObserved = false
  /** The citation's editor with its first caret, before the requested range is applied. */
  private intermediateEditor?: string

  constructor(
    private readonly target: RepositoryFocusTarget,
    private readonly placeBefore: NativeFocusPlace,
  ) {
    if (target.matchesEditorIdentity?.())
      this.intermediateEditor = placeBefore.editor
  }

  /**
   * Takes in the present place, for {@link NativeFocusReceipt.observe}.
   * @param current - The present place.
   * @param hasTextEditor - Whether a text editor is active.
   * @param isActivation - Whether the editor reports an activation of a text editor.
   * @returns Whether the target is there, and whether the focus went elsewhere.
   */
  observe(
    current: NativeFocusPlace,
    hasTextEditor: boolean,
    isActivation: boolean,
  ): { isAcquired: boolean; isDeparted: boolean } {
    const editorMatches = this.target.matchesEditor(),
      groupMatches = this.target.matchesGroup()
    const isOnTheWay =
      editorMatches ||
      this.isMissingEditorOnTheWay(current, hasTextEditor, groupMatches) ||
      this.isFirstCaret(current, isActivation)
    const isDeparted =
      (!isOnTheWay && this.hasLeftEditor(current)) ||
      (!groupMatches && this.hasLeftGroup(current))
    this.editorAcquired ||= editorMatches
    this.groupAcquired ||= groupMatches
    return { isAcquired: editorMatches && groupMatches, isDeparted }
  }

  /** Says whether the editor removed the former text editor and has not shown the citation's yet; the owned tab can be ready before the old group releases focus and reports the target group. */
  private isMissingEditorOnTheWay(
    current: NativeFocusPlace,
    hasTextEditor: boolean,
    groupMatches: boolean,
  ): boolean {
    if (!this.acceptsIntermediateEditor() || hasTextEditor) return false
    const isTargetReady =
      groupMatches ||
      (current.group === this.placeBefore.group &&
        Boolean(this.target.matchesPreparedTab?.()))
    if (!isTargetReady || this.intermediateEditor !== undefined) return false
    this.missingEditorObserved = true
    return true
  }

  /** Says whether the citation's editor shows its first caret; only the activation event can establish it, and later selection events cannot replace it. */
  private isFirstCaret(
    current: NativeFocusPlace,
    isActivation: boolean,
  ): boolean {
    if (
      !this.acceptsIntermediateEditor() ||
      !this.target.matchesEditorIdentity?.()
    )
      return false
    if (this.intermediateEditor === undefined && isActivation)
      this.intermediateEditor = current.editor
    return this.intermediateEditor === current.editor
  }

  /** Native citation activation may briefly remove the editor, then expose its first caret before applying the range: both are admitted until the editor was acquired once, and for a target that names its editor's identity. */
  private acceptsIntermediateEditor(): boolean {
    return (
      !this.editorAcquired && this.target.matchesEditorIdentity !== undefined
    )
  }

  /** Says whether an editor that is not on the way to the target's is a departure: every stage was left, or the focus moved without one. */
  private hasLeftEditor(current: NativeFocusPlace): boolean {
    return (
      this.editorAcquired ||
      this.missingEditorObserved ||
      this.intermediateEditor !== undefined ||
      current.editor !== this.placeBefore.editor
    )
  }

  /** Says whether a named group that is not the target's is a departure: the target's was named before, or another one is named now. */
  private hasLeftGroup(current: NativeFocusPlace): boolean {
    return this.groupAcquired || current.group !== this.placeBefore.group
  }
}

/**
 * Tells whether the native focus is still where a navigation of {@link RepositoryReader} left or put it; later input of the learner retires it for good, while changes the editor or the reader itself makes are followed.
 * Made by {@link RepositoryReader.retainNativeFocus}, which hands it every native focus notification.
 * @example
 * const receipt = new NativeFocusReceipt(window)
 * receipt.observe('active-editor')
 * receipt.isRetained() // => false once the learner chose another editor
 */
export class NativeFocusReceipt {
  /** The place the focus must keep; undefined until a target is acquired. */
  private retained?: NativeFocusPlace
  private changed = false
  private readonly acquisition?: FocusAcquisition
  /** The target was acquired under the editor's stale name of another group (row 660). */
  private staleNameAccepted = false
  private groupSelectionAccepted = false
  private selectedEditorRetained?: () => boolean

  /**
   * @param window - What the receipt reads of the window.
   * @param target - The requested citation whose native activation may be observed in stages; without one the present place is retained.
   * @param acceptGroupSelection - Admits once the own quiet Wiki selection and disappearance of its unchanged same-group text editor.
   */
  constructor(
    private readonly window: NativeFocusWindow,
    private readonly target?: RepositoryFocusTarget,
    private readonly acceptGroupSelection?: () => boolean,
  ) {
    const place = window.place()
    if (target) this.acquisition = new FocusAcquisition(target, place)
    else this.retained = place
  }

  /**
   * Takes in the present focus after a native notification.
   * @param event - The activation of a text editor or a selection change; left out for a change of the tabs or groups, and for a check without one.
   * @example receipt.observe({ textEditor, kind: vscode.TextEditorSelectionChangeKind.Mouse })
   */
  observe(event?: 'active-editor' | SelectionChange): void {
    // Freeze text-tab ownership on the first observation, before a quiet reveal can hide its editor.
    if (this.acceptGroupSelection)
      this.selectedEditorRetained ??= this.window.retainSelectedTextEditor()
    const current = this.window.place(),
      activeEditor = this.window.activeTextEditor()
    // Explicit learner selection never proves ownership, even when it happens to match the requested range.
    if (
      isLearnersSelectionIn(
        typeof event === 'object' ? event : undefined,
        activeEditor,
      )
    )
      this.changed = true
    if (this.retained)
      this.follow(this.retained, current, Boolean(activeEditor))
    else this.acquire(current, Boolean(activeEditor), event === 'active-editor')
  }

  /** Says whether the focus never left the place it was retained at, or acquired. @example receipt.isRetained() // => false while the citation is not acquired yet */
  isRetained(): boolean {
    return this.retained !== undefined && !this.changed
  }

  /** Retains the target's place once its activation is complete. */
  private acquire(
    current: NativeFocusPlace,
    hasTextEditor: boolean,
    isActivation: boolean,
  ): void {
    const observed = this.acquisition?.observe(
      current,
      hasTextEditor,
      isActivation,
    )
    if (observed?.isDeparted) this.changed = true
    if (!observed?.isAcquired) return
    this.retained = current
    this.staleNameAccepted = Boolean(this.target?.namesStaleGroup?.())
  }

  /** Compares the present focus with the retained one, after following the changes that are no input of the learner's. */
  private follow(
    retained: NativeFocusPlace,
    current: NativeFocusPlace,
    hasTextEditor: boolean,
  ): void {
    const selected = this.followOwnGroupSelection(
      retained,
      current,
      hasTextEditor,
    )
    // A late return to this Wiki's group beside the untouched text editor is no newer input (row 444); earlier departures stay sticky.
    const returned = adoptWikiGroupReturn(
      selected,
      current,
      this.window.isWikiSelectedBesideTextEditor(),
    )
    // The reader's own quiet copy show for an agent's read changes only the named group: the copy's or, in Cursor, its chat part's (row 696).
    const shown = adoptOwnQuietCopyShow(
      returned,
      current,
      this.window.isOwnQuietCopyShowPlace(),
    )
    // The editor naming the acquired target's own group late, once, after the receipt took its stale name of another group (Cursor names its chat part's group until its tab model is rebuilt), is no newer input either (row 660).
    ;({ retained: this.retained, staleNameAccepted: this.staleNameAccepted } =
      adoptLateNameOfAcquiredGroup(
        shown,
        current,
        this.target,
        this.staleNameAccepted,
      ))
    this.changed ||=
      current.editor !== this.retained?.editor ||
      current.group !== this.retained?.group
  }

  /** Follows the reader's own quiet selection of its Wiki, once, and the disappearance of the text editor it covers in the same group. */
  private followOwnGroupSelection(
    retained: NativeFocusPlace,
    current: NativeFocusPlace,
    hasTextEditor: boolean,
  ): NativeFocusPlace {
    let followed = retained
    // A quiet reveal selects its tab before the native editor-loss event; earlier departures remain sticky.
    if (
      current.group !== retained.group &&
      !this.groupSelectionAccepted &&
      this.acceptGroupSelection?.()
    ) {
      followed = { ...retained, group: current.group }
      this.groupSelectionAccepted = true
    }
    // Only the unchanged selected text tab behind this same-group Wiki can explain its own editor disappearance.
    if (
      this.groupSelectionAccepted &&
      !hasTextEditor &&
      this.selectedEditorRetained?.()
    )
      followed = { ...followed, editor: current.editor }
    return followed
  }
}
