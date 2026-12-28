import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  LARAVEL_ORIGIN,
  laravelRunHarness,
  pausedAt,
  pressAndLeavePageStop,
  type LaravelRunHarness,
} from './utils/laravelRunHarness'
import { ADD } from './utils/routeHandlerRunHarness'

/** A press after the first one. */
const SAVE: RepositoryOperation = {
  kind: 'click',
  title: 'Save',
  selector: '#save',
}

/** The page's main frame commits a new document, as after a form without scripts, and parses Vite's modules anew. */
function loadDocument(harness: LaravelRunHarness, path: string): void {
  harness.emitPageEvent('Page.frameNavigated', {
    frame: { id: 'main', url: `${LARAVEL_ORIGIN}${path}`, loaderId: path },
  })
  harness.announceScript('after-load', 'http://127.0.0.1:4321/src/theme.ts')
}

// Value: protects=a classic form of Laravel, whose answer is a redirect to the next page, is followed to its result, with the PHP that serves the form in between; fails_when=the new document or the modules it loads again end the run, as a reload of a Vite page does; no_claim=a real browser's form
test('a form that loads a new document as the last operation is followed to its result', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const form = harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/orders', { type: 'Document' }),
  )
  const pause = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause.pause)
  await form
  // Act
  loadDocument(harness, '/orders/61')
  await waitUntil(
    () => ['completed', 'failed'].includes(harness.run.view().status),
    'the end of the run',
  )
  // Assert
  const view = harness.run.view()
  assert.deepEqual([...view.failures], [])
  assert.equal(view.status, 'completed')
  assert.equal(pause.apiRequest?.state, 'attributed')
  assert.ok(
    view.events.some(
      ({ type }) => type === 'page.navigated-after-last-operation',
    ),
  )
})

// Value: protects=a second operation is never sent to a page the learner did not mean; fails_when=a new document between two operations is followed silently or told as a reload of Vite; no_claim=a client-side visit of Inertia, which loads no document
test('a new document between two operations ends the run before the next one is sent', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    operations: [ADD, SAVE],
    stops: [{ participant: 'server', after: 2 }],
  })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Act
  loadDocument(harness, '/orders/61')
  await waitUntil(() => harness.run.view().status === 'failed', 'the refusal')
  // Assert
  assert.match(
    harness.run.view().failures[0] ?? '',
    /^NAVIGATION_BEFORE_LAST_OPERATION: The page loaded a new document after operation 1 and before operation 2 could be sent/,
  )
})

// Value: protects=the page that Vite reloads once after its first optimizer run is the page the learner's stops stand in; fails_when=the reload before the first operation ends the run or leaves the stops bound to the scripts of the page before; no_claim=when Vite's optimizer reloads
test('a reload of the page by Vite before the first operation starts the stops again', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    extra: { reloadDuringEntryLoad: true },
  })
  // Act
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Assert
  assert.deepEqual([...harness.run.view().failures], [])
  assert.deepEqual(
    harness.run
      .view()
      .events.filter(({ type }) =>
        ['page.generation-started', 'source.resealed'].includes(type),
      )
      .map(({ type }) => type),
    ['page.generation-started', 'source.resealed'],
  )
})
