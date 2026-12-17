import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_PANEL_FOCUS_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
} from '../constants'
import { createExclusiveEditorPanelGuard } from '../utils/createExclusiveEditorPanelGuard'
import {
  checkDevinWikiCommandsWithin,
  describeDevinWikiHandOver,
  devinWikiUnavailableReason,
  handWikiRequestToDevin,
} from '../utils/handWikiRequestToDevin'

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

const ALL_DEVIN_COMMANDS = [
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
  DEVIN_PANEL_FOCUS_COMMAND,
] as const

// Value: protects=dynamic command availability checks in Devin Desktop so Codebook never appends a Wiki request onto an open conversation or user draft when openNewConversation or sendTextToChat is missing; fails_when=devinWikiUnavailableReason returns undefined while either required command is missing, or omits the /devin:codebook manual prompt; why_new=Cycle 0182 Devin Desktop Wiki hand-over; seam=pure helper; no_claim=real Devin Desktop extension registry
test('devinWikiUnavailableReason requires both Devin Local commands and names missing commands plus manual /devin:codebook prompt', () => {
  // Arrange & Act
  const available = devinWikiUnavailableReason(ALL_DEVIN_COMMANDS, 'generate')
  const missingStart = devinWikiUnavailableReason(
    [DEVIN_SEND_TEXT_TO_CHAT_COMMAND],
    'generate',
  )
  const missingBoth = devinWikiUnavailableReason(
    [DEVIN_PANEL_FOCUS_COMMAND],
    'update',
  )

  // Assert
  assert.equal(available, undefined)
  assert.equal(
    missingStart,
    'This version of Devin Desktop does not expose the Devin Local commands Codebook needs (devin.prioritized.chat.openNewConversation). If /devin:codebook is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask it: /devin:codebook Generate the LLM Wiki for this project',
  )
  assert.equal(
    missingBoth,
    'This version of Devin Desktop does not expose the Devin Local commands Codebook needs (devin.prioritized.chat.openNewConversation, devin.sendTextToChat). If /devin:codebook is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask it: /devin:codebook Update LLM Wiki for this project',
  )
})

// Value: protects=truthful Devin Desktop confirmation copy telling the learner Codebook prefills a fresh Devin Local conversation and they press Enter there to start it; fails_when=describeDevinWikiHandOver claims auto-send, omits Devin Local, or omits pressing Enter; why_new=Cycle 0182 plan review amendment 2; seam=pure helper; no_claim=modal rendering
test('describeDevinWikiHandOver names Devin Local, new conversation, history preservation, and pressing Enter for generate and update', () => {
  // Assert
  assert.equal(
    describeDevinWikiHandOver('generate'),
    'Codebook opens a new Devin Local conversation and prefills the generate request for this project (your existing conversations stay in history). Press Enter in Devin Local to start it.',
  )
  assert.equal(
    describeDevinWikiHandOver('update'),
    'Codebook opens a new Devin Local conversation and prefills the update request for this project (your existing conversations stay in history). Press Enter in Devin Local to start it.',
  )
})

