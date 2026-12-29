import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { AwaitedDocument } from '../configuredBrowserRun/awaitedDocument'
import {
  SecretFrameGate,
  type SecretFrameFailureReason,
} from '../runtimeSupport/secretFrameGate'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { evaluateInOwnDocument } from '../utils/evaluateInOwnDocument'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

const PASSWORD = 'made-up-password-0001'

/** Starts a server of made-up pages and gives its port. */
async function serve(
  context: TestContext,
  pageOf: (path: string) => string,
): Promise<number> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'text/html; charset=utf-8')
    response.end(`<!doctype html>${pageOf(request.url ?? '/')}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  context.after(() => {
    server.closeAllConnections()
    server.close()
  })
  return (server.address() as AddressInfo).port
}

/**
 * Types a password into a page of the application and gives what a test needs to lead that page elsewhere.
 * The two sites are localhost and 127.0.0.1: another site for Chrome, which can change the page's process.
 * @returns `undefined` without a Chrome on this machine.
 */
async function typedPassword(
  context: TestContext,
  alsoOwned: readonly string[] = [],
) {
  const page = await openRealChromePage(context, '<body></body>')
  if (!page) return undefined
  const { cdp } = page
  const app = `http://localhost:${await serve(context, (path) =>
    path === '/home'
      ? '<h1>Welcome</h1>'
      : '<input id="password" type="password">',
  )}`
  const other = `http://127.0.0.1:${await serve(context, () => '<h1>Another site</h1>')}`
  const asked: { method: string; text: string; at: string }[] = []
  /** The address of the page that stands. */
  let shown = 'about:blank'
  let mainFrameId: string | undefined
  let beforeInstall = async (): Promise<void> => undefined
  const watched: Pick<typeof cdp, 'requestQuietly'> = {
    requestQuietly: async (
      method: string,
      params: unknown,
      timeoutMs: number,
    ) => {
      const text = JSON.stringify(params)
      if (text.includes(PASSWORD)) await beforeInstall()
      asked.push({ method, text, at: new URL(shown).origin })
      return cdp.requestQuietly(
        method as 'Runtime.evaluate',
        params as never,
        timeoutMs,
      )
    },
  }
  const evaluate = async (expression: string): Promise<unknown> =>
    (
      await watched.requestQuietly(
        'Runtime.evaluate',
        { expression, returnByValue: true },
        2_000,
      )
    ).result.value
  const failures: SecretFrameFailureReason[] = []
  const isOwned = (origin: string): boolean =>
    [app, ...alsoOwned].includes(origin)
  const inOwnDocument = (
    expression: string,
    timeoutMs = 2_000,
  ): Promise<unknown> =>
    evaluateInOwnDocument(watched, {
      expression,
      timeoutMs,
      sourceUrl: 'codebook-test.js',
      isOwned,
    })
  const gate = new SecretFrameGate({
    evaluate,
    evaluateInOwnDocument: inOwnDocument,
    onFailure: (reason) => failures.push(reason),
  })
  const awaited = new AwaitedDocument({
    gate,
    isMainFrame: (frameId) => frameId === mainFrameId,
    isOwned,
    onSentBack: () => undefined,
    onLongFormSentBack: () => undefined,
  })
  awaited.watch(cdp)
  cdp.on('Page.frameNavigated', ({ frame }) => {
    if (frame.parentId) return
    mainFrameId = frame.id
    shown = frame.unreachableUrl ?? frame.url
    awaited.noteDocument(frame)
  })
  await cdp.request('Page.enable', undefined)
  await cdp.request('Network.enable', {})
  const goTo = async (url: string): Promise<void> => {
    await cdp.request('Page.navigate', { url })
    await waitUntil(() => shown === url, `the page of ${url}`)
  }
  await goTo(`${app}/`)
  await waitUntil(
    async () =>
      (await evaluate("!!document.querySelector('#password')")) === true,
    'the field',
  )
  await gate.arm('#password', PASSWORD)
  await evaluate("document.querySelector('#password').focus()")
  await cdp.request('Input.insertText', { text: PASSWORD })
  const picture = (): ReturnType<typeof gate.admitCapture> =>
    gate.admitCapture(Date.now(), Date.now())
  return {
    app,
    other,
    evaluate,
    evaluateInOwnDocument: inOwnDocument,
    failures,
    goTo,
    picture,
    /** The commands that carried the password, with the site that stood when each was sent. */
    sentWithPassword: () => asked.filter(({ text }) => text.includes(PASSWORD)),
    /** Runs right before the next command that carries the password. */
    onceBeforeInstall(work: () => Promise<void>): void {
      beforeInstall = async (): Promise<void> => {
        beforeInstall = async () => undefined
        await work()
      }
    },
  }
}

