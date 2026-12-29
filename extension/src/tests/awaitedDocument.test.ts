import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AwaitedDocument } from '../configuredBrowserRun/awaitedDocument'

const APP = 'http://localhost:3000'
const OTHER = 'http://127.0.0.1:4555'

/** A page whose requests and commits the test tells, and what the gate is told of them. */
function pageOf(isOwned = (origin: string): boolean => origin === APP) {
  const listeners = new Map<string, (event: unknown) => void>()
  let isWithheld = false
  const told: string[] = []
  const awaited = new AwaitedDocument({
    gate: {
      awaitDocument: () => undefined,
      endDocumentWait: () => undefined,
      withholdOtherSite: () => void (isWithheld = true),
      releaseOtherSite: () => void (isWithheld = false),
    },
    isMainFrame: (frameId) => frameId === 'main',
    isOwned,
    onSentBack: (values) => void told.push(...values),
    onLongFormSentBack: (requestId) => void told.push(`long form ${requestId}`),
  })
  awaited.watch({
    on: ((name: string, listener: (event: unknown) => void) => {
      listeners.set(name, listener)
    }) as Parameters<AwaitedDocument['watch']>[0]['on'],
  })
  return {
    awaited,
    /** What the run heard of the way back, in order. */
    told,
    ask(
      requestId: string,
      url: string,
      {
        frameId = 'main',
        postData,
        urlFragment,
        hasPostData,
      }: {
        frameId?: string
        postData?: string
        urlFragment?: string
        hasPostData?: boolean
      } = {},
    ): void {
      listeners.get('Network.requestWillBeSent')?.({
        type: 'Document',
        frameId,
        requestId,
        loaderId: requestId,
        request: {
          url,
          ...(postData !== undefined && { postData }),
          ...(urlFragment !== undefined && { urlFragment }),
          ...(hasPostData !== undefined && { hasPostData }),
        },
      })
    },
    fail(requestId: string, errorText = 'net::ERR_ABORTED'): void {
      listeners.get('Network.loadingFailed')?.({ requestId, errorText })
    },
    /** What the gate was told last, and what the run reads. */
    state: () => ({
      isWithheld,
      stands: awaited.isOnOtherSite,
      may: awaited.mayShowOtherSite,
    }),
  }
}

const HOME = { isWithheld: false, stands: false, may: false }
const ON_THE_WAY = { isWithheld: true, stands: false, may: true }
const THERE = { isWithheld: true, stands: true, may: true }

// Value: protects=no picture of another site is kept, although the first one can arrive before its commit is told; fails_when=the commit alone decides, or the way back lets pictures through before the application's page stands
test('from the request for another site until the application stands again, no picture is kept', () => {
  // Arrange
  const page = pageOf()
  page.awaited.noteDocument({ url: `${APP}/`, loaderId: '1' })

  // Act
  const atHome = page.state()
  page.ask('2', `${OTHER}/sign-in?client=shop`)
  const onTheWay = page.state()
  page.awaited.noteDocument({ url: `${OTHER}/sign-in`, loaderId: '2' })
  const there = page.state()
  page.ask('3', `${APP}/callback?code=made-up`)
  const leading = page.state()
  page.awaited.noteDocument({ url: `${APP}/orders`, loaderId: '3' })

  // Assert
  assert.deepEqual(
    [atHome, onTheWay, there, leading, page.state()],
    [HOME, ON_THE_WAY, THERE, THERE, HOME],
  )
})

for (const { says, leave } of [
  {
    says: 'its request is given up',
    leave: (page: ReturnType<typeof pageOf>): void => page.fail('2'),
  },
  {
    says: 'its answer redirects back to the application',
    leave: (page: ReturnType<typeof pageOf>): void =>
      page.ask('2', `${APP}/orders`),
  },
  {
    says: 'the page asks for one of the application instead',
    leave: (page: ReturnType<typeof pageOf>): void =>
      page.ask('3', `${APP}/orders`),
  },
  {
    says: 'Chrome shows a page of the application again without a request',
    leave: (page: ReturnType<typeof pageOf>): void => {
      page.awaited.noteDocument({ url: `${OTHER}/sign-in`, loaderId: '2' })
      page.awaited.noteDocument({ url: `${APP}/`, loaderId: '1' })
    },
  },
])
  // Value: protects=the recording goes on after a visit that never showed the other site; fails_when=pictures stay withheld for the rest of the run
  test(`pictures are kept again when ${says}`, () => {
    // Arrange
    const page = pageOf()
    page.awaited.noteDocument({ url: `${APP}/`, loaderId: '1' })
    page.ask('2', `${OTHER}/sign-in`)

    // Act
    leave(page)

    // Assert
    assert.deepEqual(page.state(), HOME)
  })

for (const { says, url, frameId } of [
  { says: 'a frame inside the page', url: `${OTHER}/ad`, frameId: 'child' },
  { says: 'an empty page', url: 'about:blank', frameId: 'main' },
  {
    says: 'a declared reverse proxy',
    url: 'https://app.example.test/orders',
    frameId: 'main',
  },
])
  // Value: protects=an ordinary page with an embedded map or a team's own proxy keeps its pictures; fails_when=every other origin counts as another site
  test(`${says} is not another site`, () => {
    // Arrange
    const page = pageOf(
      (origin) => origin === APP || origin === 'https://app.example.test',
    )

    // Act
    page.ask('2', url, { frameId })
    if (frameId === 'main') page.awaited.noteDocument({ url, loaderId: '2' })

    // Assert
    assert.deepEqual(page.state(), HOME)
  })

