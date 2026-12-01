import type { SettledPaneActivity } from './retainedPaneActivity'

/** {@link SettledPaneActivity} of both owned panes, by the name their view-state listener counts under. */
export type SettledPaneActivities = Record<
  'Application' | 'Study',
  SettledPaneActivity
>

/**
 * Names what the Application and the Study pane report once the editor told them that one of them is the active pane; called by {@link PresentationGuards.adoptOwnPaneFocusReport} when a placement guard takes such a group's change for no change of the learner's.
 * @param isApplication - Whether the Application is the pane the newly active group shows; the Study pane otherwise.
 * @param reports - How many view-state reports each pane has sent by now.
 * @returns The active state each pane will report, with its count of reports at this moment.
 * @example settledPaneActivities(true, { Application: 4, Study: 7 }) // => { Application: { active: true, reports: 4 }, Study: { active: false, reports: 7 } }
 */
export function settledPaneActivities(
  isApplication: boolean,
  reports: Readonly<Record<'Application' | 'Study', number>>,
): SettledPaneActivities {
  return {
    Application: { active: isApplication, reports: reports.Application },
    Study: { active: !isApplication, reports: reports.Study },
  }
}
