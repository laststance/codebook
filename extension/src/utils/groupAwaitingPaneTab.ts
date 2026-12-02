/**
 * Names the group a new pane's tab is still on its way to: an editor asked for a pane in a column that has no group yet adds that column's group and reports it, empty, before the pane's tab in it (VS Code 1.148.0, Issue 398 attempt a11), as for the Application of a saved Living book layout in a window with one group. {@link StudyWorkspace.ensureApp}'s registration check asks for each change while no group shows the Application's tab, so that report is not taken for a group the learner opened (Cycle 0158 review, pass 2).
 * @param addedGroups - The groups whose columns had no group when the pane was created.
 * @param requestedColumn - The column the pane was created for.
 * @returns The one added group when it stands at the requested column and holds no tab; `undefined` for no added group, for two or more, and for one at another column or with a tab.
 * @example
 * groupAwaitingPaneTab([{ viewColumn: 2, tabs: [] }], 2) // => the added group: the Application's tab comes next
 * groupAwaitingPaneTab([{ viewColumn: 2, tabs: [] }], 1) // => undefined: the editor added a group the pane did not ask for
 */
export function groupAwaitingPaneTab<
  Group extends {
    readonly viewColumn: number
    readonly tabs: readonly unknown[]
  },
>(addedGroups: readonly Group[], requestedColumn: number): Group | undefined {
  const [added, ...others] = addedGroups
  // Only the one group the pane's own column brought, still without a tab, stands for the pane's.
  return added &&
    !others.length &&
    added.viewColumn === requestedColumn &&
    !added.tabs.length
    ? added
    : undefined
}
