import assert from 'node:assert/strict'
import { test } from 'node:test'

import { viewportHtml } from '../runtimeSupport/utils/viewportHtml'
import { summaryFrameHtml, withSummaryPart } from '../ui/summaryPart'
import type { NodeTestApplicationView } from '../utils/projectNodeTestApplication'
import { testOutputHtml } from '../utils/testOutputHtml'

/** A test replay's output whose lines and title hold what the part looks for in a page. */
const hostileOutput: NodeTestApplicationView = {
  generation: 1,
  time: 'Recorded test output · 0.42 s',
  test: 'src/page.test.ts › writes </head><body class="x"></body>',
  name: 'Recorded test output',
  region: 'Recorded test output up to 0.42 s',
  lines: [
    {
      channel: 'stdout',
      text: '</body></head><style nonce="mine">',
      number: 0,
    },
    { channel: 'stdout', text: '$& $1 $`', number: 1 },
  ],
  end: 'Test passed · exit code 0',
}

/** Reads the policy a page declares. */
const policyOf = (page: string): string =>
  /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(page)?.[1] ?? ''

// Value: protects=the policy of the Application pane's page: beside its own nonce it lets in the summary's page and nothing else; fails_when=the frame inherits a policy that stops its script, its style or its figures, or the pane admits inline script; no_claim=that the browser enforces it (Reader DOM check)
test('the pages of the Application pane let in the Learning summary’s page and no other script', () => {
  // Arrange
  const recordedPage = viewportHtml('recording')
  const nonce = /<style nonce="([^"]+)">/.exec(recordedPage)![1]

  // Act
  const pagePolicy = policyOf(withSummaryPart(recordedPage, 'frame'))
  const outputPolicy = policyOf(
    withSummaryPart(
      testOutputHtml(hostileOutput, 'output', 'study_1'),
      'frame',
    ),
  )

  // Assert
  assert.equal(
    pagePolicy,
    `default-src 'none'; img-src data:; script-src 'nonce-${nonce}' 'nonce-frame'; style-src 'nonce-${nonce}' 'nonce-frame';`,
  )
  assert.equal(
    outputPolicy,
    "default-src 'none'; img-src data:; style-src 'nonce-output' 'nonce-frame'; script-src 'nonce-output' 'nonce-frame'",
  )
})

// Value: protects=output and titles that hold markup, as a repository's test may print: the part is added once, at the page's own places, and the text stays text; fails_when=a printed `</body>` or `$&` moves the part, doubles it or changes the shown output; no_claim=how the browser reads the page
test('recorded output that prints markup gets the Learning summary once and stays as it was printed', () => {
  // Arrange
  const page = testOutputHtml(hostileOutput, 'output', 'study_1')

  // Act
  const complete = withSummaryPart(page, 'frame')

  // Assert
  assert.equal(complete.split('<div id="summary-part">').length - 1, 1)
  assert.ok(
    complete.includes(
      '<body class="test-output"><div id="application-part"><main id="test-output-main"',
    ),
  )
  assert.ok(complete.endsWith('</div></div></body></html>'))
  assert.ok(complete.includes('"text":"$& $1 $`"'))
  assert.ok(
    complete.includes('writes &lt;/head&gt;&lt;body class=&quot;x&quot;'),
  )
})

// Value: protects=the summary's page in the pane is the page of its own view; fails_when=it is written with a nonce the pane does not let in, or without the script that gives it the editor's API; no_claim=what that script does (Reader DOM check)
test('the Learning summary’s page in the Application pane has the pane’s nonce throughout and starts with its own script', () => {
  // Act
  const page = summaryFrameHtml('frame')

  // Assert
  assert.deepEqual(
    [
      ...new Set(
        [...page.matchAll(/ nonce="([^"]*)"/g)].map((nonce) => nonce[1]),
      ),
    ],
    ['frame'],
  )
  assert.equal(
    policyOf(page),
    "default-src 'none'; style-src 'nonce-frame'; script-src 'nonce-frame'; img-src data:;",
  )
  // A script that is missing would stand "before" everything.
  assert.ok(page.includes('codebookSummaryHost'))
  assert.ok(
    page.indexOf('codebookSummaryHost') < page.indexOf('<style nonce="frame">'),
  )
  assert.ok(page.includes('id="learning-material"'))
})
