import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { oneLineText } from '../ui/utils/oneLineText'

// Value: protects=a learner who selects an API server stop whose saved note quotes an operation title holding a line feed reads the note on the line that names the stop, because the Study pane keeps line breaks in that text for the page request line; fails_when=the title's line feed survives, so the pane draws the rest of the title as a row Codebook did not write; no_claim=what the browser draws (study-reading-pose-qa.mjs)
test('an API request note quoting an operation title with a line feed reads as one line', () => {
  // Arrange
  const note =
    ' · While the API paused here, the page\'s POST /api/orders, sent after operation 4 "Add\ninvoice", was the only request waiting for it; Codebook matched it by time and did not read it inside the API.'

  // Act
  const shown = oneLineText(note)

  // Assert
  assert.equal(
    shown,
    ' · While the API paused here, the page\'s POST /api/orders, sent after operation 4 "Add invoice", was the only request waiting for it; Codebook matched it by time and did not read it inside the API.',
  )
})

// Value: protects=every way a saved text can spell a line break (a carriage return and line feed pair, a lone carriage return, next line, line and paragraph separators, line tabulation, form feed) reads as one space on the line that names the selected moment; fails_when=one of them is kept, or a carriage return and line feed pair reads as two spaces; no_claim=which of them the browser draws as a new row (study-reading-pose-qa.mjs records that)
test('each spelling of a line break in a saved title reads as one space', () => {
  // Arrange
  const titles = [
    'Add\r\ninvoice',
    'Add\rinvoice',
    'Add\u{85}invoice',
    'Add\u{2028}invoice',
    'Add\u{2029}invoice',
    'Add\vinvoice',
    'Add\finvoice',
  ]

  // Act
  const shown = titles.map((title) => oneLineText(title))

  // Assert
  assert.deepEqual(shown, [
    'Add invoice',
    'Add invoice',
    'Add invoice',
    'Add invoice',
    'Add invoice',
    'Add invoice',
    'Add invoice',
  ])
})

// Value: protects=the Study pane, which runs the helper from its source text with no imports or closure, still puts the line on one line; fails_when=the helper reads a module-level value the webview does not receive, so the pane throws or keeps the line break; no_claim=the pane's wiring of the helper (study-reading-pose-qa.mjs)
test('the helper puts a title on one line after serialization as the Study webview receives it', () => {
  // Arrange
  // An empty context has no imports or closure variables, like the webview
  const rebuilt = runInNewContext(
    `(${oneLineText.toString()})`,
    {},
  ) as typeof oneLineText

  // Act
  const shown = rebuilt('sent after operation 4 "Add\ninvoice"')

  // Assert
  assert.equal(shown, 'sent after operation 4 "Add invoice"')
})
