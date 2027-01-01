import assert from 'node:assert/strict'
import { test } from 'node:test'

import { PageWay, type PageRedirect } from '../configuredBrowserRun/pageWay'

const ORIGIN = 'http://localhost:3000'
/** What Next 16.5 sends with a request for a page's content, as recorded in the experiment of Cycle 0204. */
const FLIGHT = { rsc: '1', 'next-url': '/orders' }

/** A page at an address, whose requests, answers and address a test changes in the order in which Chrome reported them. */
function pageAt(path: string) {
  const redirects: [operation: number, redirect: PageRedirect][] = []
  const listeners = new Map<string, (event: unknown) => void>()
  let address = `${ORIGIN}${path}`
  let operationsSent = 0
  const way = new PageWay({
    isOwned: (origin) => origin === ORIGIN,
    isMainFrame: (frameId) => frameId === 'main',
    address: () => address,
    operationsSent: () => operationsSent,
    onRedirect: (operation, redirect) => redirects.push([operation, redirect]),
  })
  way.watch({
    on: (name: string, listener: (event: never) => void) => {
      listeners.set(name, listener as (event: unknown) => void)
    },
  })
  return {
    way,
    redirects,
    /** Sends the next operation's input. */
    operate(): void {
      operationsSent += 1
      way.noteDispatch(operationsSent, 1000 * operationsSent)
    },
    ask(
      requestId: string,
      url: string,
      request: {
        headers?: Record<string, string>
        type?: string
        method?: string
        frameId?: string
        redirected?: boolean
        atMs?: number
      } = {},
    ): void {
      listeners.get('Network.requestWillBeSent')?.({
        requestId,
        frameId: request.frameId ?? 'main',
        type: request.type ?? 'Fetch',
        request: {
          url: url.startsWith('/') ? `${ORIGIN}${url}` : url,
          method: request.method ?? 'GET',
          headers: request.headers ?? {},
        },
        ...(request.redirected && { redirectResponse: { status: 307 } }),
        ...(request.atMs !== undefined && { wallTime: request.atMs / 1000 }),
      })
    },
    answer(requestId: string, headers: Record<string, string> = {}): void {
      listeners.get('Network.responseReceived')?.({
        requestId,
        response: { status: 200, headers },
      })
    },
    end(requestId: string): void {
      listeners.get('Network.loadingFinished')?.({ requestId })
    },
    fail(requestId: string): void {
      listeners.get('Network.loadingFailed')?.({ requestId })
    },
    /** Shows another address; answers whether the page changed with it. */
    show(path: string, how: 'document' | 'within-document'): boolean {
      address = `${ORIGIN}${path}`
      return way.noteAddress(how === 'document')
    },
  }
}

// Value: protects=the form of the next page is named by its own page although the address still reads the list; fails_when=the address alone is asked, or a request without an answer counts as the page being drawn
test('a link of the App Router names the next page from the answer on, before the address shows it', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()

  // Act
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT })
  const asked = page.way.moment(1)
  page.answer('22')
  const drawn = page.way.moment(1)
  page.show('/orders/new', 'within-document')
  const shown = page.way.moment(1)

  // Assert
  assert.deepEqual(asked, { address: `${ORIGIN}/orders`, hasMoved: true })
  assert.deepEqual(drawn, {
    address: `${ORIGIN}/orders`,
    ahead: `${ORIGIN}/orders/new?_rsc=h6IW`,
    hasMoved: true,
  })
  assert.deepEqual(shown, { address: `${ORIGIN}/orders/new`, hasMoved: true })
})

