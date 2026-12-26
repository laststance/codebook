import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { NodeServerRuntime, NodeServerView } from '../runtime'
import { presentServerHistory } from '../utils/presentServerHistory'

import { untilView } from './utils/realNodeServerDependencies'
import { viewAt } from './utils/serverReplayModelOf'
import { severalRequestsRun } from './utils/severalRequestsRun'

/** How long one real-process test may run, its server's start and the stop included. */
const PROCESS_TEST_TIMEOUT_MS = 60_000

const WHO = { method: 'GET', path: '/who' } as const
const CREDENTIALS = {
  contentType: 'application/json',
  body: '{"email":"learner@example.test","password":"learner-password"}',
} as const
const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner',
} as const

/** Starts the fixture whose answers hold values, prepared, with every value the run registers. */
async function carriedRun(
  t: TestContext,
  options: Omit<Parameters<typeof severalRequestsRun>[1], 'server'>,
) {
  const registered: string[] = []
  const started = await severalRequestsRun(t, {
    ...options,
    server: 'carriedValuesServer',
    // The service registers asynchronously, behind the writes under way.
    registerLearnerSecrets: async (values) => registered.push(...values),
  })
  await started.run.prepare()
  /** Every value the server made, in order. */
  const issued = async (): Promise<string[]> =>
    JSON.parse(
      await readFile(join(started.workspace, 'issued.json'), 'utf8'),
    ) as string[]
  return { ...started, registered, issued }
}

/** Continues each pause of a request until it reads its answer. */
async function throughStops(run: NodeServerRuntime): Promise<NodeServerView> {
  for (;;) {
    const view = await untilView(run, ({ state }) =>
      ['paused', 'responded', 'request-failed'].includes(state),
    )
    if (!view.pause) return view
    await run.continue(view.pause)
    await untilView(run, ({ state }) => state !== 'paused')
  }
}

/** Reads the JSON a request was answered with. */
function bodyOf(view: NodeServerView): {
  brought: string[]
  isSignedIn: boolean
} {
  return JSON.parse(view.response?.body ?? 'null') as {
    brought: string[]
    isSignedIn: boolean
  }
}

/** Reads every byte of the saved histories. */
async function savedBytesOf(directory: string): Promise<string> {
  const names = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })
  const files = names.filter((entry) => entry.isFile())
  const texts = await Promise.all(
    files.map((entry) => readFile(join(entry.parentPath, entry.name), 'utf8')),
  )
  return texts.join('\n')
}

// protects=a question that goes over two requests of one client, such as a cart: the second one arrives with the cookie the first answer set, and the cookie's value stands in no file, output or later stop; fails_when=the cookie does not go along, a request that asks for none gets it, the value is saved from the stop that made it, or the reopened replay does not say that it went along; no_claim=what the chat reads at the stop that makes the value
test(
  'a request carries the cookie an earlier answer set, and the saved replay says so without the value',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory, registered } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/cart' },
        additionalRequests: [{ ...WHO, carries: { cookies: true } }, WHO],
        stops: [{ at: 'cart' }, { at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    const { history, summary } = await sealAndRead()
    const [cart] = await issued()

    // Assert
    assert.ok(cart)
    assert.deepEqual(bodyOf(second).brought, ['cart=[masked]', '', ''])
    assert.deepEqual(second.request?.carried, ['cookies'])
    assert.deepEqual(bodyOf(third).brought, ['', '', ''])
    assert.equal(third.request?.carried, undefined)
    assert.ok(registered.includes(cart))
    assert.equal(JSON.stringify(events).includes(cart), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(cart), false)
    assert.equal(summary?.captureComplete, true)
    const { model } = presentServerHistory(history, summary)
    const [cartStop, whoStop] = model.events.filter(
      (event) => event.type === 'stop',
    )
    assert.ok(cartStop && whoStop)
    assert.equal(cartStop.facts['value:cartId'], '[masked]')
    assert.equal(
      viewAt(model, whoStop.sequence).request?.claim,
      'Request sent by Codebook · with the cookies of earlier answers',
    )
    assert.equal(
      viewAt(model, cartStop.sequence).request?.claim,
      'Request sent by Codebook',
    )
  },
)

