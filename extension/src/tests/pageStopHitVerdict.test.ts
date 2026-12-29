import assert from 'node:assert/strict'
import { test } from 'node:test'

import { nextLayerOf } from '../utils/nextLayerOf'
import {
  dataFunctionHitVerdictOf,
  pageHitVerdictOf,
  renderHitVerdictOf,
  type PageMoment,
  type PageStopHitVerdict,
} from '../utils/pageStopHitVerdictOf'

/** The declared page of these stops. */
const isForm = (address: string): boolean => address === '/orders/new'

for (const { says, moment, isFileNew, verdict } of [
  {
    says: "while the address shows the declared page is the learner's",
    moment: { address: '/orders/new', hasMoved: false },
    isFileNew: false,
    verdict: { action: 'pause', address: '/orders/new', basis: 'address' },
  },
  {
    says: "while the declared page is being drawn is the learner's, although the address reads the page before",
    moment: { address: '/orders', ahead: '/orders/new', hasMoved: true },
    isFileNew: false,
    verdict: { action: 'pause', address: '/orders/new', basis: 'navigation' },
  },
  {
    says: 'in a component both pages use is let go on while the page before still stands',
    moment: { address: '/orders', hasMoved: false },
    isFileNew: false,
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'while another page is being drawn is let go on',
    moment: { address: '/orders', ahead: '/orders/7', hasMoved: true },
    isFileNew: true,
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'in a file that came with the operation, without a word of where the page goes, is shown as unconfirmed',
    moment: { address: '/orders', hasMoved: false },
    isFileNew: true,
    verdict: { action: 'pause', address: '/orders', basis: 'unconfirmed' },
  },
  {
    says: 'in a file that came with another page is let go on',
    moment: { address: '/help', hasMoved: true },
    isFileNew: true,
    verdict: { action: 'resume', reason: 'other-page' },
  },
] satisfies {
  says: string
  moment: PageMoment
  isFileNew: boolean
  verdict: PageStopHitVerdict
}[])
  // Value: protects=a pause in the page's code is shown as the declared page's only on what was observed; fails_when=the row's evidence is ignored or taken for another
  test(`a pause of the page ${says}`, () => {
    // Act
    const answer = pageHitVerdictOf(moment, isForm, isFileNew)

    // Assert
    assert.deepEqual(answer, verdict)
  })

const isOrder17 = (address: string): boolean => address === '/orders/17'
const isOrder = (address: string): boolean => /^\/orders\/\d+$/.test(address)
const ORDER = { declared: '/orders/17', route: '/orders/[id]' }

