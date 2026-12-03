import assert from 'node:assert/strict'
import { test } from 'node:test'

import { observeWebviewDelivery } from '../utils/observeWebviewDelivery'

/** Lets the transport's settlement callbacks run before the test reads the delivery. */
const settleTransportCallbacks = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve))

// Value: protects=a bounded wait for a webview message seeing the transport's own answer once it settles, and nothing before it; fails_when=the reader answers before the transport settled, so the wait goes on as if the message had arrived; no_claim=a fake webview stands in for VS Code's message transport, so this proves no delivery to a real webview; why_new=Cycle 0159 Task 0 (Fallow 3.52.0 clone group)
test('a posted message reads as not yet delivered until the webview takes it, then as accepted', async () => {
  // Arrange
  let settleMessage: (accepted: boolean) => void = () => undefined
  const postedMessages: unknown[] = []
  const webview = {
    postMessage: (message: unknown): Promise<boolean> => {
      postedMessages.push(message)
      return new Promise<boolean>((resolve) => {
        settleMessage = resolve
      })
    },
  }
  // Act
  const readDelivery = observeWebviewDelivery(webview, {
    type: 'codebook-focus',
  })
  const deliveryBeforeSettling = readDelivery()
  settleMessage(true)
  await settleTransportCallbacks()
  // Assert
  assert.deepEqual(postedMessages, [{ type: 'codebook-focus' }])
  assert.equal(deliveryBeforeSettling, undefined)
  assert.deepEqual(readDelivery(), { accepted: true })
})

// Value: protects=a message the webview refused reading as refused, which the Study turns into its "could not reach" refusal; fails_when=a refused message reads as accepted, so the Study waits for a receipt that never comes; no_claim=a fake webview stands in for VS Code's message transport; why_new=Cycle 0159 Task 0 (Fallow 3.52.0 clone group)
test('a message the webview refuses reads as not accepted', async () => {
  // Arrange
  const webview = {
    postMessage: (): Promise<boolean> => Promise.resolve(false),
  }
  // Act
  const readDelivery = observeWebviewDelivery(webview, {
    type: 'codebook-reading-pose',
  })
  await settleTransportCallbacks()
  // Assert
  assert.deepEqual(readDelivery(), { accepted: false })
})

// Value: protects=a failed transport handing its own error to the waiting caller; fails_when=the rejection is lost, so the caller waits until its deadline and names no cause; no_claim=a fake webview stands in for VS Code's message transport; why_new=Cycle 0159 Task 0 (Fallow 3.52.0 clone group)
test('a failed transport reads as its own error', async () => {
  // Arrange
  const transportFailure = new Error('Webview is disposed')
  const webview = {
    postMessage: (): Promise<boolean> => Promise.reject(transportFailure),
  }
  // Act
  const readDelivery = observeWebviewDelivery(webview, {
    type: 'codebook-focus',
  })
  await settleTransportCallbacks()
  // Assert
  assert.deepEqual(readDelivery(), { error: transportFailure })
})

// Value: protects=a webview that throws while the message is posted handing its throw to the caller at once, as the documented contract says, so the caller does not wait for a delivery that never started; fails_when=the throw is swallowed or turned into a delivery the reader reports later, so the caller waits until its deadline and names no cause; no_claim=a fake webview stands in for VS Code's message transport; why_new=Cycle 0159 review round (the synchronous throw of the helper's documented contract); seam=none
test('a webview that throws while a message is posted hands the throw to the caller', () => {
  // Arrange
  const webview = {
    postMessage: (): Promise<boolean> => {
      throw new Error('Webview is disposed')
    },
  }

  // Act
  const observing = () =>
    observeWebviewDelivery(webview, { type: 'codebook-focus' })

  // Assert
  assert.throws(observing, { message: 'Webview is disposed' })
})