// protects=an API that signs a client in with a token in its answer: the next request arrives with it, and its value is masked in the very answer that gives it; fails_when=the header is missing or misses its scheme, the answer shows the token, or a file holds it; no_claim=a token in another format than JSON
test(
  'a request carries the token an earlier answer holds, and that answer shows it masked',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const token = { request: 1, field: 'data.accessToken' }
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/token', ...CREDENTIALS },
        additionalRequests: [
          { ...WHO, carries: { token } },
          { ...WHO, carries: { token: { ...token, header: 'X-CSRF-Token' } } },
        ],
        stops: [{ at: 'token' }, { at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    const first = await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    const { history, summary } = await sealAndRead()
    const [made] = await issued()

    // Assert
    assert.ok(made)
    assert.equal(first.response?.body, '{"data":{"accessToken":"[masked]"}}')
    assert.deepEqual(bodyOf(second).brought, ['', 'Bearer [masked]', ''])
    assert.deepEqual(bodyOf(third).brought, ['', '', '[masked]'])
    assert.deepEqual(third.request?.carried, ['token'])
    assert.equal(JSON.stringify(events).includes(made), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(made), false)
    const { model } = presentServerHistory(history, summary)
    assert.match(
      viewAt(model, model.events.at(-1)?.sequence ?? 0).request?.claim ?? '',
      /with the token of an earlier answer$/,
    )
  },
)

// protects=an early request that fails says what the later one lacks, sends nothing without it, and holds up no other; fails_when=the request goes out without its token, the run ends, or the reason is not the earlier answer; no_claim=what the learner then changes
test(
  'a request whose token was not answered is not sent and says why, and the next one still goes out',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, sealAndRead } = await carriedRun(t, {
      request: {
        method: 'POST',
        path: '/token',
        contentType: 'application/json',
        body: '{"email":"learner@example.test","password":"another"}',
      },
      additionalRequests: [
        {
          ...WHO,
          carries: { token: { request: 1, field: 'data.accessToken' } },
        },
        WHO,
      ],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first')
    await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await run.sendRequest('third')
    const third = await throughStops(run)
    const { history, summary } = await sealAndRead()

    // Assert
    assert.equal(second.state, 'request-failed')
    assert.deepEqual(second.requestFailure, {
      code: 'REQUEST_VALUE_MISSING',
      message:
        'Request 2 was not sent: it carries the token of request 1, and its JSON has no property data.accessToken.',
    })
    assert.equal(
      events.filter(({ type }) => type === 'node-server.request').length,
      2,
    )
    assert.equal(third.response?.status, 200)
    assert.deepEqual(
      summary?.requests?.map(({ answer }) => answer),
      ['401', 'REQUEST_VALUE_MISSING', '200'],
    )
    const { model } = presentServerHistory(history, summary)
    const failure = model.events.find(
      (event) => event.type === 'request-failed',
    )
    assert.ok(failure)
    assert.equal(
      viewAt(model, failure.sequence).request?.claim,
      'Request not sent: REQUEST_VALUE_MISSING',
    )
  },
)

// protects=a request never goes out before the value it needs is there; fails_when=the server receives it without its cookie, or nothing says which answer it waits for; no_claim=how long an answer takes
test(
  'a request that carries a cookie waits for the first answer and is refused until then',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run } = await carriedRun(t, {
      request: { method: 'POST', path: '/cart/late' },
      additionalRequests: [{ ...WHO, carries: { cookies: true } }],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first')
    const waiting = run.view().nextRequest?.waitsForRequest
    const early = await run
      .sendRequest('second')
      .catch((error: { code: string }) => error.code)
    await throughStops(run)
    const ready = run.view().nextRequest?.waitsForRequest
    await run.sendRequest('second')
    const second = await throughStops(run)

    // Assert
    assert.equal(waiting, 1)
    assert.equal(early, 'RUN_NOT_READY')
    assert.equal(ready, undefined)
    assert.deepEqual(bodyOf(second).brought, ['cart=[masked]', '', ''])
  },
)

// protects=sign in, then create, then list: every request of the run goes out with the session, also with one the first answer rotated; fails_when=the second request is refused or asks for the password again, or goes out with a session that no longer counts; no_claim=the dialog and the password box
test(
  'every request of a run that signs in goes out with the session, as the last answer left it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        signIn: SIGN_IN,
        request: WHO,
        additionalRequests: [WHO],
        stops: [{ at: 'who' }],
      })

    // Act
    await run.sendRequest('first', { secret: 'learner-password' })
    const first = await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    const { history, summary } = await sealAndRead()
    const sessions = await issued()

    // Assert
    assert.equal(bodyOf(first).isSignedIn, true)
    assert.equal(bodyOf(second).isSignedIn, true)
    assert.equal(sessions.length, 3)
    const texts = [
      JSON.stringify(events),
      await savedBytesOf(savedDirectory),
    ].join('\n')
    assert.deepEqual(
      sessions.filter((session) => texts.includes(session)),
      [],
    )
    assert.equal(texts.includes('learner-password'), false)
    assert.equal(history.header.formatVersion, 9)
    assert.equal(history.status, 'complete')
    const { model } = presentServerHistory(history, summary)
    assert.deepEqual(
      model.events
        .filter(({ type }) => type !== 'output')
        .map(({ type }) => type),
      ['sign-in', 'request', 'stop', 'response', 'request', 'stop', 'response'],
    )
  },
)

