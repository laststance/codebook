import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { PageRequestStamps } from '../utils/pageRequestStamps'
import { servedRequestFactOf } from '../utils/servedRequestFactOf'
import { servedRequestVerdictOf } from '../utils/servedRequestVerdictOf'

const ORIGIN = 'http://localhost:5173'

/** One command sent to the page's session. */
type Sent = { method: string; parameters: unknown }

/**
 * Builds the stamps on a scripted page session.
 * @param failing - Makes the browser refuse to let any request go on.
 * @returns The stamps, the commands they sent, what they wrote to the journal and a way to hold a request as the browser does.
 * @example const page = scriptedPage(); await page.stamps.enable()
 */
function scriptedPage(failing = false) {
  const sent: Sent[] = []
  const quiet: Sent[] = []
  const journal: string[] = []
  let listener: ((event: unknown) => void) | undefined
  const cdp = {
    subscribe: async (): Promise<void> => {},
    on: (_event: string, listen: (event: unknown) => void): void => {
      listener = listen
    },
    request: async (method: string, parameters: unknown): Promise<object> => {
      sent.push({ method, parameters })
      return {}
    },
    requestQuietly: async (
      method: string,
      parameters: unknown,
    ): Promise<object> => {
      quiet.push({ method, parameters })
      if (failing) throw new Error('Invalid InterceptionId')
      return {}
    },
  }
  const stamps = new PageRequestStamps({
    cdp: cdp as unknown as ConstructorParameters<
      typeof PageRequestStamps
    >[0]['cdp'],
    origins: [ORIGIN, 'http://127.0.0.1:5173'],
    record: (type) => journal.push(type),
  })
  /** Holds one request and answers the headers it went on with. */
  const hold = async (
    requestId: string,
    request: { method: string; url: string },
    networkId?: string,
  ): Promise<{ name: string; value: string }[] | undefined> => {
    listener?.({
      requestId,
      networkId,
      request: { ...request, headers: { Accept: '*/*' } },
    })
    const command = await waitUntil(
      () =>
        [...sent, ...quiet].find(
          ({ method, parameters }) =>
            method === 'Fetch.continueRequest' &&
            Object(parameters).requestId === requestId,
        ),
      'the request went on',
    )
    return Object(command.parameters).headers
  }
  return { stamps, sent, journal, hold }
}

/** Reads the stamp among the headers a request went on with. */
const stampIn = (
  headers: { name: string; value: string }[] | undefined,
): string | undefined =>
  headers?.find(({ name }) => name === 'x-codebook-request')?.value

// Protects from: a page that loads slower because every script waits for Codebook, a header sent to another site, or an app that calls itself by 127.0.0.1 and whose requests nobody can name.
test("only the requests that can reach server code are held, under every address of the app's own server", async () => {
  // Arrange
  const page = scriptedPage()
  // Act
  await page.stamps.enable()
  // Assert
  assert.equal(page.sent[0]?.method, 'Fetch.enable')
  assert.deepEqual(
    Object(page.sent[0].parameters).patterns.map(
      (pattern: { urlPattern: string; resourceType: string }) =>
        `${pattern.resourceType} ${pattern.urlPattern}`,
    ),
    [
      'Document http://localhost:5173/*',
      'XHR http://localhost:5173/*',
      'Fetch http://localhost:5173/*',
      'EventSource http://localhost:5173/*',
      'Ping http://localhost:5173/*',
      'Document http://127.0.0.1:5173/*',
      'XHR http://127.0.0.1:5173/*',
      'Fetch http://127.0.0.1:5173/*',
      'EventSource http://127.0.0.1:5173/*',
      'Ping http://127.0.0.1:5173/*',
    ],
  )
})

// Protects from: two equal requests and the hops of a redirected form being taken for one another, or a worker's request, whose start the page's browser does not report, taking the place of one of them.
test('each request and each hop of a redirect has a stamp of its own that leads back to it', async () => {
  // Arrange
  const page = scriptedPage()
  await page.stamps.enable()
  const get = { method: 'GET', url: `${ORIGIN}/api/notes` }
  // Act
  const poll = await page.hold('a', get, '1')
  const click = await page.hold('b', get, '2')
  const form = await page.hold(
    'c',
    { method: 'POST', url: `${ORIGIN}/notes` },
    '3',
  )
  const redirected = await page.hold(
    'd',
    { method: 'GET', url: `${ORIGIN}/notes/4` },
    '3',
  )
  const ofWorker = await page.hold('e', get)
  // Assert
  assert.deepEqual(
    [poll, click, form, redirected, ofWorker].map((headers) =>
      page.stamps.requestOf(stampIn(headers)),
    ),
    [
      { requestId: '1', ...get },
      { requestId: '2', ...get },
      { requestId: '3', method: 'POST', url: `${ORIGIN}/notes` },
      { requestId: '3', method: 'GET', url: `${ORIGIN}/notes/4` },
      undefined,
    ],
  )
  assert.deepEqual(click?.[0], { name: 'Accept', value: '*/*' })
  assert.equal(page.stamps.requestOf('a stamp nobody gave'), undefined)
})