// Value: protects=the code and the state of a sign-in service are known before the callback that reads them pauses; fails_when=only the address is read, or an ordinary form of the application counts too
test('what another site sends the page back with is known, by address and by form', () => {
  // Arrange
  const page = pageOf()
  page.awaited.noteDocument({ url: `${APP}/`, loaderId: '1' })

  // Act
  page.ask('2', `${APP}/search?q=made-up-question`)
  page.ask('3', `${OTHER}/sign-in`)
  page.awaited.noteDocument({ url: `${OTHER}/sign-in`, loaderId: '3' })
  page.ask('4', `${APP}/callback?code=made-up-code-0001`, {
    postData: 'state=made-up+state+0001',
  })

  // Assert
  assert.deepEqual(page.awaited.sentBack, [
    'made-up-code-0001',
    // Also as it was sent, which the callback can read as well.
    'made-up state 0001',
    'made-up+state+0001',
  ])
})

// Value: protects=Chrome's own page about a sign-in service that cannot be reached names its host, and no picture of it is kept; fails_when=the failed request releases the pictures before that page comes, or it counts as the application's
test('a site that Chrome cannot reach is withheld like one that stands, until the application is back', () => {
  // Arrange
  const page = pageOf()
  page.awaited.noteDocument({ url: `${APP}/`, loaderId: '1' })
  page.ask('2', `${OTHER}/sign-in`)

  // Act
  page.fail('2', 'net::ERR_NAME_NOT_RESOLVED')
  const failed = page.state()
  page.awaited.noteDocument({
    url: 'chrome-error://chromewebdata/',
    unreachableUrl: `${OTHER}/sign-in`,
    loaderId: 'another',
  })
  const told = [page.state(), page.awaited.isOtherSiteUnreachable]
  // Chrome restores the page before without a request.
  page.awaited.noteDocument({ url: `${APP}/`, loaderId: '1' })

  // Assert
  assert.deepEqual(failed, ON_THE_WAY)
  assert.deepEqual(told, [THERE, true])
  assert.deepEqual(page.state(), HOME)
  assert.equal(page.awaited.isOtherSiteUnreachable, false)
})

for (const { says, url, unreachableUrl, state } of [
  {
    says: 'a page that another site made of its own data',
    url: `blob:${OTHER}/7f1c`,
    unreachableUrl: undefined,
    state: THERE,
  },
  {
    says: 'a page without an origin of its own, as a site in a sandbox makes one',
    url: 'blob:null/7f1c',
    unreachableUrl: undefined,
    state: THERE,
  },
  {
    says: 'an empty page',
    url: 'about:blank',
    unreachableUrl: undefined,
    state: HOME,
  },
  {
    says: "Chrome's page about an address of the application that does not answer",
    url: 'chrome-error://chromewebdata/',
    unreachableUrl: `${APP}/orders`,
    state: HOME,
  },
])
  // Value: protects=pictures are withheld by whose page stands, whatever its address looks like; fails_when=only http addresses are judged, or every error page counts as another site
  test(`${says} is told by the site it belongs to`, () => {
    // Arrange
    const page = pageOf()

    // Act
    page.awaited.noteDocument({
      url,
      loaderId: '2',
      ...(unreachableUrl !== undefined && { unreachableUrl }),
    })

    // Assert
    assert.deepEqual(page.state(), state)
  })

// Value: protects=no picture of a page that a sign-in service opened empty and wrote itself; fails_when=an empty address is taken for the application's
test('an empty page that another site opened is still that site', () => {
  // Arrange
  const page = pageOf()
  page.awaited.noteDocument({ url: `${OTHER}/sign-in`, loaderId: '1' })

  // Act
  page.awaited.noteDocument({ url: 'about:blank', loaderId: '2' })
  const empty = page.state()
  page.awaited.noteDocument({ url: `${APP}/`, loaderId: '3' })

  // Assert
  assert.deepEqual(empty, THERE)
  assert.deepEqual(page.state(), HOME)
})

// Value: protects=the code in a form that Chrome leaves out of its news because it is long; fails_when=the run takes such a form for an empty one
test('the run hears of a long form on the way back', () => {
  // Arrange
  const page = pageOf()
  page.awaited.noteDocument({ url: `${OTHER}/sign-in`, loaderId: '1' })

  // Act
  page.ask('2', `${APP}/callback`, { hasPostData: true })

  // Assert
  assert.deepEqual(page.told, ['long form 2'])
})

// Value: protects=the run hides the code before the callback can pause, once for each value, and a token that a service answers with behind the #; fails_when=the values are only listed, or Chrome's own field for the fragment is not read
test('the run hears each value of the way back once, as soon as the request is told', () => {
  // Arrange
  const page = pageOf()
  page.awaited.noteDocument({ url: `${OTHER}/sign-in`, loaderId: '1' })

  // Act
  page.ask('2', `${APP}/callback?code=made-up-code&state=`, {
    urlFragment: '#access_token=made-up-token',
  })
  page.ask('2', `${APP}/callback?code=made-up-code`)

  // Assert
  assert.deepEqual(page.told, ['made-up-code', 'made-up-token'])
})
