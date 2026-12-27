import { randomUUID } from 'node:crypto'

import * as vscode from 'vscode'

import type { RecordedStudyGroups } from '../applicationGroupMarkerSchemas'
import { APPLICATION_GROUP_MARKER_KEY } from '../constants'
import { editorLayoutGroupCount } from '../utils/editorLayoutGroupCount'
import { focusEditorGroupCommand } from '../utils/focusEditorGroupCommand'
import { isApplicationGroupMarkerProven } from '../utils/isApplicationGroupMarkerProven'
import { parseRecordedStudyGroups } from '../utils/parseRecordedStudyGroups'
import {
  type RecordedLeftoverGroup,
  recordedLeftoverGroups,
} from '../utils/recordedLeftoverGroups'
import { sanitizeCause } from '../utils/sanitizeCause'
import {
  type ApplicationGroupMarkerToWrite,
  toApplicationGroupMarker,
} from '../utils/toApplicationGroupMarker'

import type { LeftoverGroupsHost } from './leftoverGroupsHost'
import type { LeftoverProofKeyboard } from './support'

/** An earlier window's record, or what is left of it after a close: its layout is then the editor's own answer. */
type RecordedGrid = Omit<RecordedStudyGroups, 'layout'> & { layout: unknown }

/** The learner's text editor that had the keyboard before a proof of the groups an earlier window recorded, with the columns of the groups the editor may name while the keyboard is still where the first proof left it: that proof's group, and the group named before it, which the editor can go on naming (Cursor names its chat part's group over a file of the main editor, Cycle 0046 row 712), and the first proof's group as it stood at the proof's start: its column, how many groups the editor named, and the tab of any kind in front of it (`none` for a group without a tab), which its focus command shows; read by {@link LeftoverGroups.keyboardOwnerBeforeLeftoverProof}, and asked by {@link LeftoverGroups.movedKeyboardSinceLeftoverProof} and {@link LeftoverGroups.showsAnotherLeftoverFront} (Cycle 0047 rows 44, 99 and 128). */
type LeftoverProofKeyboardOwner = {
  editor: vscode.TextEditor
  proofColumns: ReadonlySet<number>
  /** The first proof's group as it stood at the proof's start: its column, how many groups the editor named then, and the tab in front of it named by its input (a text tab there is the earlier session's restored captured source; `none` for a group without a tab); `undefined` without a first proof. */
  leftoverFront?: { column: number; groupCount: number; tab: string }
}

/**
 * Records which editor groups Codebook created, so that the window after a reload can tell them from the learner's, and closes the empty ones an earlier window left.
 *
 * {@link StudyWorkspace} calls it when a window starts, before a preparation or an output terminal takes a column, and whenever a created group comes or goes. It alone writes the record.
 *
 * @example
 * private readonly leftoverGroups = new LeftoverGroups(createLeftoverGroupsHost(this))
 */
export class LeftoverGroups {
  constructor(private readonly host: LeftoverGroupsHost) {}

  /** Names this reader in the Application group record it writes; at a cold entry, only a record another reader wrote (the window before a reload) can prove a leftover group, since this reader still knows its own. */
  readonly applicationGroupMarkerWriter = randomUUID()
  /** The identities of the groups the Application group record of this reader names: the group {@link ApplicationEditorGroup.reserveApplicationGroup} claimed, and the Study Context's created group once a confirmed layout holds it ({@link recordStudyGroups}, finding 599). A group stays recorded while it stands, whichever Codebook pane it holds (a Living book Open gives the MCP-first Application's group to the Study Context, finding 596), and leaves the record once Codebook retires or removes it. Empty while this reader keeps no record. */
  recordedStudyGroups: readonly symbol[] = []

  /**
   * Writes the record of groups Codebook created at a grid the editor just answered; called by {@link OutputTerminalColumn.noteOutputColumn} and {@link OutputTerminalColumn.followGridWithRecord}, whose grids no {@link StudyWorkspace.layoutReceipt} describes. A group that is gone is left out.
   * @param identities - The groups to name.
   * @param layout - The main editor's grid.
   * @param groupCount - Its group count.
   * @example this.recordGroupsAt([outputColumn], layout, 2) // => { version: 1, column: 1, groupCount: 2, … }
   */
  recordGroupsAt(
    identities: readonly symbol[],
    layout: unknown,
    groupCount: number,
  ): void {
    const standing = identities.flatMap((identity) => {
      const column = this.host.findTabGroupByIdentity(identity)?.viewColumn
      return column === undefined ? [] : [{ identity, column }]
    })
    if (!standing.length) return
    this.recordedStudyGroups = standing.map(({ identity }) => identity)
    // The record never rejects and is not awaited, so its caller keeps its timing.
    void this.writeApplicationGroupMarker(
      toApplicationGroupMarker(
        this.applicationGroupMarkerWriter,
        standing.map(({ column }) => column),
        groupCount,
        layout,
      ),
    )
  }

  /**
   * Keeps, in the workspace state, the proof that this window claimed and locked its Application group at column 1; {@link ApplicationEditorGroup.reserveApplicationGroup} calls it once {@link StudyWorkspace.rememberPreparedApplication} confirmed the group's layout, so the next window after Developer: Reload Window can retire that group's empty leftover ({@link retireLeftoverApplicationGroup}). From then on the record follows each layout Codebook confirms ({@link recordStudyGroups}).
   * @param identity - The claimed group's identity, recorded in {@link recordedStudyGroups} so the record goes with that group and with no other ({@link StudyWorkspace.retireEmptyOwnedGroup}, {@link forgetRecordOfRemovedApplicationGroup}).
   * @example this.rememberApplicationGroupMarker(identity) // => { version: 1, column: 1, groupCount: 2, … } beside one learner group
   */
  rememberApplicationGroupMarker(identity: symbol): void {
    this.recordedStudyGroups = [
      identity,
      ...this.recordedStudyGroups.filter((recorded) => recorded !== identity),
    ]
    this.recordStudyGroups()
  }

