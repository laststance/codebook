import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { viewportHtml } from '../runtimeSupport/utils/viewportHtml'
import {
  installPaneHeightReport,
  isPaneHeightReport,
} from '../utils/installPaneHeightReport'
import { testOutputHtml } from '../utils/testOutputHtml'

// protects=a terminal opened during a replay stays as low as the controls; fails_when=the page of the pane above does not tell that it is drawn at another height, or tells of each change of its width; no_claim=when an editor lays the page out.
test('the page of the replay’s application tells of its height as it opens and at each new one, not of a new width', () => {
  // Arrange
  const told: unknown[] = []
  let onResize = (): void => {}
  const window = {
    innerHeight: 630,
    addEventListener: (_name: 'resize', listener: () => void): void => {
      onResize = listener
    },
  }

  // Act
  runInNewContext(`(${installPaneHeightReport.toString()})(api)`, {
    window,
    api: {
      postMessage: (message: unknown) => told.push({ ...Object(message) }),
    },
  })
  onResize()
  window.innerHeight = 800
  onResize()

  // Assert
  assert.deepEqual(told, [
    { type: 'pane-height', heightPx: 630 },
    { type: 'pane-height', heightPx: 800 },
  ])
  assert.equal(told.every(isPaneHeightReport), true)
  assert.equal(isPaneHeightReport({ type: 'ready' }), false)
})

for (const [page, html] of [
  ['a recorded page', () => viewportHtml('recording')],
  [
    'a test’s recorded output',
    () =>
      testOutputHtml(
        {
          generation: 1,
          time: 'Recorded test output · 0.42 s',
          test: 'src/add.test.ts › adds',
          name: 'Recorded test output · src/add.test.ts › adds · 0.42 s',
          lines: [],
        },
        'fixed-nonce',
        'study',
      ),
  ],
] as const)
  // protects=a terminal stays low beside one kind of replay; fails_when=a page the Application pane can show does not carry the report; no_claim=that its script runs (Reader DOM checks).
  test(`the pane of ${page} carries the report of its height`, () => {
    // Arrange, Act, Assert
    assert.equal(html().includes("type: 'pane-height'"), true)
  })
