import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
} from '../constants'
import {
  antigravityWikiUnavailableReason,
  checkAntigravityWikiCommandsWithin,
  describeAntigravityWikiHandOver,
  handWikiRequestToAntigravity,
} from '../utils/handWikiRequestToAntigravity'

import { createManualClock } from './utils/createManualClock'

const sleepOnClock =
  (clock: ReturnType<typeof createManualClock>) =>
  (delayMs: number, signal: AbortSignal): Promise<void> =>
    new Promise((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      const timer = clock.setTimeout(resolve, delayMs)
      signal.addEventListener(
        'abort',
        () => {
          clock.clearTimeout(timer)
          resolve()
        },
        { once: true },
      )
    })

const ALL_COMMANDS = [
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
] as const

// Value: protects=dynamic command availability checks in Antigravity so Codebook never appends a Wiki request onto an open conversation or user draft when startNewConversation, addContext, or triggerSend is missing; fails_when=antigravityWikiUnavailableReason returns undefined while any of the three commands is missing, or omits the manual prompt; why_new=Cycle 0181 Antigravity Wiki hand-over; seam=pure helper; no_claim=real Antigravity extension registry
test('antigravityWikiUnavailableReason requires all three Jetski commands and names missing commands plus manual prompt', () => {
  // Arrange & Act
  const available = antigravityWikiUnavailableReason(ALL_COMMANDS, 'generate')
  const missingStart = antigravityWikiUnavailableReason(
    [ANTIGRAVITY_ADD_CONTEXT_COMMAND, ANTIGRAVITY_TRIGGER_SEND_COMMAND],
    'generate',
  )
  const missingAll = antigravityWikiUnavailableReason(
    ['antigravity.panel.focus'],
    'update',
  )

  // Assert
  assert.equal(available, undefined)
  assert.equal(
    missingStart,
    'This version of Antigravity does not expose the Agent panel commands Codebook needs (antigravity.startNewConversation). Open the Agent panel and ask it: /codebook Generate the LLM Wiki for this project',
  )
  assert.equal(
    missingAll,
    'This version of Antigravity does not expose the Agent panel commands Codebook needs (antigravity.startNewConversation, antigravity.addContext, antigravity.triggerSend). Open the Agent panel and ask it: /codebook Update LLM Wiki for this project',
  )
})

// Value: protects=truthful Antigravity confirmation wording naming the Agent panel and new conversation; fails_when=describeAntigravityWikiHandOver omits the Agent panel or confuses generate with update; why_new=Cycle 0181; seam=pure helper; no_claim=modal rendering
test('describeAntigravityWikiHandOver names Antigravity Agent panel and fresh conversation for generate and update', () => {
  // Assert
  assert.equal(
    describeAntigravityWikiHandOver('generate'),
    'Antigravity’s Agent panel receives the generate request for this project in a new conversation; your open conversation stays in conversation history.',
  )
  assert.equal(
    describeAntigravityWikiHandOver('update'),
    'Antigravity’s Agent panel receives the update request for this project in a new conversation; your open conversation stays in conversation history.',
  )
})

// Value: protects=exact startNewConversation -> addContext(query) -> triggerSend ordering during Antigravity Wiki hand-over; fails_when=commands run out of order, query is dropped, or working outcome is not returned; why_new=Cycle 0181; seam=handWikiRequestToAntigravity; no_claim=Jetski extension internals
test('handWikiRequestToAntigravity executes startNewConversation, addContext with query, and triggerSend in exact order', async () => {
  // Arrange
  const calls: Array<{ command: string; args: unknown[] }> = []
  const controller = new AbortController()

  // Act
  const result = await handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_COMMANDS,
    runCommand: async (command, ...args) => {
      calls.push({ command, args })
    },
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(result, { outcome: 'working' })
  assert.deepEqual(calls, [
    { command: ANTIGRAVITY_NEW_CONVERSATION_COMMAND, args: [] },
    {
      command: ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      args: ['/codebook Update LLM Wiki for this project'],
    },
    { command: ANTIGRAVITY_TRIGGER_SEND_COMMAND, args: [] },
  ])
})