  /**
   * Writes the record of the groups Codebook created that a reload would leave empty, at the main layout it confirmed last ({@link StudyWorkspace.layoutReceipt}): every group the record names that stands in that layout, the Study Context's created group and the created Source group, each by its column there, with that layout's group count and the layout itself (finding 599). {@link StudyWorkspace.layoutReceipt} calls it for every confirmed layout, {@link rememberApplicationGroupMarker} once a reservation claims the Application's group and {@link StudyWorkspace.rememberCreatedContextGroup} once the Context's created group is known.
   * A confirmed layout that holds a group Codebook created writes the record, with or without a reservation; one in which none stands removes this reader's record, so the record never outlives the groups it names, and writes nothing for a reader without one. A layout the learner changed without a confirmation is written by {@link OutputTerminalColumn.followGridWithRecord}, for the same groups.
   * @example this.recordStudyGroups() // => { version: 2, columns: [2, 3], groupCount: 3, … } once a Study Open beside one learner group created the Source and Context groups
   */
  recordStudyGroups(): void {
    const receipt = this.host.layoutReceipt
    // Only a confirmed layout is recorded.
    if (!receipt) return
    const named = receipt.groups.flatMap(({ group, column }) => {
      const identity = this.recordableStudyGroup(group)
      return identity ? [{ identity, column }] : []
    })
    const layout: unknown = JSON.parse(receipt.signature),
      groupCount = editorLayoutGroupCount(layout)
    // No group Codebook created stands in this layout: a record of this reader's goes with its groups, and a reader without one writes nothing, so an earlier window's record stays for this window's cold entry.
    if (!named.length || groupCount === undefined) {
      if (this.recordedStudyGroups.length)
        void this.clearApplicationGroupMarker()
      return
    }
    this.recordedStudyGroups = named.map(({ identity }) => identity)
    // The record never rejects and is not awaited, so the confirmation keeps its timing.
    void this.writeApplicationGroupMarker(
      toApplicationGroupMarker(
        this.applicationGroupMarkerWriter,
        named.map(({ column }) => column),
        groupCount,
        layout,
      ),
    )
  }

  /**
   * Names a group of a confirmed layout that the Application group record keeps; asked by {@link recordStudyGroups} for each group of that layout.
   * @param group - A group of the confirmed layout.
   * @returns
   * - The group's identity for a group the record already names, the Study Context's created group ({@link StudyWorkspace.isCreatedContextGroup}) or the created Source group ({@link StudyWorkspace.sourceDerivedGroup})
   * - `undefined` for every other group, a learner's group above all
   * @example this.recordableStudyGroup(contextGroup) // => the identity of the Context's created group
   */
  private recordableStudyGroup(group: vscode.TabGroup): symbol | undefined {
    const identity = this.host.editorGroupIdentities.get(group)
    return identity &&
      (this.recordedStudyGroups.includes(identity) ||
        identity === this.host.sourceDerivedGroup?.identity ||
        this.host.isCreatedContextGroup(group))
      ? identity
      : undefined
  }

  /**
   * Forgets the Application group proof once Codebook itself retired or released that group (Close, Return's retirement, another teardown, or {@link retireLeftoverApplicationGroup}), so a later empty group at column 1 is never taken for Codebook's own.
   * @example await this.clearApplicationGroupMarker()
   */
  async clearApplicationGroupMarker(): Promise<void> {
    this.recordedStudyGroups = []
    await this.writeApplicationGroupMarker(undefined)
  }

  /**
   * Takes one group Codebook retired out of the record; {@link StudyWorkspace.retireEmptyOwnedGroup} calls it for a group the record names. The record itself is removed until the next layout Codebook confirms writes the groups that remain ({@link recordStudyGroups}), so it never names a group that is gone (findings 595, 596 and 599).
   * @param identity - The retired group's identity.
   * @example await this.forgetRecordedGroup(contextGroupIdentity) // the Application's group stays recorded for the next confirmed layout
   */
  async forgetRecordedGroup(identity: symbol): Promise<void> {
    this.recordedStudyGroups = this.recordedStudyGroups.filter(
      (recorded) => recorded !== identity,
    )
    await this.writeApplicationGroupMarker(undefined)
  }

  /**
   * Forgets the Application group record once the group it describes is gone from this window; {@link StudyWorkspace.close} calls it after its panes and the groups they left are gone, because the group a Living book Open gave the Study Context leaves with the Context's last tab and no App owner is left for {@link StudyWorkspace.releaseApplicationGroup} to retire it (finding 596), and {@link StudyWorkspace.retireFailedApplicationPreparation} calls it once a failed preparation's pane left, because the editor can remove the claimed group with that pane's tab (finding 598).
   * A group that still stands keeps its record, so the window after a reload can still retire that group's empty leftover on proof.
   * @example this.forgetRecordOfRemovedApplicationGroup() // forgets the record once the editor removed the group the Context's tab left empty
   */
  forgetRecordOfRemovedApplicationGroup(): void {
    const standing = new Set(
      vscode.window.tabGroups.all.map((group) =>
        this.host.editorGroupIdentities.get(group),
      ),
    )
    // No record of this reader's, or each of its groups still stands: the record stays as it is.
    if (this.recordedStudyGroups.every((recorded) => standing.has(recorded)))
      return
    // The removal never rejects and is not awaited, like the other record writes of Close.
    void this.clearApplicationGroupMarker()
  }

