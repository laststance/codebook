import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test, type TestContext } from 'node:test'

import { EntryDocument } from '../configuredBrowserRun/entryDocument'
import type { LaravelEntryAnswer } from '../laravelRunTypes'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { secretsOfSentRequest } from '../utils/secretsOfSentRequest'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

/** An application whose pages a guest does not find; a member's list has a frame that fails, their entry leads on, and one of their pages fails itself. */
async function serveApplication(context: TestContext): Promise<string> {
  const server = createServer((request, response) => {
    const isMember = request.headers.cookie === 'member=yes'
    response.setHeader('content-type', 'text/html; charset=utf-8')
    if (!isMember) {
      response.statusCode = 404
      response.end('<body>404 Not Found</body>')
    } else if (request.url === '/home') {
      response.writeHead(302, { location: '/orders' }).end()
    } else if (request.url === '/secure') {
      const location = `https://${request.headers.host}/orders?token=made-up`
      response.writeHead(302, { location }).end()
    } else if (request.url === '/orders') {
      response.end('<body>All orders<iframe src="/broken"></iframe></body>')
    } else {
      response.statusCode = 500
      response.end(
        '<h1>ErrorException</h1><p>No order for made-up-app-key.</p>',
      )
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return `http://127.0.0.1:${port}`
}

/** Loads a page of the application as a run loads its entry page. @returns What the entry document tells; `null` where this machine has no Chrome. */
async function answerInChrome(
  context: TestContext,
  path: string,
  options: { isMember: boolean; isOwned?: boolean; isAnswered?: false },
): Promise<LaravelEntryAnswer | undefined | null> {
  const page = await openRealChromePage(context, '<body></body>')
  if (!page) return null
  const { cdp } = page
  const origin = await serveApplication(context)
  const entry = new EntryDocument({
    isOwned: (asked) => (options.isOwned ?? true) && asked === origin,
    mask: (text) => text.replaceAll('made-up-app-key', '[masked]'),
  })
  entry.watch(cdp)
  await cdp.request('Network.enable', {})
  if (options.isMember)
    await cdp.request('Network.setCookie', {
      name: 'member',
      value: 'yes',
      url: origin,
    })
  await cdp.request('Page.navigate', { url: `${origin}${path}` })
  const isShown =
    options.isAnswered === false
      ? `location.protocol === 'chrome-error:'`
      : `location.origin === '${origin}'`
  // Every frame of the page has its answer by now, too.
  await waitUntil(
    () =>
      cdp
        .request('Runtime.evaluate', {
          expression: `${isShown} && document.readyState === 'complete'`,
          returnByValue: true,
        })
        .then(({ result }) => result.value === true),
    'the loaded page',
  )
  return entry.answer(cdp, context.signal)
}

// Value: protects=the learner's own answer decides whether their entry page can be studied: the member's page behind a redirect opens although a guest gets 404 and a frame in it fails, and a page that fails for the member is told by its exception; fails_when=the redirect or a frame counts as the page's answer, the words of the error page are lost or shown with a secret; no_claim=a browser other than Chrome
test('Chrome tells what the application answered the member for the entry page', async (context) => {
  // Arrange / Act
  const guest = await answerInChrome(context, '/home', { isMember: false })
  if (guest === null) return
  const member = await answerInChrome(context, '/home', { isMember: true })
  const failing = await answerInChrome(context, '/broken', { isMember: true })
  const elsewhere = await answerInChrome(context, '/broken', {
    isMember: true,
    isOwned: false,
  })
  // Assert
  assert.deepEqual(guest, { status: 404 })
  assert.deepEqual(member, { status: 200 })
  assert.deepEqual(failing, {
    status: 500,
    exception: 'ErrorException: No order for [masked].',
  })
  assert.equal(elsewhere, undefined)
})

// Value: protects=a member whose page forces https is told so, because Chrome's own error page tells nothing; fails_when=the redirect is not seen, its token is kept, or a redirect that stays on http counts as one; no_claim=an application whose https address answers
test('Chrome tells that the application sent the member to https', async (context) => {
  // Arrange / Act
  const sent = await answerInChrome(context, '/secure', {
    isMember: true,
    isAnswered: false,
  })
  if (sent === null) return
  // Assert
  assert.deepEqual(sent, {
    status: 302,
    location: { isOwn: false, path: '/orders', isOverHttps: true },
  })
})

// Value: protects=the cookie of the learner's session, which no script can read, in the words of the error page that quotes it; fails_when=Chrome's word about a sent cookie leaves HttpOnly ones out, or comes after the page's answer was read; no_claim=a browser other than Chrome
test('Chrome tells the cookie of a session that it sends before the words of the answer are read', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, '<body></body>')
  if (!page) return
  const { cdp } = page
  const session = 'made.up.session.of.the.learner'
  const server = createServer((request, response) => {
    response.statusCode = 500
    response.setHeader('content-type', 'text/html; charset=utf-8')
    // An application gives a new cookie with every answer; the exception quotes the one it got.
    response.setHeader('set-cookie', 'shop-session=the.next.one; HttpOnly')
    response.end(
      `<h1>DecryptException</h1><p>Unknown: ${/shop-session=([^;]*)/.exec(request.headers.cookie ?? '')?.[1]}</p>`,
    )
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  const origin = `http://127.0.0.1:${port}`
  const known: string[] = []
  const entry = new EntryDocument({
    isOwned: (asked) => asked === origin,
    mask: (text) =>
      known.reduce((shown, secret) => shown.replaceAll(secret, '•'), text),
  })
  cdp.on('Network.requestWillBeSentExtraInfo', (sent) =>
    known.push(...secretsOfSentRequest(sent)),
  )
  entry.watch(cdp)
  await cdp.request('Network.enable', {})
  await cdp.request('Network.setCookie', {
    name: 'shop-session',
    value: session,
    url: origin,
    httpOnly: true,
  })
  // Act
  await cdp.request('Page.navigate', { url: `${origin}/orders` })
  const answer = await entry.answer(cdp, context.signal)
  // Assert
  assert.deepEqual(answer, {
    status: 500,
    exception: 'DecryptException: Unknown: •',
  })
})