// Value: protects=exact openNewConversation(false) -> sendTextToChat(query) ordering and 1-arg call shape in Devin Desktop (passing a 2nd label argument wraps text in a quote block instead of plain text, and omitting false attaches editor selection); fails_when=commands run out of order, false is omitted, a 2nd label argument is passed, or working outcome is not returned; why_new=Cycle 0182 E1 verified contract; seam=handWikiRequestToDevin; no_claim=Devin Desktop workbench internals
test('handWikiRequestToDevin executes openNewConversation(false) then sendTextToChat(query) with strictly one argument', async () => {
  // Arrange
  const calls: Array<{ command: string; args: unknown[] }> = []

  // Act
  const result = await handWikiRequestToDevin({
    query: '/devin:codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: async (command, ...args) => {
      calls.push({ command, args })
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(result, { outcome: 'working' })
  assert.deepEqual(calls, [
    { command: DEVIN_NEW_CONVERSATION_COMMAND, args: [false] },
    {
      command: DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
      args: ['/devin:codebook Update LLM Wiki for this project'],
    },
  ])
})

// Value: protects=exact Stop/Reload boundary before devin.sendTextToChat: aborting after openNewConversation(false) never invokes sendTextToChat and reports wasSendInvoked: false so the caller releases the marker cleanly; fails_when=sendTextToChat runs after abort or wasSendInvoked is true; why_new=Cycle 0182 plan review amendment 1; seam=handWikiRequestToDevin; no_claim=Devin Desktop internals
test('aborting after openNewConversation(false) and before sendTextToChat skips sendTextToChat and reports wasSendInvoked false', async () => {
  // Arrange
  const calls: string[] = []
  const controller = new AbortController()

  // Act
  const result = await handWikiRequestToDevin({
    query: '/devin:codebook Generate the LLM Wiki for this project',
    runKind: 'generate',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: async (command) => {
      calls.push(command)
      if (command === DEVIN_NEW_CONVERSATION_COMMAND) controller.abort()
    },
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(result, { outcome: 'cancelled', wasSendInvoked: false })
  assert.deepEqual(calls, [DEVIN_NEW_CONVERSATION_COMMAND])
})

// Value: protects=exact Stop/Reload boundary during devin.sendTextToChat: aborting while sendTextToChat is in flight reports wasSendInvoked: true so the caller keeps a bounded reservation; fails_when=wasSendInvoked is false once sendTextToChat was invoked; why_new=Cycle 0182 plan review amendment 1; seam=handWikiRequestToDevin; no_claim=Devin Desktop internals
test('aborting while sendTextToChat is in flight reports wasSendInvoked true', async () => {
  // Arrange
  const controller = new AbortController()

  // Act
  const result = await handWikiRequestToDevin({
    query: '/devin:codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: (command) => {
      if (command === DEVIN_SEND_TEXT_TO_CHAT_COMMAND) {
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

// Value: protects=pre-prefill failure vs at-prefill failure reservation boundary: failures in openNewConversation omit mayBeReplacedLater, whereas sendTextToChat throw or timeout sets mayBeReplacedLater: true; fails_when=pre-prefill failure keeps a reservation or sendTextToChat failure drops reservation protection; why_new=Cycle 0182 plan review amendment 1; seam=handWikiRequestToDevin; no_claim=Devin Desktop internals
test('failures before sendTextToChat omit mayBeReplacedLater, while sendTextToChat throw or timeout sets mayBeReplacedLater true', async () => {
  // Arrange
  const clock = createManualClock()

  // Act: openNewConversation throws -> nothing placed
  const openFailed = await handWikiRequestToDevin({
    query: '/devin:codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: async (command) => {
      if (command === DEVIN_NEW_CONVERSATION_COMMAND)
        throw new Error('sidebar closed')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Act: sendTextToChat throws -> draft may already be in composer
  const prefillThrew = await handWikiRequestToDevin({
    query: '/devin:codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: async (command) => {
      if (command === DEVIN_SEND_TEXT_TO_CHAT_COMMAND)
        throw new Error('composer rejected')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Act: sendTextToChat times out -> draft may already be in composer
  const prefillTimeoutPromise = handWikiRequestToDevin({
    query: '/devin:codebook Generate the LLM Wiki for this project',
    runKind: 'generate',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: (command) =>
      command === DEVIN_SEND_TEXT_TO_CHAT_COMMAND
        ? new Promise(() => {})
        : Promise.resolve(),
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  clock.advance(5_000)
  const prefillTimedOut = await prefillTimeoutPromise

  // Assert
  assert.deepEqual(openFailed, {
    outcome: 'failed',
    reason:
      'Devin Local could not start a new conversation (sidebar closed), so nothing was placed in Devin Local. Check Devin Local, then press Update LLM Wiki again.',
  })
  assert.deepEqual(prefillThrew, {
    outcome: 'failed',
    reason:
      'Devin Local reported an error while placing the update request (composer rejected). Check Devin Local: if the request is there and you want to run it, press Enter there; if not, clear or stop it there and press Update LLM Wiki with Update anyway if Codebook still waits for it.',
    mayBeReplacedLater: true,
  })
  assert.deepEqual(prefillTimedOut, {
    outcome: 'failed',
    reason:
      'Devin Local did not confirm placing the generation request within 5 seconds. Check Devin Local: if the request is there and you want to run it, press Enter there; if not, clear or stop it there and press Generate LLM Wiki with Generate anyway if Codebook still waits for it.',
    mayBeReplacedLater: true,
  })
})

// Value: protects=preflight command discovery bound so a stalled getCommands(true) in Devin Desktop refuses cleanly instead of hanging wikiStart forever; fails_when=checkDevinWikiCommandsWithin waits indefinitely on a stalled lookup; why_new=Cycle 0182; seam=checkDevinWikiCommandsWithin; no_claim=VS Code command registry
test('checkDevinWikiCommandsWithin bounds stalled command lookup and returns a pre-prefill refusal', async () => {
  // Arrange
  const clock = createManualClock()

  // Act
  const pending = checkDevinWikiCommandsWithin({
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
    'Devin Local did not list editor commands within 5 seconds, so nothing was placed in Devin Local. Check Devin Local, then press Generate LLM Wiki again.',
  )
})

// Value: protects=workspace folder-switch check before openNewConversation and before sendTextToChat so a folder switch mid-handoff never prefills a request for the previous checkout; fails_when=sendTextToChat still runs after validateContext throws; why_new=Cycle 0182; seam=handWikiRequestToDevin; no_claim=VS Code workspaceFolder events
test('handWikiRequestToDevin stops before sendTextToChat when validateContext throws after a folder switch', async () => {
  // Arrange
  let isCurrent = true
  const calls: string[] = []

  // Act
  const result = await handWikiRequestToDevin({
    query: '/devin:codebook Update LLM Wiki for this project',
    runKind: 'update',
    getCommands: async () => ALL_DEVIN_COMMANDS,
    runCommand: async (command) => {
      calls.push(command)
      if (command === DEVIN_NEW_CONVERSATION_COMMAND) isCurrent = false
    },
    validateContext: () => {
      if (!isCurrent)
        throw new Error('The opened repository changed during the Wiki update.')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(calls, [DEVIN_NEW_CONVERSATION_COMMAND])
  assert.deepEqual(result, {
    outcome: 'failed',
    reason: 'The opened repository changed during the Wiki update.',
  })
})

// Value: protects=Pass 1 Red Team [P2]: createExclusiveEditorPanelGuard distinguishes an actively running hand-over from a deferred command still unsettled after timeout/stop, showing stalled reload guidance while unsettled and restoring ordinary access once the deferred command settles; fails_when=stalled command still shows "Wait a moment" forever or guard stays stuck after settlement; why_new=Cycle 0182 Pass 1 review fix; seam=createExclusiveEditorPanelGuard; no_claim=Devin Desktop workbench internals
test('createExclusiveEditorPanelGuard shows active busy sentence while running, stalled reload guidance after caller times out with unsettled command, and restores access on settle', async () => {
  // Arrange
  let releaseDeferred: (() => void) | undefined
  const guard = createExclusiveEditorPanelGuard(
    (command) => {
      if (command === DEVIN_SEND_TEXT_TO_CHAT_COMMAND)
        return new Promise<void>((resolve) => {
          releaseDeferred = resolve
        })
      return Promise.resolve()
    },
    'Active busy sentence.',
    'Stalled reload sentence.',
  )
  const clock = createManualClock()

  // Act 1: active hand-over holds active busy sentence
  const timedOutHandOver = guard.runExclusive((runCommand) =>
    handWikiRequestToDevin({
      query: '/devin:codebook Update LLM Wiki for this project',
      runKind: 'update',
      getCommands: async () => ALL_DEVIN_COMMANDS,
      runCommand,
      signal: new AbortController().signal,
      commandTimeoutMs: 5_000,
      sleep: sleepOnClock(clock),
    }),
  )
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(guard.isBusy(), true)
  assert.equal(guard.busyReason(), 'Active busy sentence.')
  await assert.rejects(() => guard.runExclusive(async () => 'concurrent'), {
    message: 'Active busy sentence.',
  })

  // Act 2: timeout ends the caller while sendTextToChat stays unsettled -> stalled reload guidance
  clock.advance(5_000)
  const handOverOutcome = await timedOutHandOver
  assert.equal(handOverOutcome.outcome, 'failed')
  assert.equal(guard.isBusy(), true)
  assert.equal(guard.busyReason(), 'Stalled reload sentence.')
  await assert.rejects(() => guard.runExclusive(async () => 'after-timeout'), {
    message: 'Stalled reload sentence.',
  })

  // Act 3: settling the deferred command restores ordinary access
  releaseDeferred?.()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(guard.isBusy(), false)
  assert.equal(guard.busyReason(), undefined)
  assert.equal(await guard.runExclusive(async () => 'recovered'), 'recovered')
})
