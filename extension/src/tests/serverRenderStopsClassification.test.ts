import assert from 'node:assert/strict'
import { test } from 'node:test'

import { entryRoutePatternOf } from '../utils/entryRoutePatternOf'
import { isBrowserOnEntryRoute } from '../utils/isBrowserOnEntryRoute'
import { isReactServerCopyUrl } from '../utils/isReactServerCopyUrl'
import { renderedRouteOf } from '../utils/renderedRouteOf'
import { serverExecutionOfScriptUrl } from '../utils/serverExecutionOfScriptUrl'
import {
  serverRenderHitVerdictOf,
  type ServerRenderHit,
} from '../utils/serverRenderHitVerdictOf'
import { stopSetOf } from '../utils/stopSetOf'

/** A hit in the entry route's first render; each test changes the field it is about. @example hitOf({ group: 1 }) */
function hitOf(change: Partial<ServerRenderHit>): ServerRenderHit {
  return {
    isReactCopyAtOwnedStop: false,
    stopAlreadyPaused: false,
    renderedRoute: { state: 'read', route: '/reception' },
    entryPattern: '/reception',
    browserOnEntryRoute: true,
    group: 0,
    ...change,
  }
}

// Value: protects=AC 17 route comparison: the manifest key of a page in a route group is compared in the work store's URL form; fails_when=the group segment stays in the pattern; no_claim=a real manifest (spike s07-cdg logged the store values /reception, /reception/bookings, /reception/bookings/[id]/edit and /)
test('the entry pattern of a page in a route group is the URL form without the group', () => {
  // Arrange, Act, Assert
  assert.equal(entryRoutePatternOf('/reception/(calendar)/page'), '/reception')
  assert.equal(
    entryRoutePatternOf('/reception/bookings/[id]/edit/page'),
    '/reception/bookings/[id]/edit',
  )
  assert.equal(entryRoutePatternOf('/page'), '/')
  assert.equal(entryRoutePatternOf('/api/hello/route'), undefined)
})

// Value: protects=AC 17: a dynamic segment matches as a segment and a query never decides which route the browser is on; fails_when=a concrete id is compared as text or the query joins the path; no_claim=none beyond protects
test('the browser is on the entry route by Next precedence, never by query', () => {
  // Arrange
  const pattern = '/reception/bookings/[id]/edit'
  // Act, Assert
  assert.equal(
    isBrowserOnEntryRoute(
      'http://localhost:3000/reception/bookings/abc/edit?query=x',
      pattern,
    ),
    true,
  )
  assert.equal(
    isBrowserOnEntryRoute('http://localhost:3000/reception/bookings', pattern),
    false,
  )
  assert.equal(
    isBrowserOnEntryRoute(
      'http://localhost:3000/login?next=/reception',
      '/reception',
    ),
    false,
  )
  assert.equal(
    isBrowserOnEntryRoute(
      'http://localhost:3000/reception?query=de',
      '/reception',
    ),
    true,
  )
})

// Value: protects=AC 16/17 entry hit verdicts: the entry route's hit pauses with its attribution, group 0 as entry-load and group k as after-operation; fails_when=group 0 reads after-operation or the entry route's hit is resumed; no_claim=none beyond protects
test('an entry-route hit pauses with entry-load in group 0 and after-operation in a later group', () => {
  // Arrange, Act, Assert
  assert.deepEqual(serverRenderHitVerdictOf(hitOf({ group: 0 })), {
    action: 'pause',
    attribution: 'entry-load',
  })
  assert.deepEqual(serverRenderHitVerdictOf(hitOf({ group: 2 })), {
    action: 'pause',
    attribution: 'after-operation',
  })
})

// Value: protects=AC 5/17: another route's hit is resumed and journaled with that route; fails_when=the hit pauses or the route is lost; no_claim=none beyond protects
test("another route's hit is resumed and names the route", () => {
  // Arrange, Act
  const verdict = serverRenderHitVerdictOf(
    hitOf({ renderedRoute: { state: 'read', route: '/reception/bookings' } }),
  )
  // Assert
  assert.deepEqual(verdict, {
    action: 'resume',
    event: 'breakpoint.other-route',
    route: '/reception/bookings',
  })
})

// Value: protects=D18: an unreadable route pauses unconfirmed only while the browser is on the entry route; fails_when=it pauses elsewhere or is resumed on the entry route; no_claim=none beyond protects
test('an unreadable route pauses unconfirmed on the entry route and is resumed elsewhere', () => {
  // Arrange
  const unreadable = { state: 'unreadable' } as const
  // Act, Assert
  assert.deepEqual(
    serverRenderHitVerdictOf(hitOf({ renderedRoute: unreadable })),
    { action: 'pause', attribution: 'unconfirmed' },
  )
  assert.deepEqual(
    serverRenderHitVerdictOf(
      hitOf({ renderedRoute: unreadable, browserOnEntryRoute: false }),
    ),
    { action: 'resume', event: 'breakpoint.unattributed-resumed' },
  )
})