  /**
   * Writes or removes the Application group record for {@link recordStudyGroups}, {@link clearApplicationGroupMarker} and {@link forgetRecordedGroup}. The record only lets a later window recover after a reload, so a storage failure costs that recovery and never fails the Return or Close that writes it.
   * @param marker - The record to keep ({@link toApplicationGroupMarker}), its layout the native reply Codebook confirmed; or `undefined` to remove it.
   * @example await this.writeApplicationGroupMarker(undefined)
   */
  private async writeApplicationGroupMarker(
    marker: ApplicationGroupMarkerToWrite | undefined,
  ): Promise<void> {
    await this.host.context.workspaceState
      .update(APPLICATION_GROUP_MARKER_KEY, marker)
      .then(undefined, () => undefined)
  }

  /**
   * Closes the empty groups an earlier window of this workspace created and recorded, as soon as this window starts: after a restart no pane comes back, and the Application's locked column stayed empty until the learner opened a Study, a third of the window wide. Called by the constructor, for the reader the extension's `activate` makes (`closesLeftoversAtStart`).
   * It proves each group as every later entry does ({@link isApplicationGroupMarkerProven}) but runs no focus command, so the keyboard stays where the learner has it: `tabGroups.close` closes an empty group whatever its lock, and the editor moves the focus only when it was in that group or nowhere (VS Code 1.151.1 and Cursor 3.36.4, `doRemoveEmptyGroup`). What it cannot prove so stays, unsaid, for the next entry ({@link retireLeftoverApplicationGroup}).
   * @returns Once the groups are gone, or at once when nothing is recorded; never rejects.
   * @example void this.retireLeftoversAtStart() // => [empty, dw] becomes [dw]
   */
  async retireLeftoversAtStart(): Promise<void> {
    const record = this.host.controls.closesLeftoversAtStart
      ? this.earlierWindowsRecord()
      : undefined
    if (!record) return
    await this.host
      .withLayout(undefined, (_lifetime, assertCurrent) =>
        this.host.whilePlacing(() =>
          this.closeRecordedEmptyGroups(record, (): void => {
            assertCurrent()
            // An entry or a run that began meanwhile proves the leftovers itself.
            if (this.host.opened || this.host.applicationGroup)
              throw new Error(
                'Codebook opened before the leftovers were closed.',
              )
          }),
        ),
      )
      .catch((error: unknown) =>
        this.host.diagnostics?.log({
          surface: 'layout:leftover-at-start',
          cause: sanitizeCause(error, this.host.privateRoots()),
        }),
      )
  }

  /**
   * Reads the record an earlier window of this workspace left of the groups it created; asked by {@link retireLeftoversAtStart} and {@link retireLeftoverApplicationGroup}.
   * @returns The record; `undefined` without one, for this reader's own (its groups are still known to it), and for an open reader, whose cold entry tried the proof already.
   * @example this.earlierWindowsRecord()?.columns // => [1]
   */
  private earlierWindowsRecord(): RecordedStudyGroups | undefined {
    const record = parseRecordedStudyGroups(
      this.host.context.workspaceState.get<unknown>(
        APPLICATION_GROUP_MARKER_KEY,
      ),
    )
    return !record ||
      record.writer === this.applicationGroupMarkerWriter ||
      this.host.opened
      ? undefined
      : record
  }

  /**
   * Finds the groups an earlier window left at the columns it recorded; asked by {@link retireLeftoverApplicationGroup} and {@link OutputTerminalColumn.reachesOutputColumnWithoutFocus}.
   * @returns The groups, from the last column to the first; empty without a record.
   * @example this.leftoversOfEarlierWindow().length // => 1 after a restart with a run's output at the left
   */
  leftoversOfEarlierWindow(): RecordedLeftoverGroup[] {
    const record = this.earlierWindowsRecord()
    return record
      ? recordedLeftoverGroups(
          record.columns,
          vscode.window.tabGroups.all,
          new Set(this.host.leftoverTabs()),
        )
      : []
  }

  /**
   * Closes the recorded groups that are empty, from the first column to the last, and keeps the record for those that are not; the body of {@link retireLeftoversAtStart}.
   * The first column goes first because the Application's has the lock: where every group is a leftover, the one the editor must keep is then the source's, which has none. A leftover that is the window's only group loses its lock instead: with it, VS Code opens the learner's next file in a column beside the empty one.
   * @param record - The earlier window's record.
   * @param assertCurrent - Throws once this reader closed or another entry owns the leftovers.
   * @throws What `assertCurrent` throws, and an editor's refusal of a close; the record then goes with the groups that are gone.
   * @example await this.closeRecordedEmptyGroups({ writer, columns: [1, 2], groupCount: 2, layout }, assertCurrent) // closes column 1
   */
  private async closeRecordedEmptyGroups(
    record: RecordedStudyGroups,
    assertCurrent: () => void,
  ): Promise<void> {
    let grid: RecordedGrid | undefined = record,
      hasChanged = false
    try {
      while (grid) {
        const column = this.recordedEmptyColumn(grid)
        if (column === undefined || !(await this.isLeftoverAt(grid, column)))
          break
        assertCurrent()
        hasChanged = true
        grid = await this.closeRecordedColumn(grid, column)
      }
      if (grid && (await this.isLoneLeftover(grid))) {
        assertCurrent()
        hasChanged = true
        grid = undefined
        await this.host.executeEditorCommand(
          'workbench.action.unlockEditorGroup',
        )
      }
    } finally {
      // The record describes a grid that is gone: it goes on for the groups that hold a tab, or goes.
      if (hasChanged)
        await this.writeApplicationGroupMarker(
          grid?.columns.length
            ? toApplicationGroupMarker(
                grid.writer,
                grid.columns,
                grid.groupCount,
                grid.layout,
              )
            : undefined,
        )
    }
  }

