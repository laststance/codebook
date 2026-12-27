import assert from 'node:assert/strict'
import { test } from 'node:test'

import { STUDY_SHORTCUTS } from '../ui/constants'

// Value: protects=the Keyboard shortcuts list and the slider's tooltip naming an Extension replay's timeline keys under their own context (D035); both read these entries, by the slider's state in the selector; fails_when=the Extension replay shares the test replay's entries, or an entry's selector fits the slider of another replay; no_claim=the page's DOM matching (shortcutTooltip.test.ts)
test('the shortcut list gives an Extension replay its own six timeline entries, which no other replay’s slider matches', () => {
  // Arrange / Act
  const extensionEntries = STUDY_SHORTCUTS.filter(
    (entry) => entry.context === 'Focused Extension replay timeline',
  )
  const testEntries = STUDY_SHORTCUTS.filter(
    (entry) => entry.context === 'Focused test replay timeline',
  )

  // Assert
  assert.deepEqual(
    extensionEntries.map((entry) => [entry.action, entry.keys]),
    [
      ['Previous event', '← / ↓'],
      ['Next event', '→ / ↑'],
      ['Previous stop', 'Page Down'],
      ['Next stop', 'Page Up'],
      ['First event', 'Home'],
      ['Last event', 'End'],
    ],
  )
  assert.deepEqual(
    extensionEntries.map((entry) => entry.selector),
    Array(6).fill(
      '#playhead[data-replay-family="test"][data-replay-profile="chrome-extension"]',
    ),
  )
  assert.deepEqual(
    testEntries.map((entry) => entry.selector),
    Array(6).fill(
      '#playhead[data-replay-family="test"]:not([data-replay-profile])',
    ),
  )
})
