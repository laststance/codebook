/**
 * Says whether a pane still reports the active state a placement guard compares it with; called by {@link StudyWorkspace.retainPresentationPlacement}'s guard each time it asserts, for the Application and for the Study pane.
 * An editor names a newly active group before its panes report their own active states. A guard that took that group's change for no change of the learner's therefore accepts both: the state the pane reported then, and the one it reports once the editor told it (Cursor 3.32.24, Issue 398 Task 4).
 * @param current - What the pane reports now; `undefined` without a pane.
 * @param armed - What it reported when the guard armed, or when the guard took another own pane's report.
 * @param settled - What it reports once the editor told it of the own pane whose report the guard took; `undefined` while the guard took none.
 * @returns `true` when the pane reports one of the two; `false` for any other report.
 * @example
 * isPaneActivityRetained(true, false, true) // => true: the Application's own report came after its group's
 * isPaneActivityRetained(true, false, undefined) // => false: the learner clicked into the pane
 */
export function isPaneActivityRetained(
  current: boolean | undefined,
  armed: boolean | undefined,
  settled: boolean | undefined,
): boolean {
  return current === armed || (settled !== undefined && current === settled)
}
