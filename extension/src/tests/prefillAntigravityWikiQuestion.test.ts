import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
} from '../constants'
import { prefillAntigravityWikiQuestion } from '../utils/prefillAntigravityWikiQuestion'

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

// Value: protects=Antigravity Browser Q&A prefills a fresh Agent-panel conversation without auto-sending (never invoking triggerSend) and returns a truthful hand-over message; fails_when=triggerSend is invoked, startNewConversation is skipped, or handoff text changes; why_new=Cycle 0181 Browser Q&A hand-over; seam=prefillAntigravityWikiQuestion; no_claim=Jetski panel UI
test('prefillAntigravityWikiQuestion opens a fresh conversation, inserts the query, never invokes triggerSend, and returns the handoff sentence', async () => {
  // Arrange
  const calls: Array<{ command: string; args: unknown[] }> = []

  // Act
  const answer = await prefillAntigravityWikiQuestion({
    query: '/codebook Question: How does auth work?',
    getCommands: async () => [
      ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
      ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      ANTIGRAVITY_TRIGGER_SEND_COMMAND,
    ],
    runCommand: async (command, ...args) => {
      calls.push({ command, args })
    },
    verifyStillValid: async () => {},
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
  })

  // Assert
  assert.deepEqual(answer, {
    handoff:
      'Antigravity exposes no model to the Wiki reader. Your question is ready in Antigravity’s Agent panel. Send it there for a source-cited answer.',
  })
  assert.deepEqual(calls, [
    { command: ANTIGRAVITY_NEW_CONVERSATION_COMMAND, args: [] },
    {
      command: ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      args: ['/codebook Question: How does auth work?'],
    },
  ])
})

// Value: protects=Antigravity Browser Q&A never appends onto an existing conversation or draft when startNewConversation or addContext is missing; fails_when=prefillAntigravityWikiQuestion runs addContext without startNewConversation; why_new=Cycle 0181 plan review amendment 2; seam=prefillAntigravityWikiQuestion; no_claim=Jetski registry
test('prefillAntigravityWikiQuestion refuses cleanly without touching the panel when startNewConversation or addContext is absent', async () => {
  // Arrange
  const calls: string[] = []

  // Act & Assert
  await assert.rejects(
    () =>
      prefillAntigravityWikiQuestion({
        query: '/codebook Question: How does auth work?',
        getCommands: async () => [ANTIGRAVITY_ADD_CONTEXT_COMMAND],
        runCommand: async (command) => {
          calls.push(command)
        },
        verifyStillValid: async () => {},
        signal: new AbortController().signal,
        commandTimeoutMs: 5_000,
      }),
    /does not expose the Agent panel commands to prefill it/,
  )
  assert.deepEqual(calls, [])
})

// Value: protects=workspace-switch and tab-close revalidation between startNewConversation and addContext so a switched checkout or closed browser tab never injects text into the Agent panel; fails_when=addContext still runs after verifyStillValid rejects; why_new=Cycle 0181 plan review amendment 4; seam=prefillAntigravityWikiQuestion; no_claim=browser fetch cancellation
test('prefillAntigravityWikiQuestion revalidates before addContext and never inserts text after workspace switch or timeout', async () => {
  // Arrange: workspace switches right after startNewConversation
  let isWorkspaceCurrent = true
  const calls: string[] = []

  // Act & Assert: workspace switch blocks addContext
  await assert.rejects(
    () =>
      prefillAntigravityWikiQuestion({
        query: '/codebook Question: How does auth work?',
        getCommands: async () => [
          ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
          ANTIGRAVITY_ADD_CONTEXT_COMMAND,
        ],
        runCommand: async (command) => {
          calls.push(command)
          if (command === ANTIGRAVITY_NEW_CONVERSATION_COMMAND)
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
  assert.deepEqual(calls, [ANTIGRAVITY_NEW_CONVERSATION_COMMAND])

  // Arrange & Act: addContext times out
  const clock = createManualClock()
  const timedOut = prefillAntigravityWikiQuestion({
    query: '/codebook Question: How does auth work?',
    getCommands: async () => [
      ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
      ANTIGRAVITY_ADD_CONTEXT_COMMAND,
    ],
    runCommand: (command) =>
      command === ANTIGRAVITY_ADD_CONTEXT_COMMAND
        ? new Promise(() => {})
        : Promise.resolve(),
    verifyStillValid: async () => {},
    signal: new AbortController().signal,
    commandTimeoutMs: 5_000,
    sleep: sleepOnClock(clock),
  })
  await new Promise((resolve) => setImmediate(resolve))
  clock.advance(5_000)

  // Assert
  await assert.rejects(
    () => timedOut,
    /Antigravity’s Agent panel did not prefill the question in time/,
  )
})