// Value: protects=a typed password never leaves for a sign-in service, no picture of that service is kept, and the application's next page is watched again; fails_when=the gate asks the other page, installs its observer there, or ends the run because nobody answers; no_claim=a browser other than Chrome
test('in Chrome a way over another site keeps the password at home and the run going', async (context) => {
  // Arrange
  const page = await typedPassword(context)
  if (!page) return
  const typed = await page.picture()

  // Act
  await page.goTo(`${page.other}/sign-in`)
  const there = [await page.picture(), await page.picture()]
  await page.goTo(`${page.app}/home`)
  await delay(150)
  const back = await page.picture()

  // Assert
  assert.equal(typed, 'pass')
  assert.deepEqual(there, ['drop-another-site', 'drop-another-site'])
  assert.equal(back, 'pass')
  assert.deepEqual(page.failures, [])
  assert.deepEqual(
    [...new Set(page.sentWithPassword().map(({ at }) => at))],
    [page.app],
  )
})

// Value: protects=the password when the page leaves in the very moment in which the watch is set again; fails_when=the expression goes to whichever document stands; no_claim=what Chrome's own process keeps of a refused command
test('in Chrome a page that leaves while the password is about to be watched gets nothing of it', async (context) => {
  // Arrange
  const page = await typedPassword(context)
  if (!page) return
  await page.goTo(`${page.app}/home`)
  page.onceBeforeInstall(() => page.goTo(`${page.other}/sign-in`))

  // Act
  await page.picture()

  // Assert
  const left = await page.evaluate(
    "Object.getOwnPropertyNames(globalThis).filter((name) => name.includes('codebook')).length",
  )
  assert.equal(await page.evaluate('location.origin'), page.other)
  assert.equal(left, 0)
  assert.deepEqual(page.failures, [])
})

// Value: protects=the password from an empty page that a sign-in service opened, which acts with that service's origin; fails_when=every empty page counts as nobody's
test('in Chrome an empty page that another site opened is given no expression', async (context) => {
  // Arrange
  const page = await typedPassword(context)
  if (!page) return
  await page.goTo(`${page.other}/sign-in`)

  // Act
  await page.evaluate("void (location.href = 'about:blank')")
  await waitUntil(
    async () => (await page.evaluate('location.href')) === 'about:blank',
    'the empty page',
  )
  const answer = await page.evaluateInOwnDocument('1 + 1')

  // Assert
  assert.equal(await page.evaluate('self.origin'), page.other)
  assert.equal(answer, undefined)
  assert.equal(await page.picture(), 'drop-another-site')
})

for (const { says, address } of [
  { says: 'an empty page', address: 'about:blank' },
  {
    says: "Chrome's own page about an address that does not answer",
    address: 'http://localhost:1/',
  },
])
  // Value: protects=a run whose application answers with nothing after a password was typed ends with its own reason; fails_when=such a page counts as another site, and after six pictures the run ends with SECRET_BECAME_VISIBLE
  test(`in Chrome ${says} after a typed password does not end the run`, async (context) => {
    // Arrange
    const page = await typedPassword(context, ['http://localhost:1'])
    if (!page) return

    // Act
    await page.goTo(address)
    await delay(150)
    for (let taken = 0; taken < 8; taken++) {
      await page.picture()
      await delay(60)
    }

    // Assert
    assert.deepEqual(page.failures, [])
  })
