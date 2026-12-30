import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ChromeExtensionHistorySink } from '../chromeExtensionHistorySink'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  createRunHarness,
  type HarnessBehaviour,
  resolvedHarnessRun,
  settledReceipt,
} from './utils/chromeExtensionRunHarness'

/** A request that leaves the popup or a worker now, as Chrome tells it. */
function sentNow(requestId: string, url: string) {
  return {
    requestId,
    type: 'Fetch',
    request: { url, method: 'GET' },
    wallTime: Date.now() / 1_000,
    timestamp: performance.now() / 1_000,
  }
}

/** A run whose popup asks its server while it opens and again in the first of its two operations. */
function runThatAsksItsServer(behaviour: HarnessBehaviour = {}) {
  const harness = createRunHarness({
    ...behaviour,
    surfaceAnswers: {
      'Page.navigate': () => {
        harness.surface.emit(
          'Network.requestWillBeSent',
          sentNow('1', 'http://localhost:4230/links'),
          'surface-session',
        )
        return {}
      },
    },
    receipts: {
      1: async () => {
        harness.surface.emit(
          'Network.requestWillBeSent',
          sentNow('2', 'http://localhost:4230/save'),
          'surface-session',
        )
        return settledReceipt(1)
      },
    },
  })
  return harness
}

/** A history that keeps only what it is told beside the result. */
function resultSink() {
  const saved: Parameters<ChromeExtensionHistorySink['resultObserved']>[1][] =
    []
  const sink: ChromeExtensionHistorySink = {
    frameObserver: {
      elapsedMs: () => 0,
      frame: () => undefined,
      gap: () => undefined,
      closed: () => undefined,
    },
    nowMs: () => 0,
    livePartialCode: undefined,
    pauseOpened: () => undefined,
    captured: () => undefined,
    pinned: () => undefined,
    pauseClosed: () => undefined,
    surfaceEnded: () => undefined,
    resultObserved: (_observed, facts) => saved.push(facts),
  }
  return { sink, saved }
}

/** Gives the operations of a run with the paths their requests went to. */
function pathsByOperation(
  harness: ReturnType<typeof createRunHarness>,
): [number, (string | undefined)[]][] {
  return (harness.run.view().requests ?? []).map(({ operation, requests }) => [
    operation,
    requests.map(({ path }) => path),
  ])
}

// Value: protects=what an extension sends without a pause is told too: while it opens and in each operation, in the run and in its saved result; fails_when=a request of the opening is lost because no stop stood there, or the result is saved without them; seam=the harness's connection and executor; no_claim=that Chrome tells the first request of a real popup (chromeExtensionRealChrome.test.ts)
test('a run tells what the extension sent while it opened and in its operations, and saves it with the result', async () => {
  // Arrange
  const { sink, saved } = resultSink()
  const harness = runThatAsksItsServer({ beginHistory: async () => sink })

  // Act
  await harness.run.prepare()
  const whenReady = pathsByOperation(harness)
  await harness.run.click()
  await harness.run.click()
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to complete',
  )

  // Assert
  assert.deepEqual(whenReady, [[0, ['/links']]])
  assert.deepEqual(pathsByOperation(harness), [
    [0, ['/links']],
    [1, ['/save']],
  ])
  assert.deepEqual(
    saved.map((facts) => facts?.requests?.map(({ operation }) => operation)),
    [[0, 1]],
  )
  assert.deepEqual(saved[0]?.stopsMissed, [
    { stop: 1, reason: 'not-seen' },
    { stop: 2, reason: 'not-seen' },
  ])
})

// Value: protects=a learner who stops a run at a pause still reads what the extension had sent; fails_when=only a completed run tells its requests; seam=the harness's connection; no_claim=how a replay shows them (projectExtensionReplayViews.test.ts)
test('a run that is stopped tells the requests sent until then', async () => {
  // Arrange
  const harness = runThatAsksItsServer()
  await harness.run.prepare()

  // Act
  harness.surface.emit(
    'Network.requestWillBeSent',
    sentNow('9', 'http://localhost:4230/late'),
    'surface-session',
  )
  await harness.run.stop()

  // Assert
  assert.deepEqual(pathsByOperation(harness), [[0, ['/links', '/late']]])
})

