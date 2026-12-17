import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
} from '../constants'
import { prefillDevinWikiQuestion } from '../utils/prefillDevinWikiQuestion'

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

// Value: protects=Devin Desktop Browser Q&A prepares the Devin skill (when provided), opens a fresh Devin Local conversation with false (no editor selection), prefills the query with strictly 1 argument, and returns the truthful Devin Local hand-over message; fails_when=commands run out of order, prepareSkill is skipped, a 2nd argument is passed to sendTextToChat, or handoff text changes; why_new=Cycle 0182 plan review amendment 4; seam=prefillDevinWikiQuestion; no_claim=Devin Local UI
test('prefillDevinWikiQuestion prepares the skill, calls openNewConversation(false) then sendTextToChat(query), and returns the Devin Local handoff sentence', async () => {
  // Arrange
  const events: Array<string | { command: string; args: unknown[] }> = []

  // Act
  const answer = await prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does /codebook routing work?',
    getCommands: async () => [
      DEVIN_NEW_CONVERSATION_COMMAND,
      DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    ],
    runCommand: async (command, ...args) => {
      events.push({ command, args })
    },
    verifyStillValid: async () => {},
    prepareSkill: async () => {
      events.push('prepareSkill')
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(answer, {
    handoff:
      'Devin Desktop exposes no model to the Wiki reader. Your question is ready in Devin Local. Send it there for a source-cited answer.',
  })
  assert.deepEqual(events, [
    'prepareSkill',
    { command: DEVIN_NEW_CONVERSATION_COMMAND, args: [false] },
    {
      command: DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
      args: ['/devin:codebook Question: How does /codebook routing work?'],
    },
  ])
})

// Value: protects=Devin Desktop Browser Q&A never touches disk (prepareSkill) or Devin Local when either openNewConversation or sendTextToChat is missing; fails_when=prepareSkill runs or sendTextToChat appends onto an open session when openNewConversation is missing; why_new=Cycle 0182; seam=prefillDevinWikiQuestion; no_claim=Devin Desktop command registry
test('prefillDevinWikiQuestion refuses cleanly without preparing skill or touching Devin Local when required commands are absent', async () => {
  // Arrange
  const calls: string[] = []

  // Act & Assert
  await assert.rejects(
    () =>
      prefillDevinWikiQuestion({
        query: '/devin:codebook Question: How does auth work?',
        getCommands: async () => [DEVIN_SEND_TEXT_TO_CHAT_COMMAND],
        runCommand: async (command) => {
          calls.push(command)
        },
        verifyStillValid: async () => {},
        prepareSkill: async () => {
          calls.push('prepareSkill')
        },
        signal: new AbortController().signal,
        commandTimeoutMs: 5_000,
      }),
    /does not expose the Devin Local commands to prefill it\. If \/devin:codebook is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask your question there with \/devin:codebook\./,
  )
  assert.deepEqual(calls, [])
})

// Value: protects=first-use Browser Q&A surfaces skill conflicts or window refusals cleanly without opening a conversation or staging an unusable /devin:codebook draft; fails_when=openNewConversation or sendTextToChat runs after prepareSkill rejects; why_new=Cycle 0182 plan review amendment 4; seam=prefillDevinWikiQuestion; no_claim=skill deployment filesystem checks
test('prefillDevinWikiQuestion stops without opening a conversation when prepareSkill fails', async () => {
  // Arrange
  const calls: string[] = []

  // Act & Assert
  await assert.rejects(
    () =>
      prefillDevinWikiQuestion({
        query: '/devin:codebook Question: How does auth work?',
        getCommands: async () => [
          DEVIN_NEW_CONVERSATION_COMMAND,
          DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
        ],
        runCommand: async (command) => {
          calls.push(command)
        },
        verifyStillValid: async () => {},
        prepareSkill: async () => {
          throw new Error(
            'Devin Desktop skill already exists and is not owned by Codebook.',
          )
        },
        signal: new AbortController().signal,
        commandTimeoutMs: 5_000,
      }),
    /not owned by Codebook/,
  )
  assert.deepEqual(calls, [])
})

// Value: protects=workspace-switch and timeout revalidation before sendTextToChat so a switched checkout or stalled command never injects text into Devin Local; fails_when=sendTextToChat runs after verifyStillValid rejects or timeout hangs; why_new=Cycle 0182; seam=prefillDevinWikiQuestion; no_claim=browser fetch cancellation
test('prefillDevinWikiQuestion revalidates after prepareSkill and openNewConversation and bounds command timeouts', async () => {
  // Arrange: workspace switches during openNewConversation
  let isWorkspaceCurrent = true
  const calls: string[] = []

  // Act & Assert: workspace switch blocks sendTextToChat
  await assert.rejects(
    () =>
      prefillDevinWikiQuestion({
        query: '/devin:codebook Question: How does auth work?',
        getCommands: async () => [
          DEVIN_NEW_CONVERSATION_COMMAND,
          DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
        ],
        runCommand: async (command) => {
          calls.push(command)
          if (command === DEVIN_NEW_CONVERSATION_COMMAND)
            isWorkspaceCurrent = false
        },
        verifyStillValid: async () => {
          if (!isWorkspaceCurrent)
            throw new Error('The opened repository changed. Reopen its Wiki.')
        },
        signal: new AbortController().signal,
        commandTimeoutMs: 5_000,
      }),
    /The opened repository changed\. Reopen its Wiki\./,
  )
  assert.deepEqual(calls, [DEVIN_NEW_CONVERSATION_COMMAND])

  // Arrange & Act: sendTextToChat times out
  const clock = createManualClock()
  const timedOut = prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does auth work?',
    getCommands: async () => [
      DEVIN_NEW_CONVERSATION_COMMAND,
      DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    ],
    runCommand: (command) =>
      command === DEVIN_SEND_TEXT_TO_CHAT_COMMAND
        ? new Promise(() => {})
        : Promise.resolve(),
    verifyStillValid: async () => {},
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  clock.advance(5_000)

  // Assert: sendTextToChat timeout explicitly warns that the draft may still arrive so the learner inspects Devin Local before typing
  await assert.rejects(
    () => timedOut,
    /Devin Local did not confirm placing the question in time; the draft may still appear there\. Check Devin Local before typing or pressing Enter, or ask your question there with \/devin:codebook\./,
  )

  // Arrange & Act: openNewConversation timeout warns that a fresh conversation may still open and advises waiting or reloading before typing
  const startClock = createManualClock()
  const startTimedOut = prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does auth work?',
    getCommands: async () => [
      DEVIN_NEW_CONVERSATION_COMMAND,
      DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    ],
    runCommand: (command) =>
      command === DEVIN_NEW_CONVERSATION_COMMAND
        ? new Promise(() => {})
        : Promise.resolve(),
    verifyStillValid: async () => {},
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(startClock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  startClock.advance(5_000)

  // Assert
  await assert.rejects(
    () => startTimedOut,
    /Devin Local did not confirm starting a new conversation in time; a fresh conversation may still open there\. Wait for it or reload this window \(Developer: Reload Window\) before typing, then ask your question in Devin Local with \/devin:codebook\./,
  )

  // Arrange & Act: getCommands timeout keeps the immediate manual fallback (naming Set Up AI Chat if the skill is not installed yet)
  const listClock = createManualClock()
  const listTimedOut = prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does auth work?',
    getCommands: () => new Promise(() => {}),
    runCommand: async () => {},
    verifyStillValid: async () => {},
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(listClock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  listClock.advance(5_000)

  // Assert
  await assert.rejects(
    () => listTimedOut,
    /Devin Local did not list editor commands in time\. If \/devin:codebook is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask your question there with \/devin:codebook\./,
  )
})

// Value: protects=signal abort while openNewConversation is still pending so closing the browser tab rejects promptly and never calls sendTextToChat once openNewConversation settles; fails_when=prefill waits for openNewConversation or calls sendTextToChat after abort; why_new=Cycle 0182; seam=prefillDevinWikiQuestion; no_claim=browser fetch cancellation
test('prefillDevinWikiQuestion rejects immediately on signal abort while openNewConversation is pending and never invokes sendTextToChat', async () => {
  // Arrange
  const controller = new AbortController()
  const calls: string[] = []
  let releaseStart: (() => void) | undefined

  // Act
  const pending = prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does auth work?',
    getCommands: async () => [
      DEVIN_NEW_CONVERSATION_COMMAND,
      DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    ],
    runCommand: (command) => {
      calls.push(command)
      if (command === DEVIN_NEW_CONVERSATION_COMMAND)
        return new Promise<void>((resolve) => {
          releaseStart = resolve
        })
      return Promise.resolve()
    },
    verifyStillValid: async () => {},
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(releaseStart, 'openNewConversation should be pending')
  controller.abort()

  // Assert
  await assert.rejects(() => pending, { name: 'AbortError' })
  releaseStart()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(calls, [DEVIN_NEW_CONVERSATION_COMMAND])
})

// Value: protects=CodeRabbit PR #457 Minor: verifyStillValid() (e.g. a stalled filesystem realpath) is bounded by commandTimeoutMs and the browser AbortSignal across every check in runBoundedPanelQuestionPrefill so a hung filesystem or closed tab releases the panel guard cleanly without calling sendTextToChat; fails_when=stalled verifyStillValid hangs past timeout or ignores signal abort; why_new=Cycle 0182 CodeRabbit review fix; seam=prefillDevinWikiQuestion / runBoundedPanelQuestionPrefill; no_claim=OS filesystem stall
test('prefillDevinWikiQuestion bounds stalled verifyStillValid by timeout and browser abort signal without calling sendTextToChat', async () => {
  // Arrange 1: timeout during final verifyStillValid right after openNewConversation(false)
  const clock = createManualClock()
  const timeoutCalls: string[] = []
  let verifyCount = 0
  const timedOut = prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does auth work?',
    getCommands: async () => [
      DEVIN_NEW_CONVERSATION_COMMAND,
      DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    ],
    runCommand: async (command) => {
      timeoutCalls.push(command)
    },
    verifyStillValid: () => {
      verifyCount += 1
      return verifyCount === 3 ? new Promise(() => {}) : Promise.resolve()
    },
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  clock.advance(5_000)

  // Assert 1
  await assert.rejects(
    () => timedOut,
    /Devin Local did not confirm the repository is still open in time/,
  )
  assert.deepEqual(timeoutCalls, [DEVIN_NEW_CONVERSATION_COMMAND])

  // Arrange 2: abort during stalled verifyStillValid rejects with AbortError immediately
  const controller = new AbortController()
  const abortCalls: string[] = []
  let abortVerifyCount = 0
  const aborted = prefillDevinWikiQuestion({
    query: '/devin:codebook Question: How does auth work?',
    getCommands: async () => [
      DEVIN_NEW_CONVERSATION_COMMAND,
      DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    ],
    runCommand: async (command) => {
      abortCalls.push(command)
    },
    verifyStillValid: () => {
      abortVerifyCount += 1
      return abortVerifyCount === 3 ? new Promise(() => {}) : Promise.resolve()
    },
    signal: controller.signal,
    commandTimeoutMs: 5_000,
  })
  await new Promise((resolve) => setImmediate(resolve))
  controller.abort()

  // Assert 2
  await assert.rejects(() => aborted, { name: 'AbortError' })
  assert.deepEqual(abortCalls, [DEVIN_NEW_CONVERSATION_COMMAND])
})
