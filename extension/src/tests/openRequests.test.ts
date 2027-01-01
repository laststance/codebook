import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'

import { OpenRequests } from '../configuredBrowserRun/openRequests'
import type { Cdp } from '../runtimeSupport/cdp'

/** Follows the requests of a page of a made-up shop, which the test sends and ends itself. */
function shopRequests() {
  const listeners = new Map<string, (event: unknown) => void>()
  const openRequests = new OpenRequests(
    (origin) => origin === 'http://localhost:3000',
  )
  const names = openRequests.watch({
    on: (name: string, listener: (event: unknown) => void) => {
      listeners.set(name, listener)
    },
  } as unknown as Pick<Cdp, 'on'>)
  return {
    openRequests,
    names,
    send: (requestId: string, url: string): void =>
      listeners.get('Network.requestWillBeSent')!({
        requestId,
        request: { url },
      }),
    end: (
      name: 'Network.loadingFinished' | 'Network.loadingFailed',
      requestId: string,
    ): void => listeners.get(name)!({ requestId }),
  }
}

// Value: protects=the wait for what an effect calls on the server: the page is quiet only once every request to the application has its whole answer; fails_when=the first answer ends the wait while another request is open
test('the page is quiet once its last open request to the application has ended', async () => {
  // Arrange
  const shop = shopRequests()
  shop.send('1', 'http://localhost:3000/orders')
  shop.send('2', 'http://localhost:3000/api/orders')
  await sleep(30)

  // Act
  shop.end('Network.loadingFinished', '1')
  const whileOneIsOpen = shop.openRequests.quietMs()
  shop.end('Network.loadingFinished', '2')
  const atTheEnd = shop.openRequests.quietMs()
  await sleep(30)
  const later = shop.openRequests.quietMs()

  // Assert
  assert.equal(whileOneIsOpen, 0)
  assert.ok(atTheEnd < 30, `quiet counts from the last end: ${atTheEnd}`)
  assert.ok(later >= 25, `quiet goes on: ${later}`)
  assert.deepEqual(shop.names, [
    'Network.requestWillBeSent',
    'Network.loadingFinished',
    'Network.loadingFailed',
  ])
})

// Protects from: a run that waits its whole time because the page cancelled a request, as React does with an effect that runs twice.
test('a request that the page cancelled is open no more', () => {
  // Arrange
  const shop = shopRequests()
  shop.send('1', 'http://localhost:3000/api/orders')

  // Act
  shop.end('Network.loadingFailed', '1')

  // Assert
  assert.ok(shop.openRequests.quietMs() > 0)
})

// Protects from: a run that waits its whole time because the page keeps a connection to someone else's server open, such as one that counts visits.
test('a request to another address than the application’s keeps nobody waiting', async () => {
  // Arrange
  const shop = shopRequests()
  await sleep(5)

  // Act
  shop.send('1', 'https://visits.example/stream')
  shop.send('2', 'data:image/png;base64,AAAA')

  // Assert
  assert.ok(shop.openRequests.quietMs() > 0)
})
