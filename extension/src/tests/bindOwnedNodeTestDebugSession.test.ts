import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { test } from 'node:test'

import type * as vscode from 'vscode'

import * as constants from '../constants'
import type * as BindModule from '../utils/bindOwnedNodeTestDebugSession'

import { loadModule } from './utils/loadModule'

/** The run that the session's root attach belongs to. */
const RUN_ID = '0f3c9a1e'

// Value: protects=a run binds its debugger within seconds also when its first request for the session's inspector proxy reaches js-debug before the session's target is attached, which js-debug leaves unanswered (3 of 12 headless runs, Cycle 0157): the request ends at its own short bound, so the binding's wait asks again; fails_when=that request waits the 20 s active bound, so the learner's run stands still that long before it goes on; no_claim=how often an editor's poll meets that moment, and the caller's wait, which asks again (ownedNodeTestRunBun.test.ts: a failed identity read is asked again).
test('a request for the debugger’s proxy that js-debug never answers ends at its short bound', async () => {
  // Arrange
  const { bindOwnedNodeTestDebugSession } = await loadModule<typeof BindModule>(
    resolve(__dirname, '../utils/bindOwnedNodeTestDebugSession.js'),
    {
      '../constants': { ...constants, DEBUG_PROXY_ANSWER_TIMEOUT_MS: 50 },
    },
  )
  const requests: string[] = []
  const session = {
    id: 'early-session',
    configuration: {
      type: 'pwa-node',
      name: `codebook node test ${RUN_ID}`,
      request: 'attach',
    },
    customRequest: (command: string): Promise<never> => {
      requests.push(command)
      return new Promise(() => {})
    },
  }

  // Act
  const refusal = await bindOwnedNodeTestDebugSession(
    session as unknown as vscode.DebugSession,
    RUN_ID,
    '/repo/packages/app',
    4343,
    // The run's cancellation, which ends a request without a bound of its own.
    AbortSignal.timeout(5_000),
    () => undefined,
  ).then(
    () => 'bound',
    (error: unknown) =>
      typeof error === 'object' && error !== null
        ? Reflect.get(error, 'message')
        : error,
  )

  // Assert
  assert.equal(refusal, 'Timed out waiting for owned Node test debugger proxy')
  assert.deepEqual(requests, ['requestCDPProxy'])
})
