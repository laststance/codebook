import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  EXTENSION_WAKE_BOUND_MS,
  EXTENSION_WORKER_SETUP_BOUND_MS,
} from '../constants'
import type { CdpMessage } from '../runtimeSupport/cdpBridge'
import { WorkerStartRules } from '../runtimeSupport/workerStartRules'

const EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop'
const LET_RUN = 'Runtime.runIfWaitingForDebugger'

/** Chrome tells js-debug of a service worker that waits for it. */
function startedWorker(sessionId: string, extensionId = EXTENSION_ID) {
  return {
    method: 'Target.attachedToTarget',
    params: {
      sessionId,
      waitingForDebugger: true,
      targetInfo: {
        targetId: 'worker-1',
        type: 'service_worker',
        url: `chrome-extension://${extensionId}/worker.js`,
      },
    },
  } satisfies CdpMessage
}

// Value: protects=a stop at the first statement of the extension's worker: js-debug's first message to let it run, sent before it knows any stop, is answered here and never reaches Chrome; fails_when=the first message passes, or the second one, after the debugger was set up, is held back and the worker never runs; seam=the messages alone; no_claim=that Chrome holds a worker until the message comes (chromeExtensionRealChrome.test.ts)
test('a worker of the extension runs only once js-debug has set itself up in it', () => {
  // Arrange
  const rules = new WorkerStartRules(EXTENSION_ID, () => undefined)
  rules.fromBrowser(startedWorker('worker'))
  const letRun = { id: 1, sessionId: 'worker', method: LET_RUN }
  const enable = { id: 2, sessionId: 'worker', method: 'Debugger.enable' }
  // Act
  const early = rules.fromDebugger(letRun)
  const setUp = rules.fromDebugger(enable)
  const later = rules.fromDebugger({ ...letRun, id: 3 })
  rules.end()
  // Assert
  assert.deepEqual(early, {
    toDebugger: { id: 1, sessionId: 'worker', result: {} },
  })
  assert.deepEqual(setUp, { toBrowser: enable })
  assert.deepEqual(later, { toBrowser: { ...letRun, id: 3 } })
})

for (const { event, label } of [
  {
    event: startedWorker('other', 'ponmlkjihgfedcbaponmlkjihgfedcba'),
    label: 'the worker of another extension',
  },
  {
    event: {
      ...startedWorker('other'),
      params: { ...startedWorker('other').params, waitingForDebugger: false },
    },
    label: 'a worker that runs already',
  },
]) {
  // Value: protects=nothing but the extension's own starting worker is held: whoever js-debug lets go otherwise runs at once; fails_when=a page's other workers stand still until their limit; seam=the messages alone; no_claim=which targets js-debug attaches to
  test(`js-debug’s first message to let ${label} run passes`, () => {
    // Arrange
    const rules = new WorkerStartRules(EXTENSION_ID, () => undefined)
    const read = rules.fromBrowser(event)
    const letRun = { id: 1, sessionId: 'other', method: LET_RUN }
    // Act
    const passed = rules.fromDebugger(letRun)
    // Assert
    assert.deepEqual(read, event)
    assert.deepEqual(passed, { toBrowser: letRun })
  })
}

// Value: protects=a page that waits for its worker never waits for good: a worker whose debugger does not come runs after the longest wake; fails_when=it is held for ever, or js-debug reads the answer to a message it never sent; seam=mocked timers; no_claim=why a debugger stays away
test('a worker whose debugger never comes runs after the limit, without js-debug hearing of it', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const sent: CdpMessage[] = []
  const rules = new WorkerStartRules(EXTENSION_ID, (message) =>
    sent.push(message),
  )
  rules.fromBrowser(startedWorker('worker'))
  // Act
  context.mock.timers.tick(EXTENSION_WAKE_BOUND_MS)
  const [letRun] = sent
  const answer = rules.fromBrowser({
    id: letRun?.id,
    sessionId: 'worker',
    result: {},
  })
  // Assert
  assert.equal(sent.length, 1)
  assert.equal(letRun?.method, LET_RUN)
  assert.equal(letRun?.sessionId, 'worker')
  assert.equal(answer, undefined)
})

// Value: protects=a worker whose stops take long to set still waits for them: its first statement is what a stop of the opening stands on; fails_when=the limit for a debugger that never comes lets it run while js-debug sets itself up, or a debugger that stopped answering holds it for ever; seam=mocked timers; no_claim=how long js-debug takes
test('a worker waits on for its stops once its debugger has come, but not for ever', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const sent: CdpMessage[] = []
  const rules = new WorkerStartRules(EXTENSION_ID, (message) =>
    sent.push(message),
  )
  rules.fromBrowser(startedWorker('worker'))
  rules.fromDebugger({ id: 1, sessionId: 'worker', method: 'Debugger.enable' })
  // Act
  context.mock.timers.tick(EXTENSION_WAKE_BOUND_MS)
  const sentWhileSettingUp = sent.length
  context.mock.timers.tick(EXTENSION_WORKER_SETUP_BOUND_MS)
  // Assert
  assert.equal(sentWhileSettingUp, 0)
  assert.deepEqual(
    sent.map(({ method, sessionId }) => [method, sessionId]),
    [[LET_RUN, 'worker']],
  )
})

// Value: protects=a worker that ended is forgotten: no message goes to a session that is gone; fails_when=its limit still runs and sends one; seam=mocked timers; no_claim=Chrome's answer to such a message
test('a worker that went away before its debugger came gets no message', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const sent: CdpMessage[] = []
  const rules = new WorkerStartRules(EXTENSION_ID, (message) =>
    sent.push(message),
  )
  rules.fromBrowser(startedWorker('worker'))
  // Act
  rules.fromBrowser({
    method: 'Target.detachedFromTarget',
    params: { sessionId: 'worker' },
  })
  context.mock.timers.tick(EXTENSION_WAKE_BOUND_MS)
  // Assert
  assert.deepEqual(sent, [])
})