// protects=an API that answers the sign-in with a token: the learner's password is typed in the editor and the requests go out with the token; fails_when=such a sign-in fails for want of a cookie, or a request goes out without the token; no_claim=the password box
test(
  'a sign-in that answers a token signs every request in with it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, issued, sealAndRead, savedDirectory } = await carriedRun(t, {
      signIn: {
        ...SIGN_IN,
        path: '/token',
        token: { field: 'data.accessToken' },
      },
      request: WHO,
      additionalRequests: [WHO],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first', { secret: 'learner-password' })
    const first = await throughStops(run)
    await run.sendRequest('second')
    const second = await throughStops(run)
    await sealAndRead()
    const [made] = await issued()

    // Assert
    assert.ok(made)
    for (const view of [first, second])
      assert.deepEqual(bodyOf(view).brought, ['', 'Bearer [masked]', ''])
    assert.equal((await savedBytesOf(savedDirectory)).includes(made), false)
  },
)

// protects=a list the learner confirmed with a session never goes out without one; fails_when=a request is sent after the sign-in was refused, or it reads as sent; no_claim=why the server refused
test(
  'a refused sign-in sends no request of the list, and none can be sent after it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, sealAndRead } = await carriedRun(t, {
      signIn: SIGN_IN,
      request: WHO,
      additionalRequests: [WHO],
      stops: [{ at: 'who' }],
    })

    // Act
    await run.sendRequest('first', { secret: 'another-password' })
    const failed = await throughStops(run)
    const later = await run
      .sendRequest('second')
      .catch((error: { code: string }) => error.code)
    const { summary } = await sealAndRead()

    // Assert
    assert.equal(
      failed.requestFailure?.message,
      'The sign-in to /login was refused with HTTP 401, so no request of this run was sent.',
    )
    assert.deepEqual(
      failed.requests?.map(({ state }) => state),
      ['not-sent', 'not-sent'],
    )
    assert.equal(failed.nextRequest, undefined)
    assert.equal(later, 'NODE_SERVER_SIGN_IN_FAILED')
    assert.deepEqual(
      events.filter(({ type }) => type === 'node-server.request'),
      [],
    )
    assert.equal(
      summary?.signInLine,
      'Sign-in failed at /login (NODE_SERVER_SIGN_IN_FAILED)',
    )
  },
)

// protects=a form that sends the browser on to the cart it just made: the address holds the cookie's own value; fails_when=the run, an event or the saved replay shows it; no_claim=a redirect to another origin, whose address is never shown
test(
  'a redirect to an address that holds a carried cookie shows and saves it masked',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { run, events, issued, sealAndRead, savedDirectory } =
      await carriedRun(t, {
        request: { method: 'POST', path: '/cart/form' },
        additionalRequests: [{ ...WHO, carries: { cookies: true } }],
        stops: [{ at: 'who' }],
      })

    // Act
    await run.sendRequest('first')
    const first = await throughStops(run)
    await sealAndRead()
    const [cart] = await issued()

    // Assert
    assert.ok(cart)
    assert.equal(first.response?.status, 303)
    assert.equal(first.response?.location, '/cart/[masked]')
    assert.equal(JSON.stringify(events).includes(cart), false)
    assert.equal((await savedBytesOf(savedDirectory)).includes(cart), false)
  },
)