// Value: protects=F1 and AC 16: a React copy hit at an owned position and a later hit of a stop that paused are resumed before any route is considered; fails_when=they pause; no_claim=none beyond protects
test('a React copy hit and a repeat hit are resumed whatever the route says', () => {
  // Arrange, Act, Assert
  assert.deepEqual(
    serverRenderHitVerdictOf(hitOf({ isReactCopyAtOwnedStop: true })),
    { action: 'resume', event: 'breakpoint.react-copy' },
  )
  assert.deepEqual(
    serverRenderHitVerdictOf(hitOf({ stopAlreadyPaused: true })),
    { action: 'resume', event: 'breakpoint.repeat-hit' },
  )
})

// Value: protects=F1: only the fabricated copies carry the React prefix; fails_when=the real module script is taken for a copy; no_claim=none beyond protects
test('only the scripts that React names after what it draws for are React copies', () => {
  // Arrange, Act, Assert
  // With cache components Next 16.5.3 draws for `Prerender` as well (19 of 35 copies, 2027-01-01).
  assert.equal(
    isReactServerCopyUrl(
      'about://React/Prerender/file:///shop/.next/dev/server/chunks/ssr/_a._.js?12',
    ),
    true,
  )
  assert.equal(
    isReactServerCopyUrl(
      'about://React/Server/webpack-internal:///(rsc)/./app/view/bookings/table.tsx?107',
    ),
    true,
  )
  assert.equal(
    isReactServerCopyUrl(
      'webpack-internal:///(rsc)/./app/view/bookings/table.tsx',
    ),
    false,
  )
  assert.equal(isReactServerCopyUrl(undefined), false)
})

// Value: protects=AC 8/X2: an (rsc) instance reads server-render and any other server layer server-action; fails_when=a shared-layer stop paused in (rsc) reads server-action; no_claim=none beyond protects
test('the execution label follows the layer of the paused script', () => {
  // Arrange, Act, Assert
  assert.equal(
    serverExecutionOfScriptUrl('webpack-internal:///(rsc)/./app/desk/data.ts'),
    'server-render',
  )
  assert.equal(
    serverExecutionOfScriptUrl(
      'webpack-internal:///(action-browser)/./app/desk/actions.ts',
    ),
    'server-action',
  )
})

// Value: protects=every stop of one operation is watched from its input on, of the page and of the server alike, and the next operation's are not; fails_when=a browser stop ends the set, so a stop that never runs costs the ones declared behind it, or a set spans two operations; no_claim=how the run arms the set
test('all stops of one operation form one set, whichever side runs them', () => {
  // Arrange
  const stops = [
    { participant: 'browser', group: 1 },
    { participant: 'server', group: 1 },
    { participant: 'browser', group: 1 },
    { participant: 'server', group: 2 },
  ] as const
  // Act, Assert
  assert.deepEqual(stopSetOf(stops, 0), [0, 1, 2])
  assert.deepEqual(stopSetOf(stops, 1), [1, 2])
  assert.deepEqual(stopSetOf(stops, 3), [3])
  assert.deepEqual(stopSetOf(stops, 4), [])
})

// Value: protects=D15: the entry load keeps its order: the server stops of the entry render form one set, a browser stop of the page load comes after them alone; fails_when=a browser stop of the page load is expected while the render still holds the page; no_claim=none beyond protects
test('at the entry load only the server stops form a set', () => {
  // Arrange
  const stops = [
    { participant: 'server', group: 0 },
    { participant: 'server', group: 0 },
    { participant: 'browser', group: 0 },
    { participant: 'browser', group: 0 },
  ] as const
  // Act, Assert
  assert.deepEqual(stopSetOf(stops, 0), [0, 1])
  assert.deepEqual(stopSetOf(stops, 2), [2])
})

// Value: protects=AC 19/C3: the adapter's quoted string result is the route, and an absent store, an error or no answer is an unreadable route; fails_when=undefined or an error text is taken for a route; no_claim=a real adapter (spike s07-cdg printed the store values as quoted strings)
test('the route expression answer is a route only when it is a quoted or bare URL pattern', () => {
  // Arrange, Act, Assert
  assert.deepEqual(renderedRouteOf("'/reception/bookings'"), {
    state: 'read',
    route: '/reception/bookings',
  })
  assert.deepEqual(renderedRouteOf('/'), { state: 'read', route: '/' })
  assert.deepEqual(renderedRouteOf('undefined'), { state: 'unreadable' })
  assert.deepEqual(renderedRouteOf('ReferenceError: require is not defined'), {
    state: 'unreadable',
  })
  assert.deepEqual(renderedRouteOf(undefined), { state: 'unreadable' })
})

// Value: protects=AC 19: a route answer longer than the cap is unreadable and never journaled; fails_when=an over-long string starting with a slash is taken for a route; why_new=the answer had no length bound; seam=none; no_claim=none beyond protects
test('an over-long route answer is unreadable and a route at the cap is read', () => {
  // Arrange
  const atCap = `/${'a'.repeat(2_047)}`
  const overCap = `/${'a'.repeat(2_048)}`
  // Act, Assert
  assert.deepEqual(renderedRouteOf(atCap), { state: 'read', route: atCap })
  assert.deepEqual(renderedRouteOf(`'${overCap}'`), { state: 'unreadable' })
})