for (const [version, header] of [
  ['since Next 15', '/orders;push'],
  ['before Next 15', '/orders'],
] as const)
  // Value: protects=the page after a sign-in is named, which the browser never asks for; fails_when=the answer of the action is not read, or its other spelling is taken for a path
  test(`a server action that redirects leads to the page its answer names, as written ${version}`, () => {
    // Arrange
    const page = pageAt('/sign-in?from=%2Forders')
    page.operate()

    // Act
    page.ask('18', '/sign-in?from=%2Forders', {
      method: 'POST',
      headers: { 'next-action': '4092cffdb61e' },
    })
    const before = page.way.moment(1)
    page.answer('18', { 'x-action-redirect': header })

    // Assert
    assert.deepEqual(before, {
      address: `${ORIGIN}/sign-in?from=%2Forders`,
      hasMoved: false,
    })
    assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/orders`)
    assert.deepEqual(page.redirects, [
      [
        1,
        {
          status: 200,
          from: `${ORIGIN}/sign-in?from=%2Forders`,
          to: `${ORIGIN}/orders`,
        },
      ],
    ])
    assert.deepEqual(page.way.requestsSince(1), [
      { kind: 'action', address: `${ORIGIN}/sign-in?from=%2Forders` },
    ])
  })

// Value: protects=a page of the Pages Router is named by its own address and not by the address of its data; fails_when=/_next/data stands as a page
test('a link of the Pages Router names the page whose data it asks for', () => {
  // Arrange
  const page = pageAt('/legacy')
  page.operate()

  // Act
  page.ask('30', '/_next/data/development/legacy/7.json?id=7', {
    headers: { 'x-nextjs-data': '1' },
  })
  page.answer('30')

  // Assert
  assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/legacy/7`)
  assert.deepEqual(page.way.requestsSince(1), [
    { kind: 'data', address: `${ORIGIN}/legacy/7` },
  ])
})

for (const { says, request } of [
  {
    says: 'a refresh after a file changed',
    request: { headers: { ...FLIGHT, 'next-hmr-refresh': '1' } },
  },
  {
    says: 'a prefetch',
    request: {
      headers: {
        ...FLIGHT,
        'Next-Router-Prefetch': '1',
        'Next-Router-Segment-Prefetch': '/_tree',
      },
    },
  },
  {
    says: 'a document fetched ahead',
    request: { type: 'Document', headers: { 'Sec-Purpose': 'prefetch' } },
  },
  { says: 'a request of a frame in the page', request: { frameId: 'child' } },
  { says: 'an API request', request: {} },
])
  // Value: protects=a pause is never named with a page nobody goes to; fails_when=the request counts as a navigation
  test(`${says} leads to no page`, () => {
    // Arrange
    const page = pageAt('/orders')
    page.operate()

    // Act
    page.ask('40', '/orders/new', request)
    page.answer('40')

    // Assert
    assert.deepEqual(page.way.moment(1), {
      address: `${ORIGIN}/orders`,
      hasMoved: false,
    })
    assert.deepEqual(page.way.requestsSince(1), [])
  })

// Value: protects=two quick presses on links: the page that is drawn is the second one; fails_when=the first navigation stays open beside it
test('a second navigation takes the place of the first one', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()
  page.ask('50', '/orders/1', { headers: FLIGHT })
  page.answer('50')

  // Act
  page.ask('51', '/orders/2', { headers: FLIGHT })
  const asked = page.way.moment(1)?.ahead
  page.answer('51')

  // Assert
  assert.equal(asked, undefined)
  assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/orders/2`)
})

// Value: protects=a guarded page that answers with a redirect is named by where the visitor lands; fails_when=the address before the redirect is kept
test('a navigation the server redirects leads to the page it is sent on to', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()

  // Act
  page.ask('60', '/orders', { type: 'Document' })
  page.ask('60', '/sign-in?from=%2Forders', {
    type: 'Document',
    redirected: true,
  })
  page.answer('60')

  // Assert
  assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/sign-in?from=%2Forders`)
})

// Value: protects=a navigation that failed, or an action that led to another site, leaves the page where it stands; fails_when=either stays open
test('a failed navigation and an action that leaves the application lead to no page', () => {
  // Arrange
  const failing = pageAt('/orders')
  failing.operate()
  const leaving = pageAt('/pay')
  leaving.operate()

  // Act
  failing.ask('70', '/orders/new', { headers: FLIGHT })
  failing.fail('70')
  leaving.ask('71', '/pay', {
    method: 'POST',
    headers: { 'next-action': 'a1' },
  })
  leaving.answer('71', {
    'x-action-redirect': 'https://pay.example.test/checkout?order=7;push',
  })

  // Assert
  assert.equal(failing.way.moment(1)?.ahead, undefined)
  assert.deepEqual(leaving.way.moment(1), {
    address: `${ORIGIN}/pay`,
    hasMoved: false,
  })
  // The other site is not named.
  assert.deepEqual(leaving.redirects, [
    [1, { status: 200, from: `${ORIGIN}/pay` }],
  ])
})

