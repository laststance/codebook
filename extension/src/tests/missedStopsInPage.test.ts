import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { studyHtml, type StudyViewMessage } from '../ui/studyHtml'

import { workspaceHarness } from './studyWorkspaceHarness'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { openHelpPage } from './utils/helpPage'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { closeRealChrome } from './utils/realChromePage'
import { shownPageReplay } from './utils/shownPageReplay'
import { withoutAnyStop } from './utils/unmetStudies'

after(closeRealChrome)

/** What the reader tells its panes of a saved run in which no stop was reached, opened again. */
async function reopenedWithoutAnyStop(): Promise<StudyViewMessage> {
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = {
      ...withoutAnyStop(createOperationsStudy()),
      workspaceKey: library.workspaceKey,
    }
    await library.saveStudy(study)
    await harness.reader.open()
    const view = (): StudyViewMessage => harness.reader.inspect().view!
    harness.receive({
      type: 'history',
      revision: view().revision,
      studyId: study.id,
    })
    await waitUntil(
      () => view().model.selection.studyId === study.id && !view().loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    return view()
  } finally {
    await harness.close()
  }
}

for (const { says, hasRecording, before } of [
  {
    says: 'with its recording',
    hasRecording: true,
    before: 'No source or values were observed by this recorded position.',
  },
  {
    says: 'without one',
    hasRecording: false,
    before:
      'Not observed before this study ended — source-derived material only',
  },
])
  // Value: protects=the answer to "why does this never appear", read in the replay itself: no stop was reached, so no moment can carry the reason, and the pane shows it all the same; fails_when=the pane says only that nothing was observed
  test(`the Learning summary of a run in which nothing paused shows why, ${says}`, async (context) => {
    // Arrange
    const message = await reopenedWithoutAnyStop()
    const { recording } = await shownPageReplay()
    const page = await openHelpPage(context, studyHtml('context'))
    if (!page) return

    // Act
    await page.receive({
      ...message,
      ...(hasRecording && {
        recording: { ...recording!, readiness: 'ready', mode: 'paused' },
        replayFamily: 'browser',
      }),
    })
    const shown = await page.read(
      `document.querySelector('#observation').innerText`,
    )

    // Assert
    assert.equal(
      shown,
      `${before}\nLimits: Declared stop src/theme.ts:1 was not reached. Declared stop src/theme.ts:2 was not reached. Declared stop src/theme.ts:3 was not reached.`,
    )
  })