  /**
   * Names the first recorded column without a tab; asked by {@link closeRecordedEmptyGroups} before each close.
   * @param grid - The record, or what is left of it after a close.
   * @returns The column; `undefined` when each recorded group holds a tab, and for the window's only group, which no close removes.
   * @example this.recordedEmptyColumn({ writer, columns: [1, 2], groupCount: 2, layout }) // => 1
   */
  private recordedEmptyColumn(grid: RecordedGrid): number | undefined {
    if (grid.groupCount < 2) return undefined
    return grid.columns
      .toSorted((left, right) => left - right)
      .find(
        (column) =>
          vscode.window.tabGroups.all.find(
            (group) => group.viewColumn === column,
          )?.tabs.length === 0,
      )
  }

  /**
   * Says whether the window's only group is a proven leftover whose lock Codebook may take off; asked by {@link closeRecordedEmptyGroups} once no other column is left to close.
   * The unlock command acts on the group the editor names active, which is that one only where the main editor is the only editor part: in Cursor it could reach the Agent chat's, and Cursor opens a file in a locked only group anyway (3.30.14).
   * @param grid - The record, or what is left of it after a close.
   * @returns `true` for such a group; `false` in Cursor, beside other groups, and for one with a tab.
   * @example await this.isLoneLeftover({ writer, columns: [1], groupCount: 1, layout }) // => true in VS Code
   */
  private async isLoneLeftover(grid: RecordedGrid): Promise<boolean> {
    return (
      grid.groupCount === 1 &&
      grid.columns.includes(1) &&
      this.host.isOnlyEditorPart(1) &&
      (await this.isLeftoverAt(grid, 1))
    )
  }

  /**
   * Proves a recorded column without any command that moves the keyboard; asked by {@link closeRecordedEmptyGroups} right before it closes the column.
   * The layout read answers for the editor part that has the focus, so the editor may list no group beyond the record's but chats: VS Code's floating window of files then proves nothing. Cursor answers for the part that is no chat (`activeNonChatPart`, 3.36.4).
   * @param grid - The grid the column must stand in.
   * @param column - The column.
   * @returns `true` for a group without a tab at that column of exactly that grid.
   * @example await this.isLeftoverAt(record, 1) // => false once the learner resized the columns
   */
  private async isLeftoverAt(
    grid: RecordedGrid,
    column: number,
  ): Promise<boolean> {
    const layout = await this.host.readEditorLayout()
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    return (
      group !== undefined &&
      isApplicationGroupMarkerProven({ ...grid, column }, group, layout) &&
      this.host.listsOnlyMainGroups(grid.groupCount)
    )
  }

  /**
   * Closes one proven column and reads what is left of the record; the step of {@link closeRecordedEmptyGroups}.
   * @param grid - The grid the column stands in.
   * @param column - The proven column.
   * @returns The record of the grid the close left, its later columns one lower; `undefined` when the editor's answer is not that grid.
   * @throws When the editor refuses the close or never reports it ({@link StudyWorkspace.closeLeftoverAsIssuedRemoval}).
   * @example await this.closeRecordedColumn({ writer, columns: [1, 3], groupCount: 3, layout }, 1) // => { writer, columns: [2], groupCount: 2, layout: … }
   */
  private async closeRecordedColumn(
    grid: RecordedGrid,
    column: number,
  ): Promise<RecordedGrid | undefined> {
    const { all } = vscode.window.tabGroups
    const group = all.find((candidate) => candidate.viewColumn === column)
    if (!group) return undefined
    await this.host.closeLeftoverAsIssuedRemoval(group, all.length, undefined)
    const layout = await this.host.readEditorLayout()
    const groupCount = grid.groupCount - 1
    if (editorLayoutGroupCount(layout) !== groupCount) return undefined
    return {
      writer: grid.writer,
      columns: grid.columns
        .filter((recorded) => recorded !== column)
        .map((recorded) => (recorded > column ? recorded - 1 : recorded)),
      groupCount,
      layout,
    }
  }

