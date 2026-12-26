import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  type LayoutIssue,
  layoutIssueForChat,
  layoutIssueForLearner,
  type LayoutPlace,
} from '../utils/describeLayoutIssue'

const BROWSER_REPLAY: LayoutPlace = {
  composition: 'browser-replay',
  hasApplication: true,
}

for (const [situation, issue, place, expected] of [
  [
    'a replay is opening',
    { kind: 'recorded-source-opening' },
    BROWSER_REPLAY,
    'The recorded source is opening.',
  ],
  [
    'the source tab of a test replay is closed or covered',
    { kind: 'recorded-source-hidden' },
    { composition: 'test-replay', hasApplication: true },
    'The recorded source is not shown. Use Focus source to show it again.',
  ],
  [
    'the recording could not be loaded',
    { kind: 'recording-failed', failure: 'Error: A saved frame is missing' },
    BROWSER_REPLAY,
    'The recording is not shown: it could not be loaded (A saved frame is missing). Open the recording again.',
  ],
  [
    'the source of a recording is still being shown',
    {
      kind: 'captured-source-hidden',
      standing: 'placing',
      view: 'recording',
    },
    BROWSER_REPLAY,
    'The source is still opening.',
  ],
  [
    'the source tab of a recording was closed',
    { kind: 'captured-source-hidden', standing: 'closed', view: 'recording' },
    BROWSER_REPLAY,
    'The tab of the captured source was closed. Use Reload saved recording in Playback details to show it again.',
  ],
  [
    'the replay was left with Return to Wiki',
    {
      kind: 'captured-source-hidden',
      standing: 'set-aside',
      view: 'recording',
    },
    BROWSER_REPLAY,
    'The replay stands behind the Repository Wiki. Use View recording in the Wiki, or Reload saved recording in Playback details, to bring it back.',
  ],
  [
    'an observation was left with Return to Wiki',
    { kind: 'captured-source-hidden', standing: 'set-aside', view: 'study' },
    { composition: 'study', hasApplication: true },
    'The Study stands behind the Repository Wiki. Use View observation in the Wiki to bring it back.',
  ],
  [
    'the source is not shown in a live run',
    { kind: 'captured-source-hidden', standing: 'not-shown', view: 'live' },
    { composition: 'live', hasApplication: true },
    'The source is not shown. Use Return to current pause to show it again.',
  ],
  [
    'the application of a browser replay was closed',
    {
      kind: 'captured-source-hidden',
      standing: 'not-shown',
      view: 'recording',
    },
    { composition: 'browser-replay', hasApplication: false },
    'The application is closed. Use Reload saved recording in Playback details to open it again.',
  ],
  [
    'the application of a test replay was closed',
    { kind: 'pane-out-of-column', pane: 'application' },
    { composition: 'test-replay', hasApplication: false },
    'The application is closed. Use Focus application to open it again.',
  ],
  [
    'the application of the Study was closed',
    { kind: 'pane-out-of-column', pane: 'application' },
    { composition: 'study', hasApplication: false },
    'The application is closed. Run "Codebook: Open Study Workspace" to open it again.',
  ],
  [
    'the source stands in another column',
    { kind: 'pane-out-of-column', pane: 'source' },
    BROWSER_REPLAY,
    'The source is not in its column. Run "Codebook: Arrange Study Workspace" to put it back.',
  ],
  [
    'the application of a replay stands on the right',
    { kind: 'pane-out-of-column', pane: 'application' },
    BROWSER_REPLAY,
    'The application is not in the left column. Click it, then run "View: Move Editor Group Left".',
  ],
  [
    'the application of the Study stands in another column',
    { kind: 'pane-out-of-column', pane: 'application' },
    { composition: 'study', hasApplication: true },
    'The application is not in its column. Run "Codebook: Arrange Study Workspace" to put it back.',
  ],
  [
    'no measured layout is of these panes',
    { kind: 'receipt-outdated' },
    BROWSER_REPLAY,
    'The panes are not arranged. Run "Codebook: Arrange Study Workspace" to arrange them.',
  ],
  [
    'the columns have other sizes',
    { kind: 'unconfirmed', changedPart: 'grid' },
    BROWSER_REPLAY,
    'The sizes of the columns changed since Codebook arranged them. Run "Codebook: Arrange Study Workspace" to arrange them again.',
  ],
  [
    'a column was added',
    { kind: 'unconfirmed', changedPart: 'groups' },
    BROWSER_REPLAY,
    'A column was opened, closed or replaced since Codebook arranged the panes. Run "Codebook: Arrange Study Workspace" to arrange them again.',
  ],
  [
    'an earlier request left the panes unarranged',
    { kind: 'unconfirmed', changedPart: undefined },
    BROWSER_REPLAY,
    'The panes are not arranged. Run "Codebook: Arrange Study Workspace" to arrange them.',
  ],
] satisfies readonly (readonly [string, LayoutIssue, LayoutPlace, string])[])
  // protects=what a learner reads at the top of the Learning summary; fails_when=the line speaks of receipts, destinations or native panes, or names a control that does not put this state right.
  test(`when ${situation}, the learner reads what is off and what puts it right`, () => {
    // Act
    const sentence = layoutIssueForLearner(issue, place)

    // Assert
    assert.equal(sentence, expected)
  })

for (const [issue, expected] of [
  [
    { kind: 'pane-out-of-column', pane: 'source' },
    'The application or source pane is no longer in its Study destination. Focus the existing Study or Application pane, then restore its layout. Opening Repository Wiki does not repair Study.',
  ],
  [
    { kind: 'receipt-outdated' },
    'The native editor layout receipt no longer matches the Study panes. Focus the existing Study or Application pane, then restore its layout. Opening Repository Wiki does not repair Study.',
  ],
  [
    { kind: 'recorded-source-hidden' },
    'The recorded source of the test replay is not shown in its pane. Use Focus source to show it again.',
  ],
] satisfies readonly (readonly [LayoutIssue, string])[])
  // protects=the detail a chat works with (`codebook_status`, `codebook_presentation`); fails_when=the learner's shorter sentence replaces it there.
  test(`a chat still reads the detail of a layout that is off (${issue.kind})`, () => {
    // Act
    const sentence = layoutIssueForChat(issue)

    // Assert
    assert.equal(sentence, expected)
  })
