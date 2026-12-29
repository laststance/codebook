import assert from 'node:assert/strict'
import { test } from 'node:test'

import { interceptedRouteOf } from '../utils/interceptedRouteOf'

for (const [route, shown] of [
  ['/feed/(.)photo/[id]', '/feed/photo/[id]'],
  ['/feed/(..)photo/[id]', '/photo/[id]'],
  ['/shop/items/(..)(..)cart', '/cart'],
  ['/a/b/c/(...)login', '/login'],
  ['/orders/[id]', '/orders/[id]'],
  ['/', '/'],
] as const)
  // Value: protects=a page that opens over another one is known by the address the browser shows; fails_when=a marker climbs too far or not far enough
  test(`Next's route ${route} is shown at ${shown}`, () => {
    // Act
    const address = interceptedRouteOf(route)

    // Assert
    assert.equal(address, shown)
  })
