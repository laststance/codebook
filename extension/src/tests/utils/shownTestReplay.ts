import assert from 'node:assert/strict'

import type { StudyViewMessage } from '../../ui/studyHtml'
import { workspaceHarness } from '../studyWorkspaceHarness'

import { openByOpenReplay } from './testReplayCompositionHarness'
import { lastView } from './twoStopNodeHistory'

/**
 * Opens a saved test replay of two stops in the real reader and gives what it tells its panes, for the tests that show Codebook's own documents in Chrome and need a message no test made up.
 * @returns The Study message at the replay's first stop, 0.20 s into a run of 0.40 s.
 * @example const testReplay = await shownTestReplay()
 */
export async function shownTestReplay(): Promise<StudyViewMessage> {
  const harness = await workspaceHarness()
  try {
    await openByOpenReplay(harness)
    const shown = lastView(harness)
    assert.ok(shown)
    return shown
  } finally {
    await harness.close()
  }
}
