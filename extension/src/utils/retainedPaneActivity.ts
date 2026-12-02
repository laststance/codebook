/** What one pane reports once the editor told it of a newly active group, and how many changes of its active state it had reported when a placement guard took that group's change. */
export type SettledPaneActivity = { active: boolean; reports: number }

/**
 * Names the active state a placement guard compares a pane's with; called by {@link StudyWorkspace.retainPresentationPlacement}'s guard each time it asserts, for the Application and for the Study pane.
 * An editor names a newly active group before its panes report their own active states (Cursor 3.32.24, Issue 398 Task 4). A guard that took that group's change for no change of the learner's goes on comparing the state the pane reported before, until the pane reports a change of it once; from then on only the state it was to report counts, so a later click of the learner's is seen.
 * @param armed - What the pane reported when the guard armed, or when the guard took the group's change.
 * @param settled - What the pane reports once the editor told it; `undefined` while the guard took no such change.
 * @param reports - How many changes of its active state the pane has reported by now ({@link StudyWorkspace.paneViewStateReports}).
 * @returns The state the pane must report for the guard to pass; `undefined` without a pane.
 * @example
 * retainedPaneActivity(false, { active: true, reports: 4 }, 4) // => false: the Application has not reported since its group's change
 * retainedPaneActivity(false, { active: true, reports: 4 }, 5) // => true
 */
export function retainedPaneActivity(
  armed: boolean | undefined,
  settled: SettledPaneActivity | undefined,
  reports: number,
): boolean | undefined {
  return settled && reports !== settled.reports ? settled.active : armed
}