// Value: protects=a request that the page sent before the press never proves a pause after it; fails_when=the request is placed by when its event arrived
test('a request belongs to the operation after which the page sent it', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()
  page.operate()

  // Act: sent between the two operations, read after the second.
  page.ask('80', '/orders/1', { headers: FLIGHT, atMs: 1500 })
  page.ask('81', '/orders/2', { headers: FLIGHT, atMs: 2100 })

  // Assert
  assert.deepEqual(page.way.requestsSince(2), [
    { kind: 'flight', address: `${ORIGIN}/orders/2` },
  ])
})

// Value: protects=a large application compiles a page for longer than the 20 s a stop or a result has: the time counts from the answer; fails_when=the wait ends while the server still compiles, or goes on for a page nobody asked for
test('a page the server still compiles is waited for, and has its time from the answer on, for two minutes at most', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  const rests: Record<string, number> = {}

  // Act
  context.mock.timers.setTime(21_000)
  rests['nothing was asked for'] = page.way.answerRestMs(20_000)
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT, atMs: 1_050 })
  rests['the server compiles'] = page.way.answerRestMs(20_000)
  // Next sends the head of the answer at once and the slow part of the page later; the address may show the page meanwhile.
  page.answer('22')
  page.show('/orders/new', 'within-document')
  context.mock.timers.setTime(43_000)
  rests['the answer began 22 s ago'] = page.way.answerRestMs(20_000)
  context.mock.timers.setTime(45_000)
  page.end('22')
  context.mock.timers.setTime(48_000)
  rests['3 s after the answer'] = page.way.answerRestMs(20_000)
  context.mock.timers.setTime(65_000)
  rests['20 s after the answer'] = page.way.answerRestMs(20_000)

  // Assert
  assert.deepEqual(rests, {
    'nothing was asked for': 0,
    'the server compiles': 1_000,
    'the answer began 22 s ago': 1_000,
    '3 s after the answer': 17_000,
    '20 s after the answer': 0,
  })
})

// Value: protects=the 20 s that a later page has after the server's answer, on a computer so busy that the browser tells late where the page stands; fails_when=the time in which the page stood counts, or more than that time is given back
test('a time that is left out does not count since the answer to the page', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT, atMs: 1_050 })
  page.answer('22')
  page.end('22')
  context.mock.timers.setTime(26_000)

  // Act
  const before = page.way.answerRestMs(20_000)
  page.way.leaveOut(19_000)
  const after = page.way.answerRestMs(20_000)
  page.way.leaveOut(60_000)
  const atMost = page.way.answerRestMs(20_000)

  // Assert
  assert.deepEqual(
    { before, after, atMost },
    { before: 0, after: 14_000, atMost: 20_000 },
  )
})

// Value: protects=a request that is never answered, or a page that asks without end, does not hold the run; fails_when=an open request alone keeps the wait alive
test('a page that is not answered within two minutes of its operation is waited for no longer', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT, atMs: 1_050 })

  // Act
  context.mock.timers.setTime(120_500)
  const before = page.way.answerRestMs(20_000)
  context.mock.timers.setTime(121_050)
  const after = page.way.answerRestMs(20_000)

  // Assert
  assert.equal(before, 500)
  assert.equal(after, 0)
})