  /**
   * Retires the leftover groups an earlier window of this workspace created, recorded and left behind after Developer: Reload Window or a quit and relaunch of the editor, which restore the same grid (findings 590 and 599): the Application's group, the Study Context's created group and the created Source group the record names; {@link StudyWorkspace.closeLeftoverTabs} calls it in every cold path before any leftover tab closes, whose group an editor that removes emptied groups would take away from the recorded grid (rows 599 and 608), and {@link ApplicationEditorGroup.prepareApplicationGroup} before a closed reader's first Application allocation (row 609); so {@link StudyWorkspace.ensureApp} never places the Application in a proven leftover. An unproven leftover at column 1 can receive the pane of a cold Study select; the next reservation moves the pane into a group of its own ({@link StudyWorkspace.watchGroupLeftByApplication}, row 626). A group that holds only the earlier session's leftover tabs (its restored captured source, a dead pane) is retired with them. A proof whose focus command took the keyboard is reported; a caller that captures focus afterwards gives the chat its keyboard back first.
   * Only {@link isApplicationGroupMarkerProven} authorizes each retirement; without that proof no group is unlocked or closed, and the record is kept. A version-1 record of a 0.2.30 candidate names the Application's group alone and is proved as before ({@link parseRecordedStudyGroups}).
   * A retirement that throws after a proof's focus command took the keyboard returns no answer, so its callers' give-backs never run: the tab that had the keyboard (a chat of another editor part) gets it back here, inside the layout queue, before the error escapes, and the learner is told once that the groups were not closed ({@link CHAT_KEYBOARD_RETURNED_MESSAGES}' `refusedLeftoverProof`, Cycle 0046 OCR1-2). That happens only while the entry still owns the window ({@link StudyWorkspace.isLayoutEntryCurrent}): a cancelled, superseded or closed entry refused nothing, and a give-back would move the keyboard a newer entry, the Close or the learner holds (Cycle 0046 P2OCR1-1).
   * @param signal - The entry's cancellation.
   * @returns When a proof focused a leftover group and so took the keyboard, the cause the give-back of the tab that had it tells ({@link LeftoverProofKeyboard}): `leftoverProof` once a group was retired, `unprovenLeftoverProof` when the proof closed none (Cycle 0046 FX-D1-1); `undefined` when nothing was issued, and when every proof acted on the group the only editor part named as its active one ({@link retireProvenLeftoverGroups}).
   * @throws When the editor refuses a close, or the grid does not lose exactly that group.
   * @example const proofTookKeyboard = await this.retireLeftoverApplicationGroup(signal) // => 'unprovenLeftoverProof' beside Cursor's chat after the learner resized the grid
   */
  async retireLeftoverApplicationGroup(
    signal: AbortSignal | undefined,
  ): Promise<LeftoverProofKeyboard | undefined> {
    const record = this.earlierWindowsRecord()
    if (!record) return undefined
    this.host.noteLoneColumnOfRecord()
    const leftovers = this.leftoversOfEarlierWindow()
    // No leftover group at a recorded column, or one the editor cannot focus: no native effect is issued.
    if (!leftovers.length) return undefined
    // Read before a proof moves the keyboard, as each caller reads its own give-back.
    const giveKeyboardBack = this.host.retainForeignTabFocus(undefined)
    return this.host.withLayout(signal, async (_lifetime, assertCurrent) => {
      let proofTookKeyboard = false
      const stillCurrent = (): boolean =>
        this.host.isLayoutEntryCurrent(assertCurrent)
      try {
        return await this.retireProvenLeftoverGroups(
          record,
          leftovers,
          assertCurrent,
          signal,
          () => {
            proofTookKeyboard = true
          },
        )
      } catch (error) {
        // A proof that took the keyboard and then was refused: the chat gets the keyboard back before the refusal escapes. A cancelled, superseded or closed entry refused nothing, and the keyboard is the newer owner's (Cycle 0046 P2OCR1-1).
        if (proofTookKeyboard && stillCurrent())
          await giveKeyboardBack?.(
            true,
            stillCurrent,
            'refusedLeftoverProof',
          ).catch(() => false)
        throw error
      }
    })
  }

