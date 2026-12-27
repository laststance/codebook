import assert from 'node:assert/strict'

import type { StudyViewMessage } from '../../ui/studyHtml'
import { recordedReaderHarness } from '../studyWorkspaceHarness'

import { lastView } from './twoStopNodeHistory'

/**
 * Opens a page's recording in the real reader and gives what it tells its panes, for the tests that show Codebook's own documents in Chrome and need a message no test made up; the counterpart of {@link shownTestReplay} for a page's replay.
 * @returns The Study message at the recording's opening moment.
 * @example const pageReplay = await shownPageReplay()
 */
export async function shownPageReplay(): Promise<StudyViewMessage> {
  const harness = await recordedReaderHarness(true)
  try {
    await harness.reader.openRecording(harness.studyId)
    await harness.controller.settle()
    const shown = lastView(harness)
    assert.ok(shown?.recording)
    return shown
  } finally {
    await harness.close()
  }
}