// Value: protects=Next 16 ends the answer of a page by itself once it has read it, 25 ms before the page is drawn, and the pause in that page is certain; fails_when=the ended answer counts as a page that never came
test('a page whose answer Next ended after reading it is still the page being drawn', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()
  page.ask('22', '/slow?_rsc=2Md0', { headers: FLIGHT })

  // Act
  page.answer('22')
  page.fail('22')

  // Assert
  assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/slow?_rsc=2Md0`)
})

// Value: protects=a page that could not be asked for (the server is gone) is no page the code can belong to; fails_when=a request without any answer counts as the page being drawn
test('a page whose request failed without an answer is not on its way', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()
  page.ask('22', '/slow?_rsc=2Md0', { headers: FLIGHT })

  // Act
  page.fail('22')

  // Assert
  assert.deepEqual(page.way.moment(1), {
    address: `${ORIGIN}/`,
    hasMoved: false,
  })
})

// Value: protects=the time a learner reads at a stop is not taken from the page the program goes on to; fails_when=the two minutes count from the operation, whose stop was read for longer
test('the time at a stop does not shorten the wait for the page that is asked for after it', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()

  // Act: the learner reads for 130 s, goes on, and the page asks for the next one.
  context.mock.timers.setTime(1_100)
  page.way.noteHold()
  context.mock.timers.setTime(131_000)
  page.way.noteResume()
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT, atMs: 131_050 })
  context.mock.timers.setTime(151_000)
  const restMs = page.way.answerRestMs(20_000)
  const waited = page.way.waitedSeconds(1)

  // Assert
  assert.equal(restMs, 1_000)
  assert.equal(waited, 20)
})

// Value: protects=a page that asks for itself every few seconds does not keep a wrong selector or a missing stop waiting for two minutes; fails_when=a refresh counts as a page on its way
test('a page that asks for itself again is on its way nowhere', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders?page=2')
  page.operate()

  // Act
  context.mock.timers.setTime(21_000)
  page.ask('30', '/orders?page=2&_rsc=9aB', { headers: FLIGHT, atMs: 20_900 })
  const refreshing = {
    isUnderWay: page.way.isUnderWay(500),
    restMs: page.way.answerRestMs(20_000),
  }
  page.ask('31', '/orders?page=3&_rsc=9aC', { headers: FLIGHT, atMs: 20_950 })
  const paging = {
    isUnderWay: page.way.isUnderWay(500),
    restMs: page.way.answerRestMs(20_000),
  }

  // Assert
  assert.deepEqual(refreshing, { isUnderWay: false, restMs: 0 })
  assert.deepEqual(paging, { isUnderWay: true, restMs: 1_000 })
})

// Value: protects=Chrome reports no end of what a page was still loading when another one replaced it; fails_when=such a request keeps every later wait open for two minutes
test('a new document ends what the page before still waited for', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  page.ask('30', '/orders/new?_rsc=9aB', { headers: FLIGHT, atMs: 1_050 })
  page.ask('31', '/reports', { type: 'Document', atMs: 1_100 })

  // Act
  context.mock.timers.setTime(3_000)
  page.answer('31')
  page.show('/reports', 'document')
  page.end('31')
  context.mock.timers.setTime(23_000)

  // Assert
  assert.equal(page.way.isUnderWay(500), false)
  assert.equal(page.way.answerRestMs(20_000), 0)
})

// Value: protects=an input goes into the filtered list and not into the one before it; fails_when=a jump inside the page that stands counts as the arrival of the one that was asked for
test('a page that differs in its query alone is under way until its own address stands', () => {
  // Arrange
  const page = pageAt('/orders')
  page.show('/orders', 'document')
  page.operate()
  page.ask('30', '/orders?tab=new&_rsc=9aB', { headers: FLIGHT })

  // Act
  page.show('/orders#details', 'within-document')
  const afterJump = page.way.isUnderWay(500)
  page.show('/orders?tab=new', 'within-document')

  // Assert
  assert.equal(afterJump, true)
  assert.equal(page.way.isUnderWay(500), false)
})

// Value: protects=a page that asks for itself and is sent on, to a sign-in for example, is waited for; fails_when=the request stays a refresh, which leads nowhere
test('a refresh that the server redirects to another page leads there', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()
  page.ask('30', '/orders?_rsc=9aB', { headers: FLIGHT })
  const asRefresh = page.way.isUnderWay(500)

  // Act
  page.ask('30', '/sign-in?_rsc=9aB', { headers: FLIGHT, redirected: true })

  // Assert
  assert.equal(asRefresh, false)
  assert.equal(page.way.isUnderWay(500), true)
})

// Value: protects=a map or an editor that writes its state into the address leaves the page usable; fails_when=each written address counts as another page, and no input is ever sent
test('an address that only takes up the state of its page moves nothing', () => {
  // Arrange
  const page = pageAt('/map')
  page.show('/map', 'document')

  // Act
  const written = page.show('/map?lat=35.1&lng=139.2', 'within-document')
  const left = page.show('/places/4', 'within-document')

  // Assert
  assert.equal(written, false)
  assert.equal(left, true)
})

// Value: protects=a click that also reports itself through a server action still names the page of its link; fails_when=the action without an answer hides the page that is drawn
test('a server action sent beside a link does not hide the page the link leads to', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT })
  page.ask('23', '/orders', {
    method: 'POST',
    headers: { 'next-action': '4092cffd' },
  })

  // Act
  page.answer('22')

  // Assert
  assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/orders/new?_rsc=h6IW`)
})