  /**
   * Retires, inside the layout queue, the leftover groups {@link retireLeftoverApplicationGroup} found at the columns of an earlier window's record, one after the other from the last column to the first ({@link StudyWorkspace.retireProvenLeftoverGroup}), and forgets the record once one of them is gone.
   * The first group is proved in the record's grid; each later one in the grid the removal before it left, as the editor answered it. A failed proof leaves that group and the ones after it. When the first proof fails (the learner resized or rearranged the grid since, or the empty group at the record's column is the learner's own), nothing changed but the keyboard its focus command took: the text editor of the main editor that had the keyboard gets it back at once ({@link returnKeyboardAfterUnprovenLeftover}, Cycle 0046 CR5-4), also when that proof throws after its focus command, before the refusal goes on, while the entry still owns the window ({@link StudyWorkspace.isLayoutEntryCurrent}, Cycle 0046 P2CR-1), unless the learner moved the keyboard elsewhere since that focus command ({@link movedKeyboardSinceLeftoverProof}, Cycle 0047 row 44), and the record stays, since a failed proof forgets nothing (finding 599, row 610), so a later cold entry proves it again and gives the keyboard back the same way.
   * A leftover is focused for its proof unless the main editor is the only editor part (every group in the grid the proof expects) and names that leftover as its active group: the layout read then answers for the main editor and the unlock acts on that group without the keyboard moving, and its removal gives no other group the keyboard either (VS Code 1.140.0 `workbench.desktop.main.js` 1106:115762 restores the focus only from inside the editor area; row 612).
   * @param record - The earlier window's record.
   * @param leftovers - The empty groups at its columns, from the last column to the first.
   * @param assertCurrent - The layout queue's check that this entry still owns native work ({@link StudyWorkspace.withLayout}).
   * @param signal - The entry's cancellation.
   * @param onKeyboardTaken - Called before each focus command a proof runs, so {@link retireLeftoverApplicationGroup} still knows that a proof took the keyboard when the retirement throws afterwards (Cycle 0046 OCR1-2).
   * @returns When a proof focused its group and so took the keyboard, the cause of the give-back it owes ({@link LeftoverProofKeyboard}): `leftoverProof` once a group was retired, `unprovenLeftoverProof` when the first proof failed and nothing was closed (Cycle 0046 FX-D1-1); `undefined` when none took the keyboard, and when a failed first proof gave a text editor its keyboard back or found that the learner had moved it since.
   * @throws When the editor refuses a close, the grid does not lose exactly that group, or the entry was cancelled, superseded or closed; the record is forgotten all the same once an earlier group of it is gone.
   * @example await this.retireProvenLeftoverGroups(record, recordedLeftoverGroups(record.columns, vscode.window.tabGroups.all, new Set(this.host.leftoverTabs())), assertCurrent, signal) // => undefined for the active leftover of VS Code's only editor part, which no focus command took the keyboard for
   */
  private async retireProvenLeftoverGroups(
    record: RecordedStudyGroups,
    leftovers: readonly RecordedLeftoverGroup[],
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
    onKeyboardTaken?: () => void,
  ): Promise<LeftoverProofKeyboard | undefined> {
    let grid: { groupCount: number; layout: unknown } = record,
      retired = false,
      tookKeyboard = false
    // Read before any proof moves the keyboard: the learner's text editor, which a failed first proof gives its keyboard back, and where the editor may name the keyboard until someone else moves it.
    const keyboardOwner = this.keyboardOwnerBeforeLeftoverProof(leftovers[0])
    try {
      // From the last recorded column to the first: a removal renumbers only the columns after it.
      for (const { column, focusCommand } of leftovers) {
        // Only a leftover the only editor part does not name as active yet is focused for its proof.
        const takesKeyboard = !(
          vscode.window.tabGroups.activeTabGroup.viewColumn === column &&
          vscode.window.tabGroups.all.length === grid.groupCount
        )
        if (takesKeyboard) {
          // A chat's replay that needs the learner's press for it stops here, with the keyboard where it was.
          this.host.assertKeyboardMayMove(signal)
          // Told before the focus command: a proof that throws after it moved the keyboard returns nothing.
          onKeyboardTaken?.()
        }
        tookKeyboard ||= takesKeyboard
        const left = await this.host.retireProvenLeftoverGroup(
          { column, groupCount: grid.groupCount, layout: grid.layout },
          takesKeyboard ? focusCommand : undefined,
          assertCurrent,
          signal,
        )
        if (!left) {
          // Awaited also where it returns at once (after a retirement, or without a focus command): that one microtask turn more changes nothing, since no report of the editor arrives inside a microtask turn and the same steps follow in the same order (Cycle 0047 row 45).
          tookKeyboard = await this.keyboardOwedAfterFailedLeftoverProof(
            retired,
            tookKeyboard,
            keyboardOwner,
          )
          break
        }
        grid = left
        retired = true
      }
    } catch (error) {
      // Awaited also where it returns at once, as above (Cycle 0047 row 45).
      await this.returnKeyboardAfterThrownLeftoverProof(
        retired,
        tookKeyboard,
        keyboardOwner,
        assertCurrent,
      )
      throw error
    } finally {
      // A retired leftover changed the grid the record describes, so the record goes, also when a later group is refused; without one it stays for a later proof.
      if (retired) await this.clearApplicationGroupMarker()
    }
    if (!tookKeyboard) return undefined
    // The give-back says whether the proof closed anything.
    return retired ? 'leftoverProof' : 'unprovenLeftoverProof'
  }

  /**
   * Reads, before the first proof of {@link retireProvenLeftoverGroups} moves the keyboard, the learner's text editor that has it and the columns of the groups the editor may name while the keyboard is still where that proof leaves it: the first proof's group and the group named now. {@link returnKeyboardAfterUnprovenLeftover} gives that editor its keyboard back only while {@link movedKeyboardSinceLeftoverProof} sees no move of the learner's since (Cycle 0047 row 44).
   * The tab in front of the first proof's group is read too, with the number of groups: the captured source the leftover shows there comes to the keyboard with the proof's focus command, and its text editor is no move of the learner's (Cycle 0047 row 99), while another tab the learner brings to that front is one, also where no active text editor reports it (Cycle 0047 row 128).
   * @param firstProof - The first leftover the proofs focus; `undefined` for none.
   * @returns The owner; `undefined` when no text editor has the keyboard (a chat of another editor part, whose give-back is its callers', {@link StudyWorkspace.retainForeignTabFocus}).
   * @example const keyboardOwner = this.keyboardOwnerBeforeLeftoverProof(leftovers[0]) // => { editor: notesEditor, proofColumns: Set { 2, 1 }, leftoverFront: { column: 1, groupCount: 2, tab: 'text:codebook-source://…/Captured-login-form.tsx' } } while the learner's notes in the second group have the keyboard
   */
  private keyboardOwnerBeforeLeftoverProof(
    firstProof: RecordedLeftoverGroup | undefined,
  ): LeftoverProofKeyboardOwner | undefined {
    const editor = this.host.activeTextEditorWithKeyboard()
    if (!editor) return undefined
    const proofColumns = new Set<number>([
      vscode.window.tabGroups.activeTabGroup.viewColumn,
    ])
    if (!firstProof) return { editor, proofColumns }
    proofColumns.add(firstProof.column)
    const front = vscode.window.tabGroups.all.find(
      (group) => group.viewColumn === firstProof.column,
    )?.activeTab
    return {
      editor,
      proofColumns,
      leftoverFront: {
        column: firstProof.column,
        groupCount: vscode.window.tabGroups.all.length,
        tab: front ? this.host.tabIdentity(front) : 'none',
      },
    }
  }