// Value: protects=explicit Stop/Reload boundary before triggerSend: aborting after addContext never calls triggerSend and reports wasSendInvoked: false so the caller releases the marker instead of keeping a bogus reservation; fails_when=triggerSend runs after abort or wasSendInvoked is true; why_new=Cycle 0181 plan review amendment 3; seam=handWikiRequestToAntigravity; no_claim=Jetski internals
test('aborting after addContext and before triggerSend stops without calling triggerSend and reports wasSendInvoked false', async () => {
  // Arrange
  const calls: string[] = []
  const controller = new AbortController()

  // Act
  const result = await handWikiRequestToAntigravity({
    query: '/codebook Generate the LLM Wiki for this project',
    runKind: 'generate',
    getCommands: async () => ALL_COMMANDS,
    runCommand: async (command) => {
      calls.push(command)
      if (command === ANTIGRAVITY_ADD_CONTEXT_COMMAND) controller.abort()
    },
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(result, { outcome: 'cancelled', wasSendInvoked: false })
  assert.deepEqual(calls, [
    ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
    ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ])
})

// Value: protects=explicit Stop/Reload boundary during triggerSend: aborting while triggerSend is in flight reports wasSendInvoked: true so the caller keeps a bounded reservation; fails_when=wasSendInvoked is false once triggerSend was invoked; why_new=Cycle 0181 plan review amendment 3; seam=handWikiRequestToAntigravity; no_claim=Jetski internals
test('aborting while triggerSend is in flight reports wasSendInvoked true', async () => {
  // Arrange
  const controller = new AbortController()

  // Act
  const result = await handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_COMMANDS,
    runCommand: (command) => {
      if (command === ANTIGRAVITY_TRIGGER_SEND_COMMAND) {
        queueMicrotask(() => controller.abort())
        return new Promise(() => {})
      }
      return Promise.resolve()
    },
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(result, { outcome: 'cancelled', wasSendInvoked: true })
})

// Value: protects=pre-send failure vs at-send failure reservation boundary: failures in getCommands, startNewConversation, or addContext leave mayBeReplacedLater absent, whereas triggerSend throw or timeout sets mayBeReplacedLater true; fails_when=a pre-send failure keeps a reservation or a triggerSend failure drops reservation protection; why_new=Cycle 0181 plan review amendment 3; seam=handWikiRequestToAntigravity; no_claim=Jetski internals
test('failures before triggerSend omit mayBeReplacedLater, while triggerSend throw or timeout sets mayBeReplacedLater true', async () => {
  // Arrange
  const clock = createManualClock()

  // Act: addContext throws -> nothing sent
  const addFailed = await handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_COMMANDS,
    runCommand: async (command) => {
      if (command === ANTIGRAVITY_ADD_CONTEXT_COMMAND)
        throw new Error('panel unavailable')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Act: triggerSend throws -> prompt already in panel, send uncertain
  const sendThrew = await handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_COMMANDS,
    runCommand: async (command) => {
      if (command === ANTIGRAVITY_TRIGGER_SEND_COMMAND)
        throw new Error('submit rejected')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Act: triggerSend times out -> prompt may already be running
  const sendTimeoutPromise = handWikiRequestToAntigravity({
    query: '/codebook Generate the LLM Wiki for this project',
    runKind: 'generate',
    getCommands: async () => ALL_COMMANDS,
    runCommand: (command) =>
      command === ANTIGRAVITY_TRIGGER_SEND_COMMAND
        ? new Promise(() => {})
        : Promise.resolve(),
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  clock.advance(5_000)
  const sendTimedOut = await sendTimeoutPromise

  // Assert
  assert.deepEqual(addFailed, {
    outcome: 'failed',
    reason:
      'Antigravity’s Agent panel could not insert the request (panel unavailable), so no request was sent. Check the Agent panel, then press Update LLM Wiki again.',
  })
  assert.deepEqual(sendThrew, {
    outcome: 'failed',
    reason:
      'Antigravity’s Agent panel placed the update request in a new conversation, but submitting it reported an error (submit rejected). Check the Agent panel: if it is already working, let it finish; if not, send it there, or stop it there and press Update LLM Wiki with Update anyway if Codebook still waits for it.',
    mayBeReplacedLater: true,
  })
  assert.deepEqual(sendTimedOut, {
    outcome: 'failed',
    reason:
      'Antigravity’s Agent panel did not confirm sending the generation request within 5 seconds. Check the Agent panel: if it is working, let it finish; if not, send it there or press Generate LLM Wiki with Generate anyway if Codebook still waits for it.',
    mayBeReplacedLater: true,
  })
})

// Value: protects=stalled getCommands() honors commandTimeoutMs and abort signal without hanging Stop or claiming a send; fails_when=getCommands() waits forever past commandTimeoutMs or abort; why_new=Cycle 0181 OCR Reviewer 2 finding; seam=handWikiRequestToAntigravity; no_claim=VS Code command registry
test('stalled getCommands respects abort and timeout without claiming a send', async () => {
  // Arrange & Act: abort while getCommands is pending
  const controller = new AbortController()
  const abortedPromise = handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: () => new Promise(() => {}),
    runCommand: async () => {},
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })
  controller.abort()
  const aborted = await abortedPromise

  // Arrange & Act: timeout while getCommands is pending
  const clock = createManualClock()
  const timedOutPromise = handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: () => new Promise(() => {}),
    runCommand: async () => {},
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  clock.advance(5_000)
  const timedOut = await timedOutPromise

  // Assert
  assert.deepEqual(aborted, { outcome: 'cancelled', wasSendInvoked: false })
  assert.deepEqual(timedOut, {
    outcome: 'failed',
    reason:
      'Antigravity’s Agent panel did not list editor commands within 5 seconds, so no request was sent. Check the Agent panel, then press Update LLM Wiki again.',
  })
})

// Value: protects=preflight command discovery bound so a stalled getCommands(true) at Generate or Update entry refuses cleanly instead of hanging wikiStart forever; fails_when=checkAntigravityWikiCommandsWithin waits indefinitely on a stalled lookup; why_new=Cycle 0181 Pass 1 review finding; seam=checkAntigravityWikiCommandsWithin; no_claim=VS Code command registry
test('checkAntigravityWikiCommandsWithin bounds stalled command lookup and returns a pre-send refusal', async () => {
  // Arrange
  const clock = createManualClock()

  // Act
  const pending = checkAntigravityWikiCommandsWithin({
    getCommands: () => new Promise(() => {}),
    runKind: 'generate',
    timeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  clock.advance(5_000)
  const reason = await pending

  // Assert
  assert.equal(
    reason,
    'Antigravity’s Agent panel did not list editor commands within 5 seconds, so no request was sent. Check the Agent panel, then press Generate LLM Wiki again.',
  )
})

// Value: protects=workspace folder-switch check between startNewConversation, addContext, and triggerSend so a folder switch mid-handoff never submits a request for the previous checkout; fails_when=triggerSend still runs after validateContext throws; why_new=Cycle 0181 Pass 1 Specialist review finding; seam=handWikiRequestToAntigravity; no_claim=VS Code workspaceFolder events
test('handWikiRequestToAntigravity stops before addContext and before triggerSend when validateContext throws after a folder switch', async () => {
  // Arrange: folder switches while startNewConversation is pending
  let isCurrent = true
  const callsAfterStart: string[] = []

  // Act
  const stoppedBeforeAdd = await handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => [
      ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
      ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      ANTIGRAVITY_TRIGGER_SEND_COMMAND,
    ],
    runCommand: async (command) => {
      callsAfterStart.push(command)
      if (command === ANTIGRAVITY_NEW_CONVERSATION_COMMAND) isCurrent = false
    },
    validateContext: () => {
      if (!isCurrent)
        throw new Error('The opened repository changed during the Wiki update.')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Arrange: folder switches while addContext is pending
  isCurrent = true
  const callsAfterAdd: string[] = []

  // Act
  const stoppedBeforeSend = await handWikiRequestToAntigravity({
    query: '/codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => [
      ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
      ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      ANTIGRAVITY_TRIGGER_SEND_COMMAND,
    ],
    runCommand: async (command) => {
      callsAfterAdd.push(command)
      if (command === ANTIGRAVITY_ADD_CONTEXT_COMMAND) isCurrent = false
    },
    validateContext: () => {
      if (!isCurrent)
        throw new Error('The opened repository changed during the Wiki update.')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(callsAfterStart, [ANTIGRAVITY_NEW_CONVERSATION_COMMAND])
  assert.deepEqual(stoppedBeforeAdd, {
    outcome: 'failed',
    reason: 'The opened repository changed during the Wiki update.',
  })
  assert.deepEqual(callsAfterAdd, [
    ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
    ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ])
  assert.deepEqual(stoppedBeforeSend, {
    outcome: 'failed',
    reason: 'The opened repository changed during the Wiki update.',
  })
})