for (const { says, hit, verdict } of [
  {
    says: "of the declared page that the page asked for is the learner's",
    hit: {
      ...ORDER,
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [{ kind: 'flight', address: '/orders/17' }],
      address: '/orders',
    },
    verdict: { action: 'pause', address: '/orders/17', basis: 'route' },
  },
  {
    says: 'of another page of the same route is let go on',
    hit: {
      ...ORDER,
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [{ kind: 'flight', address: '/orders/18' }],
      address: '/orders',
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'of another route is let go on, also when the declared page was asked for',
    hit: {
      ...ORDER,
      renderedRoute: '/orders',
      isAction: false,
      requests: [{ kind: 'flight', address: '/orders/17' }],
      address: '/orders',
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'after an action that redirects is known by its route, when every page of the route is meant',
    hit: {
      declared: '/orders/[id]',
      route: '/orders/[id]',
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [{ kind: 'action', address: '/orders/new' }],
      address: '/orders/new',
    },
    verdict: { action: 'pause', basis: 'route' },
  },
  {
    says: 'after an action that redirects is unconfirmed, when one page of the route is meant',
    hit: {
      ...ORDER,
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [{ kind: 'action', address: '/orders/new' }],
      address: '/orders/new',
    },
    verdict: { action: 'pause', address: '/orders/new', basis: 'unconfirmed' },
  },
  {
    says: 'that no request of the page explains is unconfirmed',
    hit: {
      ...ORDER,
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [],
      address: '/orders',
    },
    verdict: { action: 'pause', address: '/orders', basis: 'unconfirmed' },
  },
  {
    says: 'whose route cannot be read is unconfirmed while the declared page was asked for',
    hit: {
      ...ORDER,
      renderedRoute: undefined,
      isAction: false,
      requests: [{ kind: 'flight', address: '/orders/17' }],
      address: '/orders',
    },
    verdict: { action: 'pause', address: '/orders', basis: 'unconfirmed' },
  },
  {
    says: 'whose route cannot be read is let go on when nothing points to the declared page',
    hit: {
      ...ORDER,
      renderedRoute: undefined,
      isAction: false,
      requests: [{ kind: 'flight', address: '/help' }],
      address: '/orders',
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'in a server action belongs to the page that sent it, whichever route runs it',
    hit: {
      ...ORDER,
      renderedRoute: '/orders',
      isAction: true,
      requests: [{ kind: 'action', address: '/orders/17' }],
      address: '/orders/17',
    },
    verdict: { action: 'pause', address: '/orders/17', basis: 'address' },
  },
  {
    says: 'in a server action of another page is let go on, although the declared page was asked for too',
    hit: {
      ...ORDER,
      renderedRoute: '/orders/[id]',
      isAction: true,
      requests: [
        { kind: 'flight', address: '/orders/17' },
        { kind: 'action', address: '/orders/18' },
      ],
      address: '/orders/18',
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'in a server action of another page is let go on',
    hit: {
      ...ORDER,
      renderedRoute: '/orders/[id]',
      isAction: true,
      requests: [{ kind: 'action', address: '/orders/18' }],
      address: '/orders/18',
    },
    verdict: { action: 'resume', reason: 'other-page' },
  },
] satisfies {
  says: string
  hit: Parameters<typeof renderHitVerdictOf>[0]
  verdict: PageStopHitVerdict
}[])
  // Value: protects=a pause in the server is shown as the declared page's only on what Next and the page's requests say; fails_when=the row's evidence is ignored or taken for another
  test(`a pause of the server in the code ${says}`, () => {
    // Act
    const answer = renderHitVerdictOf(hit, isOrder17, isOrder)

    // Assert
    assert.deepEqual(answer, verdict)
  })

for (const { scriptUrl, layer } of [
  {
    scriptUrl: 'webpack-internal:///(rsc)/./app/orders/[id]/page.tsx',
    layer: 'rsc',
  },
  // Chrome leaves out the step in front of the path.
  {
    scriptUrl:
      'webpack-internal:///(app-pages-browser)/app/orders/%5Bid%5D/page.tsx',
    layer: 'app-pages-browser',
  },
  // The Pages Router before Next 15.2 has no layer.
  { scriptUrl: 'webpack-internal:///./app/orders/[id]/page.tsx', layer: '' },
  {
    scriptUrl:
      'about://React/Server/webpack-internal:///(rsc)/app/orders/[id]/page.tsx?14',
    layer: undefined,
  },
  { scriptUrl: 'webpack-internal:///(rsc)/./app/page.tsx', layer: undefined },
  { scriptUrl: undefined, layer: undefined },
])
  // Value: protects=a copy of a file is told from the file's own module, in every spelling of the two debuggers; fails_when=React's copy or another file passes, or a spelling is missed
  test(`the script ${scriptUrl ?? 'without an address'} runs the page file in the layer ${layer ?? 'of nobody'}`, () => {
    // Act
    const answer = nextLayerOf(scriptUrl, 'app/orders/[id]/page.tsx')

    // Assert
    assert.equal(answer, layer)
  })

// Value: protects=code of the next page is never told as code of the page that is left; fails_when=the address that still stands makes it certain
test('while another page is drawn, the page that is left is no certain page of a pause', () => {
  // Arrange
  const moment = {
    address: 'http://localhost:3000/orders',
    ahead: 'http://localhost:3000/orders/new',
    hasMoved: true,
  }
  const isPage = (address: string): boolean => address.endsWith('/orders')

  // Act
  const newFile = pageHitVerdictOf(moment, isPage, true)
  const olderFile = pageHitVerdictOf(moment, isPage, false)

  // Assert
  assert.deepEqual(newFile, { action: 'resume', reason: 'other-page' })
  assert.deepEqual(olderFile, {
    action: 'pause',
    address: 'http://localhost:3000/orders',
    basis: 'unconfirmed',
  })
})

// Value: protects=a page that opens over another one, a photo over a feed, shows its server code; fails_when=the folder that intercepts is compared with the address
test('the server code of an intercepted page belongs to the page whose address the browser shows', () => {
  // Act
  const verdict = renderHitVerdictOf(
    {
      renderedRoute: '/feed/(..)photo/[id]',
      isAction: false,
      requests: [{ kind: 'flight', address: 'http://localhost:3000/photo/1' }],
      address: 'http://localhost:3000/feed',
      declared: '/photo/[id]',
      route: '/photo/[id]',
    },
    (address) => address.endsWith('/photo/1'),
    (address) => address.includes('/photo/'),
  )

  // Assert
  assert.deepEqual(verdict, {
    action: 'pause',
    address: 'http://localhost:3000/photo/1',
    basis: 'route',
  })
})

// Value: protects=a stop in the page after a sign-in is not lost because Next's route took a second to read; fails_when=an unread route counts as another page
test('a render after an action whose route could not be read is shown as unconfirmed', () => {
  // Act
  const verdict = renderHitVerdictOf(
    {
      renderedRoute: undefined,
      isAction: false,
      requests: [{ kind: 'action', address: 'http://localhost:3000/sign-in' }],
      address: 'http://localhost:3000/sign-in',
      declared: '/orders',
      route: '/orders',
    },
    (address) => address.endsWith('/orders'),
    (address) => address.endsWith('/orders'),
  )

  // Assert
  assert.deepEqual(verdict, {
    action: 'pause',
    address: 'http://localhost:3000/sign-in',
    basis: 'unconfirmed',
  })
})

// Value: protects=the record a learner reads at a stop is never told as the one before it; fails_when=the pattern fits both pages, and the address that still stands makes the old one certain
test('from one record to the next of the same pattern, code that came with the next one is its code', () => {
  // Arrange
  const moment = {
    address: 'http://localhost:3000/orders/17',
    ahead: 'http://localhost:3000/orders/18',
    hasMoved: true,
  }
  const isPage = (address: string): boolean => /\/orders\/\d+$/.test(address)

  // Act
  const newFile = pageHitVerdictOf(moment, isPage, true)
  const olderFile = pageHitVerdictOf(moment, isPage, false)

  // Assert
  assert.deepEqual(newFile, {
    action: 'pause',
    address: 'http://localhost:3000/orders/18',
    basis: 'navigation',
  })
  assert.deepEqual(olderFile, {
    action: 'pause',
    address: 'http://localhost:3000/orders/17',
    basis: 'unconfirmed',
  })
})

// Value: protects=Next names the route of a render and not its record, and the server finishes a page that the browser gave up; fails_when=a render for another record of the route is told as the declared one
test('with two records of one route asked for, a render of the route is no certain page', () => {
  // Act
  const verdict = renderHitVerdictOf(
    {
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [
        { kind: 'flight', address: 'http://localhost:3000/orders/17' },
        { kind: 'flight', address: 'http://localhost:3000/orders/18' },
      ],
      address: 'http://localhost:3000/orders',
      declared: '/orders/17',
      route: '/orders/[id]',
    },
    (address) => address.endsWith('/orders/17'),
    (address) => /\/orders\/\d+$/.test(address),
  )

  // Assert
  assert.deepEqual(verdict, {
    action: 'pause',
    address: 'http://localhost:3000/orders/17',
    basis: 'unconfirmed',
  })
})

// Value: protects=a pause never names the wrong record as certain; fails_when=the first of two records that were asked for names the pause
test('a render of a route whose two records were asked for names the route alone', () => {
  // Act
  const verdict = renderHitVerdictOf(
    {
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [
        { kind: 'flight', address: 'http://localhost:3000/orders/18' },
        { kind: 'flight', address: 'http://localhost:3000/orders/19' },
      ],
      address: 'http://localhost:3000/orders',
      declared: '/orders/[id]',
      route: '/orders/[id]',
    },
    (address) => address.includes('/orders/'),
    (address) => address.includes('/orders/'),
  )

  // Assert
  assert.deepEqual(verdict, { action: 'pause', basis: 'route' })
})

// Value: protects=the same page asked for twice, as a link that is pressed twice does, keeps its name; fails_when=two requests of one page count as two pages
test('a render of a page that was asked for twice names that page', () => {
  // Act
  const verdict = renderHitVerdictOf(
    {
      renderedRoute: '/orders/[id]',
      isAction: false,
      requests: [
        { kind: 'flight', address: 'http://localhost:3000/orders/18?_rsc=a' },
        { kind: 'flight', address: 'http://localhost:3000/orders/18?_rsc=b' },
      ],
      address: 'http://localhost:3000/orders',
      declared: '/orders/[id]',
      route: '/orders/[id]',
    },
    (address) => address.includes('/orders/'),
    (address) => address.includes('/orders/'),
  )

  // Assert
  assert.deepEqual(verdict, {
    action: 'pause',
    address: 'http://localhost:3000/orders/18?_rsc=a',
    basis: 'route',
  })
})

for (const { says, addresses, verdict } of [
  {
    says: 'is the page that was asked for',
    addresses: ['/orders/18'],
    verdict: { action: 'pause', address: '/orders/18', basis: 'route' },
  },
  {
    says: 'is unconfirmed when two records of the route were asked for',
    addresses: ['/orders/18', '/orders/19'],
    verdict: { action: 'pause', address: '/orders', basis: 'unconfirmed' },
  },
  {
    says: 'is let go on when another page alone was asked for',
    addresses: ['/help'],
    verdict: { action: 'resume', reason: 'other-page' },
  },
  {
    says: 'is unconfirmed when nothing was asked for',
    addresses: [],
    verdict: { action: 'pause', address: '/orders', basis: 'unconfirmed' },
  },
] satisfies {
  says: string
  addresses: string[]
  verdict: PageStopHitVerdict
}[])
  // Value: protects=the data of one record is never told as the data of another; fails_when=the first of two asked records is named, or the page's requests are ignored
  test(`a pause in the data function of a pattern ${says}`, () => {
    // Act
    const answer = dataFunctionHitVerdictOf(
      addresses.map((address) => ({ kind: 'data' as const, address })),
      (address) => address.startsWith('/orders/'),
      '/orders',
    )

    // Assert
    assert.deepEqual(answer, verdict)
  })
