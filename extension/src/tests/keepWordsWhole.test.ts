import assert from 'node:assert/strict'
import { test } from 'node:test'

import { keepWordsWhole, wholeWordsLength } from '../utils/keepWordsWhole'

// protects=the output terminal of a server run: a control sequence that a pipe cut in two reaches it as one, also when a blank stands inside it; fails_when=its second part stands behind a line of the other channel and shows as letters, or a word behind it is taken along; no_claim=sequences that end with a string of their own (OSC)
test('a control sequence that arrives in two parts stays whole, also with a blank inside, and the words after it keep their place', () => {
  // Arrange
  const cut = (first: string, second: string) =>
    keepWordsWhole([
      { origin: 1, text: first },
      { origin: 2, text: second },
    ])
  // Act
  const parts = {
    beforeTheBlank: cut('\u001B[2', ' qready\n'),
    behindTheBlank: cut('\u001B[2 ', 'q'),
    behindTheEscape: cut('ready \u001B', '[31mred\n'),
    afterIt: cut('\u001B[2 q', ' ready\n'),
    ordinaryBlank: cut('listens on ', 'port 4100\n'),
  }
  // Assert
  assert.deepEqual(parts, {
    beforeTheBlank: [
      { origin: 1, text: '\u001B[2 qready' },
      { origin: 2, text: '\n' },
    ],
    behindTheBlank: [{ origin: 1, text: '\u001B[2 q' }],
    behindTheEscape: [
      { origin: 1, text: 'ready \u001B[31mred' },
      { origin: 2, text: '\n' },
    ],
    afterIt: [
      { origin: 1, text: '\u001B[2 q' },
      { origin: 2, text: ' ready\n' },
    ],
    ordinaryBlank: [
      { origin: 1, text: 'listens on ' },
      { origin: 2, text: 'port 4100\n' },
    ],
  })
  assert.equal(wholeWordsLength('listens on \u001B[2 '), 11)
})