// Value: protects=the next record's button is not pressed on the record before while React still loads the code of the page; fails_when=the end of the answer counts as the page that is shown
test('a page whose answer is there whole is under way until the address shows it', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders/17')
  page.operate()
  page.ask('18', '/orders/18?_rsc=9aB', { headers: FLIGHT, atMs: 1_050 })
  page.answer('18')
  page.end('18')

  // Act
  context.mock.timers.setTime(4_000)
  const whileLoading = page.way.isUnderWay(500)
  page.show('/orders/18', 'within-document')
  const onceShown = page.way.isUnderWay(500)

  // Assert
  assert.deepEqual(
    { whileLoading, onceShown },
    {
      whileLoading: true,
      onceShown: false,
    },
  )
})

// Value: protects=a server action that polls keeps no input back at the last moment, while one that has said where it leads does; fails_when=both are left out, and the input goes into the page that is left
test('an action counts at the last moment once its answer names another page', () => {
  // Arrange
  const page = pageAt('/orders/17')
  page.operate()
  page.ask('18', '/orders/17', {
    method: 'POST',
    headers: { 'next-action': '4092cffd' },
  })

  // Act
  const asked = page.way.isUnderWay(500, false)
  page.answer('18', { 'x-action-redirect': '/orders/18;push' })
  const redirecting = page.way.isUnderWay(500, false)

  // Assert
  assert.deepEqual({ asked, redirecting }, { asked: false, redirecting: true })
})

// Value: protects=a page that sends its visitor on at once, as a sign-in page does, is waited for to the end of the way; fails_when=only what was asked for before the first page stood counts
test('a page that leads on by itself is waited for until the last page is answered', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/')
  page.operate()
  page.ask('30', '/sign-in?_rsc=9aB', { headers: FLIGHT, atMs: 1_050 })
  page.answer('30')
  page.end('30')
  page.show('/sign-in', 'within-document')

  // Act
  page.ask('31', '/orders/18?_rsc=9aC', { headers: FLIGHT, atMs: 1_100 })
  context.mock.timers.setTime(22_000)

  // Assert
  assert.equal(page.way.answerRestMs(20_000), 1_000)
})

// Value: protects=a wrong selector is told after its time and not after two minutes when a click overtook another one; fails_when=the request the page gave up is owed for ever
test('a page that was given up for another one is not waited for', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  page.ask('17', '/orders/17?_rsc=9aB', { headers: FLIGHT, atMs: 1_050 })
  page.ask('18', '/orders/18?_rsc=9aC', { headers: FLIGHT, atMs: 1_100 })
  page.answer('18')
  page.end('18')
  page.show('/orders/18', 'within-document')

  // Act
  context.mock.timers.setTime(22_000)

  // Assert
  assert.equal(page.way.answerRestMs(20_000), 0)
})

// Value: protects=a page that is never answered ends the wait after two minutes of running, however often the learner read at a stop meanwhile; fails_when=each stop begins the two minutes again
test('a stop on the way does not begin the two minutes again', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT, atMs: 1_050 })

  // Act: 110 s of running, 5 s at a stop, then 10 s of running.
  context.mock.timers.setTime(111_000)
  page.way.noteHold()
  context.mock.timers.setTime(116_000)
  page.way.noteResume()
  context.mock.timers.setTime(125_500)
  const before = page.way.answerRestMs(20_000)
  context.mock.timers.setTime(126_000)
  const after = page.way.answerRestMs(20_000)

  // Assert
  assert.deepEqual({ before, after }, { before: 500, after: 0 })
})

// Value: protects=a list that asks for itself and writes its filter into the address stays usable; fails_when=each write after such a request counts as a page that came, and no input is sent for 10 s
test('a page that asks for itself and writes into its address moves nothing', () => {
  // Arrange
  const page = pageAt('/orders?q=a')
  page.show('/orders?q=a', 'document')
  page.ask('30', '/orders?q=a&_rsc=9aB', { headers: FLIGHT })

  // Act
  const moved = page.show('/orders?q=ab', 'within-document')

  // Assert
  assert.equal(moved, false)
})

