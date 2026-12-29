import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { studyHtml } from '../ui/studyHtml'

import { openHelpPage } from './utils/helpPage'
import { closeRealChrome } from './utils/realChromePage'
import { severalPagesStudy } from './utils/severalPagesStudy'
import { shownPagesReplay } from './utils/shownPagesReplay'

after(closeRealChrome)

const OTHER_SITE =
  'The page was on another site, of which Codebook keeps no picture.'

for (const { says, reason, line, isRetryShown } of [
  {
    says: 'has a time without pictures on purpose reads as saved',
    reason: OTHER_SITE,
    line: `Recording saved. ${OTHER_SITE}`,
    isRetryShown: false,
  },
  {
    says: 'lost its pictures offers to try again',
    reason: 'The recording reached its size limit.',
    line: 'Recording incomplete: The recording reached its size limit. Use Retry storage / refresh or open Recording to inspect retained evidence.',
    isRetryShown: true,
  },
])
  // Value: protects=a learner whose path led over a sign-in service reads that the replay is whole, and is not sent to a button that changes nothing; fails_when=every partial recording is told as a failure, as the design review of Cycle 0204 part 3 saw; real headless Chrome
  test(`a replay whose recording ${says}`, async (context) => {
    // Arrange
    const message = await shownPagesReplay(severalPagesStudy(), 1)
    assert.ok(message.study)
    message.study.recordingSave = {
      status: 'partial',
      contextStatus: 'saved',
      reason,
      contextReason: undefined,
    }
    const page = await openHelpPage(context, studyHtml('context'))
    if (!page) return
    await page.resize(420, 900)

    // Act
    await page.receive(message)
    const shown = await page.read(
      `[document.querySelector('#recording-save-state').innerText, document.querySelector('[data-action=retry]')?.checkVisibility() ?? null]`,
    )

    // Assert
    assert.deepEqual(shown, [line, isRetryShown])
  })