// Value: protects=a password or a private address that the run typed never stands in a request that is shown and saved, while the word of a plain field stays readable; fails_when=the path is kept once the field was known to be secret, or every typed word hides a path; seam=the harness's executor, which says what kind of field it was; no_claim=how a field is recognized as secret (chromeExtensionActionExecutor.test.ts)
test('a request whose path or host holds a text typed into a secret field is masked', async () => {
  // Arrange
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({
      clicks: [
        {
          index: 1,
          title: 'Sign in',
          kind: 'click',
          selector: '#sign-in',
          inputs: [
            { selector: '#name', text: 'garden' },
            { selector: '#secret', text: 'tulip-lantern' },
            { selector: '#hook', text: 'https://Hooks.Example/abc123' },
          ],
        },
      ],
    }),
    receipts: {
      1: async () => {
        harness.executorInput.current?.onInputClassified?.(1, 1, false)
        harness.executorInput.current?.onInputClassified?.(1, 2, true)
        harness.executorInput.current?.onInputClassified?.(1, 3, true)
        for (const [requestId, address] of [
          ['1', 'http://localhost:4230/user/garden'],
          ['2', 'http://localhost:4230/try/tulip-lantern'],
          ['3', 'https://hooks.example/other'],
        ] as const)
          harness.surface.emit(
            'Network.requestWillBeSent',
            sentNow(requestId, address),
            'surface-session',
          )
        return settledReceipt(1)
      },
    },
  })

  // Act
  await harness.run.prepare()
  await harness.run.click()
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to complete',
  )

  // Assert
  assert.deepEqual(
    harness.run
      .view()
      .requests?.[0]?.requests.map(({ host, path }) => [host, path]),
    [
      ['localhost:4230', '/user/garden'],
      ['localhost:4230', '/[masked]'],
      ['[masked]', undefined],
    ],
  )
})

// Value: protects=a content script's page is a website's, so its requests are none of the extension's; fails_when=such a run listens and tells the page's own requests as the extension's; seam=the harness's connection; no_claim=what the page sends
test('a run of a content script tells no requests', async () => {
  // Arrange
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({
      surface: { kind: 'content-script', path: 'index.html' },
      surfaceUrl: 'http://127.0.0.1:4555/',
    }),
  })

  // Act
  await harness.run.prepare()

  // Assert
  assert.equal(harness.run.view().requests, undefined)
  assert.equal(harness.surface.methods().includes('Network.enable'), false)
  await harness.run.stop()
})

// Value: protects=a popup that saves and closes itself still tells what its last operation sent, in the run and in the saved result; fails_when=the result is written with the requests known before that operation, so the replay says that it sent nothing; seam=the harness's connection and executor; no_claim=how Chrome reports a popup that closes itself
test('a popup that closes itself after its last operation tells and saves what that operation sent', async () => {
  // Arrange
  const { sink, saved } = resultSink()
  const harness = createRunHarness({
    beginHistory: async () => sink,
    receipts: {
      2: async () => {
        harness.surface.emit(
          'Network.requestWillBeSent',
          sentNow('1', 'http://localhost:4230/save'),
          'surface-session',
        )
        return settledReceipt(2)
      },
    },
  })
  await harness.run.prepare()
  await harness.run.click()
  await harness.run.click()

  // Act
  harness.surface.emit('Target.targetDestroyed', { targetId: 'surface-target' })
  await waitUntil(
    () => harness.run.view().phase === 'failed',
    'the run to end without its popup',
  )

  // Assert
  assert.deepEqual(pathsByOperation(harness), [[2, ['/save']]])
  assert.deepEqual(
    saved.map((facts) => facts?.requests?.map(({ operation }) => operation)),
    [[2]],
  )
})
