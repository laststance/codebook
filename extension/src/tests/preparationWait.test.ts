import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { VITE_SETUP_STEPS } from '../constants'
import { describePreparationStep } from '../utils/describePreparationStep'
import { isServerCompiling } from '../utils/isServerCompiling'
import { lastPrintedLineOf } from '../utils/lastPrintedLineOf'
import { waitingAppHtml } from '../utils/waitingAppHtml'

// Value: protects=the learner in front of an empty Application view; fails_when=the view does not say what the run waits for, for how long, or lets a page's address become markup; no_claim=the pixels of an editor
test('the Application view says what the run waits for and for how long', () => {
  // Arrange
  const wait = {
    text: 'The development server has not answered /<b>shop</b> yet.',
    startedAtMs: 1_000_000,
  }

  // Act
  const page = waitingAppHtml(wait, 1_102_900)

  // Assert
  assert.match(
    page,
    /The development server has not answered \/&lt;b&gt;shop&lt;\/b&gt; yet\./,
  )
  assert.match(page, /Waiting for <span id="waited">1 min 42 s<\/span>\./)
  assert.doesNotMatch(page, /No application observation yet/)
})

// Value: protects=seconds that go on while nothing else changes; fails_when=the page stands still at the time it was written with; no_claim=how often a hidden page gets its turn
test('the seconds go on by themselves', () => {
  // Arrange
  const page = waitingAppHtml({ text: 'Starting.', startedAtMs: 0 }, 58_000)
  const script = /<script[^>]*>([\s\S]*)<\/script>/.exec(page)![1]!
  const waited = { textContent: '58 s' }
  let nowMs = 0
  let tick = (): void => undefined
  const window = { innerHeight: 600, addEventListener: () => undefined }
  runInNewContext(script, {
    window,
    addEventListener: () => undefined,
    crypto: { randomUUID: () => 'page-1' },
    acquireVsCodeApi: () => ({ postMessage: () => undefined }),
    document: {
      getElementById: () => waited,
      addEventListener: () => undefined,
      hasFocus: () => false,
    },
    performance: { now: () => nowMs },
    setInterval: (callback: () => void) => {
      tick = callback
    },
  })

  // Act
  nowMs = 5_400
  tick()

  // Assert
  assert.equal(waited.textContent, '1 min 3 s')
})

for (const [output, expected] of [
  ['✓ Ready in 2s\n○ Compiling /shop ...', true],
  ['○ Compiling /shop ...\n✓ Compiled /shop in 4.2s (900 modules)', false],
  [
    'Starting the development server...\nCompiled successfully!\nCompiling...',
    true,
  ],
  ['▲ Next.js 16.5.3\n✓ Ready in 2s', false],
  [
    '○ Compiling /shop/page ...\n GET /shop \u001b[32m200\u001b[39m in 42s (compile: 40s, render: 2s)',
    false,
  ],
  ['Compiling...\nFailed to compile.', false],
] as const)
  // Value: protects=true words about a compile; fails_when=an ended compile reads as one under way, or the reverse; no_claim=every wording of every server
  test(`"${output.split('\n').at(-1)}" ${expected ? 'tells of' : 'does not tell of'} a compile under way`, () => {
    // Act
    const isCompiling = isServerCompiling(output)

    // Assert
    assert.equal(isCompiling, expected)
  })

// Value: protects=the learner in front of a plain page, which no development server serves; fails_when=they read that one is starting; no_claim=how long that step takes
test('a plain page is served by Codebook, not by a development server', () => {
  // Act
  const text = describePreparationStep(
    VITE_SETUP_STEPS.waitingForServer,
    '/',
    undefined,
    true,
  )

  // Assert
  assert.equal(text, 'Codebook is serving the page.')
})

// Value: protects=the line of the project's server that a failure quotes; fails_when=colors, empty lines or a line without end reach the learner; no_claim=the masking, which comes before
test('the last printed line is quoted without colors and cut to 200 characters', () => {
  // Arrange
  const long = 'x'.repeat(300)

  // Act
  const lines = [
    lastPrintedLineOf('first\n\u001b[32m○\u001b[39m Compiling /shop ...\r\n\n'),
    lastPrintedLineOf(long),
    lastPrintedLineOf('\n'),
  ]

  // Assert
  assert.deepEqual(lines, [
    '○ Compiling /shop ...',
    `${'x'.repeat(200)}…`,
    undefined,
  ])
})
