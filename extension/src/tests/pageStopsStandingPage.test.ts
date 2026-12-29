import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PageStops } from '../configuredBrowserRun/pageStops'
import type { PageStopsHost } from '../configuredBrowserRun/pageStopsHost'
import type { PageWay } from '../configuredBrowserRun/pageWay'
import type { PageMoment } from '../utils/pageStopHitVerdictOf'

/** The part that names the page of a stop that waits for none, in a run whose browser stands where the test says. */
function standingAt(
  moment: PageMoment | undefined,
  origin: string | undefined,
): ReturnType<PageStops['standingPage']> {
  const host = {
    origin,
    operationsDispatched: 1,
    definition: { configuration: { entryPath: '/orders' } },
    pathMasking: () => ({ maskers: [], learnerSecrets: new Set() }),
  } as unknown as PageStopsHost
  const way = { moment: () => moment } as unknown as PageWay
  return new PageStops(host, way).standingPage({
    callFrames: [],
    reason: 'other',
  })
}

// Value: protects=code that two pages share runs while the next page is drawn, and the replay does not claim the page before; fails_when=the address alone is told as certain
test('a pause while the next page is drawn is not confirmed to belong to the page that stands', () => {
  // Act
  const page = standingAt(
    {
      address: 'http://localhost:3000/orders',
      ahead: 'http://localhost:3000/orders/new',
      hasMoved: true,
    },
    'http://localhost:3000',
  )

  // Assert
  assert.deepEqual(page, { path: '/orders', basis: 'unconfirmed' })
})

// Value: protects=a stop in the code of a module that the server runs for Codebook's own first request, in a run that also names pages; fails_when=the pause ends the run because no address stands yet
test('a pause before the browser opens names the entry page the run is on its way to', () => {
  // Act
  const page = standingAt(undefined, undefined)

  // Assert
  assert.deepEqual(page, { path: '/orders', basis: 'navigation' })
})