  /**
   * Gives the learner's text editor back the keyboard a failed proof took, when that proof was the first and so removed nothing; called by {@link retireProvenLeftoverGroups} once a proof failed without a throw (Cycle 0046 CR5-4).
   * @param retired - Whether an earlier proof retired a group: its removal changed the grid, and the callers' give-back answers for the keyboard then.
   * @param tookKeyboard - Whether a proof's focus command took the keyboard.
   * @param keyboardOwner - The text editor that had the keyboard before the first proof ({@link keyboardOwnerBeforeLeftoverProof}), `undefined` when none had it.
   * @returns Whether a give-back is still owed to the callers: `tookKeyboard` as it was after a retirement or without a focus command; `false` once {@link returnKeyboardAfterUnprovenLeftover} gave the text editor its keyboard back or found that the learner had moved it since (Cycle 0047 row 44).
   * @example tookKeyboard = await this.keyboardOwedAfterFailedLeftoverProof(false, true, keyboardOwner) // => false after workbench.action.focusSecondEditorGroup
   */
  private async keyboardOwedAfterFailedLeftoverProof(
    retired: boolean,
    tookKeyboard: boolean,
    keyboardOwner: LeftoverProofKeyboardOwner | undefined,
  ): Promise<boolean> {
    // Only the first proof's failure removed nothing: its focus command alone changed the window.
    if (retired || !tookKeyboard) return tookKeyboard
    return !(await this.returnKeyboardAfterUnprovenLeftover(keyboardOwner))
  }

  /**
   * Gives the learner's text editor back the keyboard a proof took when that proof threw after its focus command and was the first, so nothing was closed, before the refusal goes on; called by {@link retireProvenLeftoverGroups} when a proof throws (Cycle 0046 P2CR-1).
   * Only an entry that still owns the window gives it back ({@link StudyWorkspace.isLayoutEntryCurrent}): a cancelled, superseded or closed entry refused nothing, and the keyboard is the newer owner's (Cycle 0046 P2OCR1-1). A learner who moved the keyboard while the editor's answer to the close was pending keeps it where it went ({@link movedKeyboardSinceLeftoverProof}, Cycle 0047 row 44). A failed give-back is not reported: the proof's own error goes on.
   * @param retired - Whether an earlier proof retired a group.
   * @param tookKeyboard - Whether a proof's focus command took the keyboard.
   * @param keyboardOwner - The text editor that had the keyboard before the first proof ({@link keyboardOwnerBeforeLeftoverProof}), `undefined` when none had it.
   * @param assertCurrent - The layout queue's check that this entry still owns native work ({@link StudyWorkspace.withLayout}).
   * @example await this.returnKeyboardAfterThrownLeftoverProof(false, true, keyboardOwner, assertCurrent) // runs workbench.action.focusSecondEditorGroup after the editor refused the leftover's close
   */
  private async returnKeyboardAfterThrownLeftoverProof(
    retired: boolean,
    tookKeyboard: boolean,
    keyboardOwner: LeftoverProofKeyboardOwner | undefined,
    assertCurrent: () => void,
  ): Promise<void> {
    // A first proof that threw closed nothing either; a retirement or a cancelled entry owes the text editor nothing here.
    if (
      retired ||
      !tookKeyboard ||
      !this.host.isLayoutEntryCurrent(assertCurrent)
    )
      return
    await this.returnKeyboardAfterUnprovenLeftover(keyboardOwner).catch(
      () => false,
    )
  }

  /**
   * Gives a text editor of the main editor back the keyboard a leftover proof took, once the first proof failed or threw and so nothing but that focus changed; called by {@link keyboardOwedAfterFailedLeftoverProof} and {@link returnKeyboardAfterThrownLeftoverProof} for {@link retireProvenLeftoverGroups} (Cycle 0046 CR5-4, P2CR-1).
   * The group that showed the editor still stands at its column, since no group was removed, and its focus command gives its front editor the keyboard. A chat of another editor part is given nothing here: its callers' give-back ({@link StudyWorkspace.retainForeignTabFocus}) returns it, and a numbered focus command would open a new group in the main editor for that part's column. Nothing is given back either once the learner moved the keyboard since the proof's focus command, while the editor's answer to the leftover's close was pending (Cycle 0047 row 44): that is the learner's newer place, and nothing is owed any more.
   * @param keyboardOwner - The text editor that had the keyboard before the proof ({@link keyboardOwnerBeforeLeftoverProof}), `undefined` when none had it.
   * @returns `true` once the group's focus command ran, and when the learner moved the keyboard since the proof ({@link movedKeyboardSinceLeftoverProof}); `false` without such an editor, when its group no longer shows its document in front, and when the editor has no command for that group's column.
   * @example await this.returnKeyboardAfterUnprovenLeftover(keyboardOwner) // => true after workbench.action.focusSecondEditorGroup
   */
  private async returnKeyboardAfterUnprovenLeftover(
    keyboardOwner: LeftoverProofKeyboardOwner | undefined,
  ): Promise<boolean> {
    if (!keyboardOwner) return false
    // The learner's move since the proof's focus command is the learner's newer place: the keyboard stays there.
    if (this.movedKeyboardSinceLeftoverProof(keyboardOwner)) return true
    const { editor } = keyboardOwner,
      group = this.host.groupOfKeyboardEditor(editor),
      command = focusEditorGroupCommand(group.viewColumn)
    // Only the group that still shows that document in front gives it the keyboard.
    if (
      !command ||
      this.host.textTabUri(group.activeTab) !== editor.document.uri.toString()
    )
      return false
    await this.host.executeEditorCommand(command).then(
      () => undefined,
      () => undefined,
    )
    return true
  }