// Value: protects=the button of order 18 is pressed and not the one of order 17, in a page that writes "pending" into its address while it saves; fails_when=the address of the page that stands ends the action, whose answer then leads away unseen
test('an action whose page writes into its address still leads to the page its answer names', () => {
  // Arrange
  const page = pageAt('/orders/17')
  page.operate()
  page.ask('22', '/orders/17', {
    method: 'POST',
    headers: { 'next-action': 'a1' },
  })

  // Act
  page.show('/orders/17?pending=1', 'within-document')
  page.answer('22', { 'x-action-redirect': '/orders/18;push' })
  page.end('22')
  const isUnderWay = page.way.isUnderWay(500)
  const ahead = page.way.moment(1)?.ahead
  page.show('/orders/18', 'within-document')

  // Assert
  assert.equal(isUnderWay, true)
  assert.equal(ahead, `${ORIGIN}/orders/18`)
  assert.equal(page.way.isUnderWay(500), false)
})

// Value: protects=a page that never comes is given up after two minutes also when the run let a hit of another page go on; fails_when=the time since that hit counts as reading time for good
test('a hit that was let go on does not stop the time of a page that is waited for', (context) => {
  // Arrange
  context.mock.timers.enable({ apis: ['Date'], now: 1_000 })
  const page = pageAt('/orders')
  page.operate()
  page.ask('22', '/orders/new?_rsc=h6IW', { headers: FLIGHT, atMs: 1_050 })

  // Act
  context.mock.timers.setTime(2_000)
  page.way.noteHold()
  context.mock.timers.setTime(2_100)
  page.way.noteLetGo()
  context.mock.timers.setTime(151_000)

  // Assert
  assert.equal(page.way.answerRestMs(20_000), 0)
  assert.equal(page.way.waitedSeconds(1), 150)
})

// Value: protects=the learner reads where the application sent the visitor, each step as the browser reported it, and no address of another site; fails_when=a redirect overwrites the one before, is joined over the other site, or names it
test('each redirect of a visit is told with its status, and another site by no address', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()

  // Act
  page.ask('7', '/orders', { type: 'Document' })
  page.ask('7', '/sign-in?from=%2Forders', {
    type: 'Document',
    redirected: true,
  })
  page.ask('7', 'https://accounts.example/authorize?state=1', {
    type: 'Document',
    redirected: true,
  })
  page.ask('7', '/callback', { type: 'Document', redirected: true })

  // Assert
  assert.deepEqual(page.redirects, [
    [
      1,
      {
        status: 307,
        from: `${ORIGIN}/orders`,
        to: `${ORIGIN}/sign-in?from=%2Forders`,
      },
    ],
    [1, { status: 307, from: `${ORIGIN}/sign-in?from=%2Forders` }],
    [1, { status: 307, to: `${ORIGIN}/callback` }],
  ])
})

// Value: protects=a guarded page of the Pages Router leads to the sign-in page by an answer that is no redirect of the browser; fails_when=the header is not read, or the page that was asked for is still waited for
test('a redirect that the proxy answers the Pages Router with leads to its address', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()
  page.ask('7', '/_next/data/development/legacy.json')

  // Act
  page.answer('7', { 'x-nextjs-redirect': '/sign-in' })

  // Assert
  assert.equal(page.way.moment(1)?.ahead, `${ORIGIN}/sign-in`)
  assert.deepEqual(page.redirects, [
    [1, { status: 200, from: `${ORIGIN}/legacy`, to: `${ORIGIN}/sign-in` }],
  ])
})

// Value: protects=a page fetched ahead, and what the page's code fetches, are told apart from the visit of the same address; fails_when=one of them counts as a visit, or is forgotten, or a script is listed with them
test('what a page asks for beside a visit is listed apart', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()

  // Act
  page.ask('6', '/orders?_rsc=1', {
    headers: { ...FLIGHT, 'next-router-segment-prefetch': '/_tree' },
  })
  page.ask('7', '/_next/data/development/legacy.json', {
    headers: { purpose: 'prefetch', 'x-middleware-prefetch': '1' },
  })

  page.ask('8', '/orders?tab=new', { type: 'Fetch', headers: {} })
  page.ask('9', '/orders.js', { type: 'Script', headers: {} })
  page.ask('10', '/help', {
    type: 'Other',
    headers: { 'Sec-Purpose': 'prefetch' },
  })
  page.ask('11', '/orders', { frameId: 'child', type: 'Fetch', headers: {} })

  // Assert
  assert.deepEqual(page.way.requestsSince(1), [])
  assert.deepEqual(page.way.besideSince(1), [
    { address: `${ORIGIN}/orders?_rsc=1`, isPrefetch: true },
    { address: `${ORIGIN}/legacy`, isPrefetch: true },
    { address: `${ORIGIN}/orders?tab=new`, isPrefetch: false },
    { address: `${ORIGIN}/help`, isPrefetch: true },
    { address: `${ORIGIN}/orders`, isPrefetch: false },
  ])
})

