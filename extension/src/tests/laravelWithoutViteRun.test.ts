import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LaravelServer } from '../laravelRunTypes'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  LARAVEL_ORIGIN,
  laravelRunHarness,
  pausedAt,
  pressAndLeavePageStop,
} from './utils/laravelRunHarness'

// Value: protects=a plain form of an application without a Vite, whose answer is a new page with the same script, is followed to its result; fails_when=the new document or the script it loads again ends the run, because only a page with Vite's modules was followed; no_claim=a real browser's form
test('a form of a page without a Vite that loads a new document is followed to its result', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, { scriptsFrom: 'public' })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const form = harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/orders', { type: 'Document' }),
  )
  const { pause } = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause)
  await form
  // Act
  harness.emitPageEvent('Page.frameNavigated', {
    frame: {
      id: 'main',
      url: `${LARAVEL_ORIGIN}/orders/61`,
      loaderId: '/orders/61',
    },
  })
  harness.announceScript('after-load', 'http://127.0.0.1:4321/src/theme.ts')
  await waitUntil(
    () => ['completed', 'failed'].includes(harness.run.view().status),
    'the end of the run',
  )
  // Assert
  const { failures, status, laravel } = harness.run.view()
  assert.deepEqual([...failures], [])
  assert.equal(status, 'completed')
  assert.equal(laravel?.origin, LARAVEL_ORIGIN)
  assert.equal(laravel?.viteOrigin, undefined)
})

// Value: protects=a learner whose application never answers reads which step took the time, and nothing of a Vite that nobody started; fails_when=the end of the setup names Vite, its dependency cache or its code, or no step at all; no_claim=how long an application may take
test('a page without a Vite that is not ready in time names the step and no Vite', async (context) => {
  // Arrange
  let isWaiting = false
  const harness = await laravelRunHarness(context, {
    scriptsFrom: 'public',
    parts: (parts) => ({
      ...parts,
      createServer: (input): LaravelServer =>
        Object.assign(parts.createServer(input), {
          start: (signal: AbortSignal): Promise<void> => {
            isWaiting = true
            return new Promise((_resolve, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason))
            })
          },
        }),
    }),
  })
  const preparing = harness.run.prepare().catch(() => undefined)
  await waitUntil(() => isWaiting, 'the start of PHP')
  // Act: the harness gives a setup five minutes.
  harness.advance(300_000)
  await preparing
  // Assert
  assert.equal(
    harness.run.view().failures[0],
    'Repository setup deadline exceeded while waiting for the server to answer the entry page',
  )
})