  /**
   * Says whether the learner moved the keyboard after a leftover proof took it from the learner's text editor, as the learner can while the editor's answer to the leftover's close is pending; asked by {@link returnKeyboardAfterUnprovenLeftover} before it gives the keyboard back (Cycle 0047 row 44).
   * Three reports show such a move: the first proof's group shows another tab in front than at the proof's start ({@link showsAnotherLeftoverFront}: a page that is no text editor, or a tab whose text editor the editor does not report, or reports late, as the active one, Cycle 0047 row 128), another text editor is the active one (a click into a file of another group, which the editor reports also where Cursor goes on naming its chat part's group, Cycle 0046 row 712, or a captured source the learner selected, also in a group the proof may name, Cycle 0047 row 99), or the editor names a group that the first proof did not focus and that it did not name before that proof (a click on a page of another group that is no text editor, or into another empty group). The captured source the first proof's group showed in front is no such move: it came to the keyboard with the proof's focus command. The editor reports no move to the terminal or a view, so such a move is not seen.
   * @param keyboardOwner - The text editor that had the keyboard before the proof, with the columns the editor may name while the keyboard is where the proof left it and the first proof's group as it stood then ({@link keyboardOwnerBeforeLeftoverProof}).
   * @returns `true` once such a move is seen; `false` while the keyboard is where the proof left it, and after the learner went back to that same text editor.
   * @example this.movedKeyboardSinceLeftoverProof(keyboardOwner) // => true after the learner clicked into auth.ts while the editor's answer to the leftover's close was pending
   */
  private movedKeyboardSinceLeftoverProof({
    editor,
    proofColumns,
    leftoverFront,
  }: LeftoverProofKeyboardOwner): boolean {
    // Another tab the learner brought to the front of the first proof's group is a move that no active text editor may report.
    if (leftoverFront && this.showsAnotherLeftoverFront(leftoverFront))
      return true
    const active = vscode.window.activeTextEditor
    // The captured source the focused leftover shows in front came with the proof's focus command; any other captured source the learner selected.
    const showsLeftoversFront =
      active !== undefined &&
      leftoverFront !== undefined &&
      !this.host.isLearnersEditor(active) &&
      active.viewColumn === leftoverFront.column &&
      this.host.textTabIdentity(active.document.uri) === leftoverFront.tab
    // Another text editor has the keyboard: one of the learner's files, or a captured source the learner selected.
    if (
      active &&
      !showsLeftoversFront &&
      (active.document.uri.toString() !== editor.document.uri.toString() ||
        active.viewColumn !== editor.viewColumn)
    )
      return true
    // A group the proof did not focus and the editor did not name before it is where the learner went.
    return !proofColumns.has(vscode.window.tabGroups.activeTabGroup.viewColumn)
  }

  /**
   * Says whether the learner brought another tab to the front of the first leftover proof's group since that proof's start; asked by {@link movedKeyboardSinceLeftoverProof} first, since the active text editor reports no such move for a page that is no text editor (a dead Codebook pane, another extension's page), and may still report the text editor in front before for a captured source the learner selected (Cycle 0047 row 128, CR2-1).
   * Tabs are compared by their input ({@link PreparationKeyboard.tabIdentity}): Cursor gives every tab a new object when a group changes. Only a tab that came by the learner's choice counts: one in front of a group that showed none, or one in front of the tab that stood there and still stands behind it. A tab that came to the front because that tab left the group was not chosen, and once a group came or went, the group at that column may be another one, which says nothing.
   * @param leftoverFront - The first proof's group as it stood at the proof's start ({@link keyboardOwnerBeforeLeftoverProof}).
   * @returns `true` for such a tab in front; `false` while the same tab, or no tab, is in front as at the start, after that tab left the group, and once the editor names another number of groups.
   * @example this.showsAnotherLeftoverFront({ column: 1, groupCount: 2, tab: 'text:codebook-source://…/Captured-login-form.tsx' }) // => true once the learner selected the dead Application pane behind it
   */
  private showsAnotherLeftoverFront({
    column,
    groupCount,
    tab,
  }: NonNullable<LeftoverProofKeyboardOwner['leftoverFront']>): boolean {
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    // Only while no group came or went is the group at that column the proof's.
    if (!group || vscode.window.tabGroups.all.length !== groupCount)
      return false
    const front = group.activeTab
      ? this.host.tabIdentity(group.activeTab)
      : 'none'
    if (front === tab) return false
    // A tab in front of a group that showed none, or in front of the one that still stands behind it, is the learner's choice.
    return (
      tab === 'none' ||
      group.tabs.some((candidate) => this.host.tabIdentity(candidate) === tab)
    )
  }

  /**
   * Finds the group at the marker's column when {@link isApplicationGroupMarkerProven} proves it is a leftover group Codebook created and recorded, empty but for the earlier session's own leftover tabs ({@link StudyWorkspace.leftoverTabs}); {@link StudyWorkspace.retireProvenLeftoverGroup} asks once that group has the keyboard, and again after the unlock, before the close.
   * @param marker - The group's recorded column, with the group count and layout of the grid it must stand in.
   * @returns The proven group, or `undefined` when the group at that column is missing or holds a tab other than such a leftover, or the layout read differs from the expected grid (also a read the chat part answered).
   * @example const group = await this.provenLeftoverGroup(marker)
   */
  async provenLeftoverGroup(
    marker: Parameters<typeof isApplicationGroupMarkerProven>[0],
  ): Promise<vscode.TabGroup | undefined> {
    const layout = await this.host.executeEditorCommand<unknown>(
      'vscode.getEditorLayout',
    )
    const group = vscode.window.tabGroups.all.find(
        (candidate) => candidate.viewColumn === marker.column,
      ),
      leftover = new Set(this.host.leftoverTabs())
    // The earlier session's own leftover tabs (its restored captured source) count for nothing: they leave with the group.
    return group &&
      isApplicationGroupMarkerProven(
        marker,
        {
          viewColumn: group.viewColumn,
          tabs: group.tabs.filter((tab) => !leftover.has(tab)),
        },
        layout,
      )
      ? group
      : undefined
  }
}