// Protects from: a page that polls filling the run's journal until the run ends, or keeping every address it asked for in memory.
test('a page that polls writes one line to the journal and leaves only its latest requests', async () => {
  // Arrange
  const page = scriptedPage()
  const failing = scriptedPage(true)
  await page.stamps.enable()
  await failing.stamps.enable()
  // Act
  const stamps: (string | undefined)[] = []
  for (let poll = 1; poll <= 300; poll++) {
    const request = { method: 'GET', url: `${ORIGIN}/api/poll` }
    stamps.push(stampIn(await page.hold(`${poll}`, request, `${poll}`)))
    await failing.hold(`${poll}`, request, `${poll}`)
  }
  // Assert
  assert.deepEqual(page.journal, ['request-stamps.enabled'])
  assert.deepEqual(failing.journal, [
    'request-stamps.enabled',
    'request-stamps.failed',
  ])
  assert.deepEqual(
    page.sent.map(({ method }) => method),
    ['Fetch.enable'],
  )
  assert.equal(page.stamps.requestOf(stamps[0]), undefined)
  assert.equal(page.stamps.requestOf(stamps[299])?.requestId, '300')
})

// Protects from: a page that hangs at the end of a run, because a request held last is never let go.
test('a request held while the run ends goes on as it was sent', async () => {
  // Arrange
  const page = scriptedPage()
  await page.stamps.enable()
  await page.stamps.disable()
  // Act
  const headers = await page.hold(
    'late',
    { method: 'GET', url: `${ORIGIN}/api/notes` },
    '9',
  )
  // Assert
  assert.equal(headers, undefined)
  assert.equal(page.sent[1]?.method, 'Fetch.disable')
})

/** The run's record of one request of the page. @example recorded('/api/notes').window // => 1 */
function recorded(address: string) {
  const url = new URL(address, ORIGIN)
  return {
    id: '1',
    requestId: '1',
    method: 'GET',
    pathname: url.pathname,
    target: url.pathname + url.search,
    url,
    window: 1,
    requestNumber: 1,
    placeAmongAlike: 1,
    startedAtMs: 0,
    wallTimeMs: 0,
  }
}

// Protects from: a hit before the input being told as what followed the click, or a loop in one request pausing the run again and again.
test('a hit before the operation was sent and a second hit of the same request are resumed', () => {
  // Arrange / Act
  const verdicts = [
    servedRequestVerdictOf({
      request: undefined,
      operationIndex: 2,
      operationsDispatched: 1,
    }),
    servedRequestVerdictOf({
      request: recorded('/api/notes'),
      operationIndex: 1,
      operationsDispatched: 1,
      claimedRequest: '1',
    }),
  ]
  // Assert
  assert.deepEqual(verdicts, [
    { action: 'resume', reason: 'before-operation' },
    { action: 'resume', reason: 'after-retired' },
  ])
})

// Protects from: a private address of an env file, or a value that runs from the origin into the path or from the path into the fragment, standing in the replay; and a path that starts with two slashes losing its first part.
test('the path of a pause is hidden by a mask of the whole address, and kept as it was sent otherwise', () => {
  // Arrange
  const pathOf = (address: string, hidden: string): string => {
    const fact = servedRequestFactOf(recorded(address), {
      operation: 1,
      title: 'Open',
      maskers: [(text) => text.replaceAll(hidden, '[masked]')],
      learnerSecrets: [],
      server: 'vite',
    })
    return fact.state === 'attributed' ? fact.path : fact.state
  }
  // Act
  const paths = [
    pathOf(`${ORIGIN}/hooks/private-value`, `${ORIGIN}/hooks/private-value`),
    pathOf(`${ORIGIN}/hooks/a#b-private`, 'hooks/a#b-private'),
    pathOf(`${ORIGIN}//api/notes`, 'nothing of this'),
  ]
  // Assert
  assert.deepEqual(paths, ['/[masked]', '/[masked]', '//api/notes'])
})
