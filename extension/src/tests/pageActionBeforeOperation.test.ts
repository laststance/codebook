import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { OPEN, pageStopsRun } from './utils/pageStopsRunHarness'

/** A run whose one press acts on its entry page and leads to the form. */
const pressOnTheList = (context: TestContext) =>
  pageStopsRun(context, {
    operations: [{ ...OPEN, page: '/orders' }],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })

/** Sends the press and gives what the run says when it refuses it. */
async function refusalOfPress(
  run: Awaited<ReturnType<typeof pressOnTheList>>,
): Promise<string | undefined> {
  run.run.action('op-1', 'repository-operation')
  await waitUntil(
    () => run.run.view().operationFailure,
    'the operation was refused',
    15_000,
  )
  return run.run.view().failures[0]
}

// Value: protects=an application that counts its visitors with a server action, whose service behind it is not reachable, still takes the learner's press, as it does from a person; fails_when=the action without an answer counts as a way to another page for ever, and the run ends with "it declares the page /orders, and after 10 s the browser still shows /orders"
test('an operation is sent once the wait is over although an action of the page is never answered', async (context) => {
  // Arrange
  const run = await pressOnTheList(context)
  run.sendAction('41', '/orders')

  // Act
  const startedMs = performance.now()
  run.run.action('op-1', 'repository-operation')
  // The stop behind the press is placed once the page was waited for.
  await waitUntil(
    () => run.ownedBreakpointsRequested() === 1,
    'the stop was requested',
    15_000,
  )
  const waitedMs = performance.now() - startedMs
  run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
  await waitUntil(() => run.inputsSeen() === 1, 'the press was sent')

  // Assert
  // The action could have led away, so the press waited for it.
  assert.ok(waitedMs >= 9_900, `${waitedMs} ms`)
  assert.deepEqual([...run.run.view().failures], [])
  assert.deepEqual(run.journaled('operation.sent-beside-open-action'), [
    { operationIndex: 1, page: '/orders', openActions: 1 },
  ])
})

// Value: protects=no press goes into a page that is being left: the action that a page sent by itself said after some seconds where it leads; fails_when=the end of the wait lets the press go although the next page was named
test('an operation is not sent into a page that an action of its own leads away from', async (context) => {
  // Arrange
  const run = await pressOnTheList(context)
  const action = run.sendAction('41', '/orders')

  // Act
  const refused = refusalOfPress(run)
  await sleep(3_000)
  action.answer('/orders/new')
  const failure = await refused

  // Assert
  assert.equal(run.inputsSeen(), 0)
  assert.equal(
    failure,
    'OPERATION_PAGE_NOT_SHOWN: Operation 1 was not sent: it declares the page /orders, and after 10 s the browser shows /orders, and the page /orders/new that the application answered with has not come yet.',
  )
})

// Value: protects=no press goes into a page that an action of its own is leaving for another site, such as a sign-in service, whose address is told nowhere; fails_when=the answer that names the other site counts as none
test('an operation is not sent into a page that leaves for another site', async (context) => {
  // Arrange
  const run = await pressOnTheList(context)
  run.sendAction('41', '/orders').answer('https://pay.example.test/checkout')

  // Act
  const failure = await refusalOfPress(run)

  // Assert
  assert.equal(run.inputsSeen(), 0)
  assert.equal(
    failure,
    'OPERATION_PAGE_NOT_SHOWN: Operation 1 was not sent: it declares the page /orders, and after 10 s the browser shows /orders, and the application is on its way to another site.',
  )
})

// Value: protects=the same for an operation that names no page and acts on whatever stands there, as in a checkout whose steps follow each other closely; fails_when=only an operation with a page is kept back
test('an operation that names no page is not sent into one that leaves for another site either', async (context) => {
  // Arrange
  const run = await pageStopsRun(context, {
    operations: [OPEN],
    stopOperations: [1],
    stopPages: ['/orders/new'],
  })
  run.sendAction('41', '/orders').answer('https://pay.example.test/checkout')

  // Act
  run.run.action('op-1', 'repository-operation')
  await waitUntil(
    () => run.ownedBreakpointsRequested() === 1,
    'the stop was requested',
    15_000,
  )
  run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
  await waitUntil(
    () => run.run.view().operationFailure,
    'the operation was refused',
  )

  // Assert
  assert.equal(run.inputsSeen(), 0)
  assert.equal(
    run.run.view().failures[0],
    'OPERATION_DOCUMENT_CHANGED: Operation 1 (Open) was not sent: the application is on its way to another site.',
  )
})

// Value: protects=the journal names no operation as sent that never was; fails_when=the entry is written once the wait is over, before the control is looked for
test('an operation that fails before its input is not told as sent', async (context) => {
  // Arrange
  const run = await pressOnTheList(context)
  run.sendAction('41', '/orders')
  run.run.action('op-1', 'repository-operation')
  await waitUntil(
    () => run.ownedBreakpointsRequested() === 1,
    'the stop was requested',
    15_000,
  )

  // Act: the last step before the input fails.
  const steps = run.run as unknown as {
    armSecretGateIfRequired(): Promise<void>
  }
  steps.armSecretGateIfRequired = async (): Promise<void> => {
    throw new Error('The page answered nothing')
  }
  run.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
  await waitUntil(() => run.run.view().failures.length > 0, 'the run ended')

  // Assert
  assert.equal(run.inputsSeen(), 0)
  assert.deepEqual(run.journaled('operation.sent-beside-open-action'), [])
})

// Value: protects=the chat reads what keeps the application busy, where the right page stands there; fails_when=the refusal names the declared page as the wrong one
test('an operation whose page waits for another one names that request', async (context) => {
  // Arrange
  const run = await pressOnTheList(context)
  run.follow('41', '/orders/new')

  // Act
  const failure = await refusalOfPress(run)

  // Assert
  assert.equal(run.inputsSeen(), 0)
  assert.equal(
    failure,
    'OPERATION_PAGE_NOT_SHOWN: Operation 1 was not sent: it declares the page /orders, and after 10 s the browser shows /orders, and the application has not answered its request for /orders/new yet.',
  )
})