// Value: protects=a learner on Next 13 or 14 sees the guard and the redirect of a link they follow; fails_when=the mark those versions put on the visit itself is read as a page fetched ahead; found by driving Next 14.2.35
test('a followed link of Next 13 and 14, which marks it as a prefetch, is a visit', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()

  // Act
  page.ask('7', '/orders?_rsc=19zvn', {
    headers: { ...FLIGHT, 'Next-Router-Prefetch': '1' },
  })
  page.ask('7', '/sign-in', { headers: FLIGHT, redirected: true })

  // Assert
  assert.deepEqual(page.way.requestsSince(1), [
    { kind: 'flight', address: `${ORIGIN}/sign-in` },
  ])
  assert.deepEqual(page.redirects, [
    [
      1,
      {
        status: 307,
        from: `${ORIGIN}/orders?_rsc=19zvn`,
        to: `${ORIGIN}/sign-in`,
      },
    ],
  ])
})

// Value: protects=the replay tells only where the application sent the visitor; fails_when=the redirect with which Next 16 adds its own mark reads as "/sign-in sent the browser to /sign-in"
test('a redirect to the same address with a mark of Next is not told', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()

  // Act
  page.ask('7', '/orders?_rsc=1', { headers: FLIGHT })
  page.ask('7', '/sign-in', { headers: FLIGHT, redirected: true })
  page.ask('7', '/sign-in?_rsc=2', { headers: FLIGHT, redirected: true })

  // Assert
  assert.equal(page.redirects.length, 1)
})

// Value: protects=a stop of the server that names no page is told by the page it draws; fails_when=an answered visit, an action or a refresh of the page that stands counts as owed
test('the page that the server still owes is the one asked for last', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()

  // Act
  const before = page.way.owedPage()
  page.ask('1', '/orders', {
    method: 'POST',
    headers: { 'next-action': '4092' },
  })
  page.ask('2', '/orders?_rsc=1', { headers: FLIGHT })
  const standing = page.way.owedPage()
  page.ask('3', '/orders/new?_rsc=1', { headers: FLIGHT })
  page.ask('4', '/orders?_rsc=2', { headers: FLIGHT })
  const owed = page.way.owedPage()
  page.answer('3')

  // Assert
  assert.deepEqual([before, standing], [undefined, undefined])
  assert.equal(owed, `${ORIGIN}/orders/new?_rsc=1`)
  assert.equal(page.way.owedPage(), undefined)
})

// Value: protects=a sign-in page that sends the visitor to itself with a new cookie is told as it was; fails_when=every redirect to the same address counts as Next's own mark
test('a document that is sent to its own address is told', () => {
  // Arrange
  const page = pageAt('/')
  page.operate()

  // Act
  page.ask('7', '/login', { type: 'Document' })
  page.ask('7', '/login', { type: 'Document', redirected: true })

  // Assert
  assert.deepEqual(page.redirects, [
    [1, { status: 307, from: `${ORIGIN}/login`, to: `${ORIGIN}/login` }],
  ])
})

// Value: protects=a pause of the server is never told by the page that the visitor left; fails_when=a refresh sent there counts as owed once another page stands
test('a refresh of the page before is not owed any more after the next page stands', () => {
  // Arrange
  const page = pageAt('/orders')
  page.operate()
  page.ask('1', '/inbox?_rsc=1', { headers: FLIGHT })
  page.ask('2', '/orders?_rsc=2', { headers: FLIGHT })
  page.answer('1')

  // Act
  page.show('/inbox', 'within-document')

  // Assert
  assert.equal(page.way.owedPage(), undefined)
})
