import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { createServer } from 'node:http'
import { createServer as createTcpServer, type Socket } from 'node:net'
import { test } from 'node:test'

import { z } from 'zod'

import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { sendDeclaredRequest } from '../utils/sendDeclaredRequest'

import { startFixtureServer } from './utils/startFixtureServer'

/** The fixture's `/echo` answer. */
const echoSchema = z.object({
  method: z.string(),
  headers: z.record(z.string(), z.unknown()),
  rawHeaderNames: z.array(z.string()),
  body: z.string(),
})

/** A peer check that accepts every connection. */
const acceptPeer = async (): Promise<void> => undefined

// protects=a GET reaches the server and its 200 JSON comes back shaped; fails_when=the sender cannot complete a plain request; no_claim=HTTPS
test('a GET is sent over one connection and its JSON response is observed', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const { written, response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/health' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  })
  await written
  const observed = await response
  // Assert
  assert.equal(observed.status, 200)
  assert.equal(observed.contentType, 'application/json')
  assert.equal(observed.body, '{"status":"ok"}')
  assert.equal(observed.readCut, false)
})

// protects=the exact headers and body the server sees (TD-6 safety, identity of the run); fails_when=a header is missing, Expect is sent, or the body is altered; no_claim=header order
test('a POST with a JSON body carries the declared headers, the run id and its exact body', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: {
      method: 'POST',
      path: '/echo?x=1',
      contentType: 'application/json',
      body: '{"name":"ひらがな"}',
    },
    runId: 'run-42',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  })
  const echoed = echoSchema.parse(JSON.parse((await response).body))
  // Assert
  assert.equal(echoed.method, 'POST')
  assert.equal(echoed.body, '{"name":"ひらがな"}')
  assert.equal(echoed.headers.host, `localhost:${server.port}`)
  assert.equal(echoed.headers['accept-encoding'], 'identity')
  assert.equal(echoed.headers.connection, 'close')
  assert.equal(echoed.headers['user-agent'], 'codebook')
  assert.equal(echoed.headers['x-codebook-run'], 'run-42')
  assert.equal(echoed.headers['content-type'], 'application/json')
  assert.equal(echoed.headers['content-length'], '23')
  assert.equal(echoed.headers.expect, undefined)
})

// Value: protects=each request a node-server run sends names its own role in x-codebook-request (<runId>/sign-in, then <runId>/declared) beside the x-codebook-run both share, so the server's request context tells the sign-in's work from the declared request's; fails_when=both requests carry one value, or the header is missing, so a timer of the sign-in reads as the declared request's work; why_new=Issue 388 task 1 (O1 step 1): both requests carried only the same x-codebook-run; seam=the real sender and the fixture's /echo route; no_claim=the preload's use of the header (nodeRequestContextPreload.test.ts)
test('each request names its own role in x-codebook-request beside the shared run id', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const headersSeenFor = async (requestRole: 'sign-in' | 'declared') => {
    const { response } = sendDeclaredRequest({
      host: '127.0.0.1',
      port: server.port,
      request: { method: 'GET', path: '/echo' },
      runId: 'run-42',
      requestRole,
      verifyPeer: acceptPeer,
      signal: new AbortController().signal,
    })
    const { headers } = echoSchema.parse(JSON.parse((await response).body))
    return [headers['x-codebook-run'], headers['x-codebook-request']]
  }
  // Act
  const signIn = await headersSeenFor('sign-in')
  const declared = await headersSeenFor('declared')
  // Assert
  assert.deepEqual(signIn, ['run-42', 'run-42/sign-in'])
  assert.deepEqual(declared, ['run-42', 'run-42/declared'])
})

// protects=a body over 1 MiB is cut and the socket destroyed; fails_when=more than 1 MiB is kept or readCut is false; no_claim=memory use of the server
test('a response over 1 MiB is read to the limit and reported cut', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/big' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  })
  const observed = await response
  // Assert
  assert.equal(observed.status, 200)
  assert.equal(observed.bodyBytes, 1_048_576)
  assert.equal(observed.readCut, true)
  assert.match(
    observed.body,
    / … at least 1040384 more bytes \(cut at 1 MiB\)$/,
  )
})

// protects=3xx is the observation, never followed, and its Location is bounded; fails_when=the sender follows or relays another origin; no_claim=cookies
test('a redirect is the response and its Location shows a path or a note', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const send = (path: string) =>
    sendDeclaredRequest({
      host: '127.0.0.1',
      port: server.port,
      request: { method: 'GET', path },
      runId: 'run-1',
      verifyPeer: acceptPeer,
      signal: new AbortController().signal,
    }).response
  // Act
  const same = await send('/redirect-same')
  const other = await send('/redirect-other')
  // Assert
  assert.deepEqual(
    [same.status, same.location, other.status, other.location],
    [302, '/health', 302, '(another origin)'],
  )
})

// protects=4xx is an observed response not a failure; fails_when=404 rejects; no_claim=5xx specifics
test('a 404 resolves as a response', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const observed = await sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/missing' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  }).response
  // Assert
  assert.equal(observed.status, 404)
})

// protects=a reset before any response is REQUEST_FAILED and never retried; fails_when=the sender hangs, retries or throws another error; no_claim=the wording
test('a connection reset before a response rejects with REQUEST_FAILED and sends once', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/reset' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  })
  // Assert
  await assert.rejects(
    response,
    (error: unknown) =>
      error instanceof StudyError && error.code === 'REQUEST_FAILED',
  )
  const afterwards = await sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/echo' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  }).response
  assert.equal(afterwards.status, 200)
})

// protects=nothing is written to a peer the run refuses (TD-6 / listener ownership); fails_when=any byte reaches the server after verifyPeer throws; no_claim=how the run words the refusal
test('a refused peer receives zero bytes and written rejects with the refusal', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const refusal = new StudyError(
    'LISTENER_NOT_OWNED',
    'not the launched server',
  )
  let seen: { localPort: number; remotePort: number } | undefined
  // Act
  const { written, response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: {
      method: 'POST',
      path: '/echo',
      contentType: 'text/plain',
      body: 'do not send',
    },
    runId: 'run-1',
    verifyPeer: async (connection) => {
      seen = connection
      throw refusal
    },
    signal: new AbortController().signal,
  })
  // Assert
  await assert.rejects(written, refusal)
  await assert.rejects(response, refusal)
  assert.equal(seen?.remotePort, server.port)
  const counted = await sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/received-bytes' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  }).response
  assert.equal(counted.body, '{"bytes":0}')
})

// protects=the run's deadline stops the request; fails_when=abort leaves the socket open or resolves; no_claim=REQUEST_TIMEOUT mapping (the run's)
test('aborting the signal destroys the request and rejects with the abort reason', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const controller = new AbortController()
  const reason = new Error('request deadline')
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/health' },
    runId: 'run-1',
    verifyPeer: async () => {
      controller.abort(reason)
    },
    signal: controller.signal,
  })
  // Assert
  await assert.rejects(response, reason)
})

// protects=once the request was handed to the socket, an abort counts it as written (its bytes may be on the wire) and abandons only the response, so a Stop never reports "nothing was sent" for a request that went out; fails_when=written rejects after end() was called; no_claim=whether the server read the bytes
test('an abort after the request was handed to the socket counts it as written and abandons only the response', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const controller = new AbortController()
  const reason = new Error('stopped')
  // Act
  const { written, response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: {
      method: 'POST',
      path: '/echo',
      contentType: 'text/plain',
      body: 'sent',
    },
    runId: 'run-1',
    verifyPeer: () => {
      const accepted = Promise.resolve()
      // This reaction runs before the sender's own continuation, which calls end(); the abort it queues runs right after end().
      void accepted.then(() => queueMicrotask(() => controller.abort(reason)))
      return accepted
    },
    signal: controller.signal,
  })
  // Assert
  await assert.doesNotReject(written)
  await assert.rejects(response, reason)
})

// protects=a server's Content-Type cannot carry a credential or unbounded text into the chat; fails_when=the header is returned raw; no_claim=body redaction (covered)
test('a response Content-Type is redacted and bounded to 256 characters', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const observed = await sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/odd-content-type' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
  }).response
  // Assert
  assert.equal(
    observed.contentType,
    `text/plain; note=[masked];${'x'.repeat(230)}`,
  )
})

// protects=the run-lifetime signal does not keep a settled request alive; fails_when=the abort listener stays after the response or a refusal; no_claim=listener count of other code
test('the abort listener is removed once the request settles', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const controller = new AbortController()
  // Act
  await sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/health' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: controller.signal,
  }).response
  const refused = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/health' },
    runId: 'run-1',
    verifyPeer: async () => {
      throw new Error('refused')
    },
    signal: controller.signal,
  })
  await assert.rejects(refused.written, /refused/)
  // Assert
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
})

// protects=the sanitizer runs on the body before the 8192-byte cut; fails_when=the sender passes no sanitizer to the shaper; no_claim=the roots the run hides
test('the response body is sanitized before it is cut for display', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/health' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
    sanitize: (text) => text.replaceAll('ok', '<hidden>'),
  })
  const observed = await response
  // Assert
  assert.equal(observed.body, '{"status":"<hidden>"}')
})

// protects=the response promise settling when the body cannot be prepared (Cycle 0057 item 8: a throwing sanitizer left it pending), with a message that says the server did answer (ship adversarial review: a POST that reached the server must not read as unsent); fails_when=the sender marks the request settled before shaping so the throw leaves `response` unsettled, the message quotes the thrown error, or it does not name the server's answer and its status; no_claim=the sanitizer's own contract
test('a sanitizer that throws rejects the response with REQUEST_FAILED, saying the server answered and only its display failed', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/health' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
    sanitize: () => {
      throw new Error('secret-detail')
    },
  })
  const outcome = await Promise.race([
    response.then(
      () => 'resolved',
      (error: unknown) => error,
    ),
    new Promise((resolve) => setTimeout(() => resolve('pending'), 1_000)),
  ])
  // Assert
  assert.ok(outcome instanceof StudyError)
  assert.equal(outcome.code, 'REQUEST_FAILED')
  assert.equal(
    outcome.message,
    'The server answered with HTTP 200, but Codebook could not prepare the response body for display.',
  )
})

/**
 * Starts a loopback server that answers every request with two Set-Cookie headers and echoes the request's Cookie header as the body.
 * @param t - The test context; the server closes when the test ends.
 * @returns The listening port.
 */
async function startCookieServer(t: {
  after: (hook: () => void) => void
}): Promise<number> {
  const server = createServer((request, reply) => {
    reply.setHeader('Set-Cookie', ['sid=abc123; Path=/', 'theme=dark'])
    reply.setHeader('Content-Type', 'text/plain')
    reply.end(`cookie:${request.headers.cookie ?? 'none'}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('The cookie server has no port.')
  return address.port
}

// protects=the sign-in session cookie reaches the server and is absent otherwise; fails_when=cookie is dropped when given or a Cookie header appears when not given; no_claim=cookie scoping; real loopback server stands for the app
test('a given cookie is sent as the Cookie header and none is sent without one', async (t) => {
  // Arrange
  const port = await startCookieServer(t)
  const send = (cookie?: string) =>
    sendDeclaredRequest({
      host: '127.0.0.1',
      port,
      request: { method: 'GET', path: '/' },
      runId: 'run-1',
      verifyPeer: acceptPeer,
      signal: new AbortController().signal,
      ...(cookie === undefined ? {} : { cookie }),
    }).response
  // Act
  const withCookie = await send('sid=abc123; theme=dark')
  const withoutCookie = await send()
  // Assert
  assert.equal(withCookie.body, 'cookie:sid=abc123; theme=dark')
  assert.equal(withoutCookie.body, 'cookie:none')
})

// protects=both Set-Cookie values are handed over before the response resolves; fails_when=onSetCookie is not called, is called late, or loses a value; no_claim=cookie semantics
test('onSetCookie receives both Set-Cookie values before the response resolves', async (t) => {
  // Arrange
  const port = await startCookieServer(t)
  const received: (readonly string[])[] = []
  let resolvedBeforeCallback = false
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port,
    request: { method: 'GET', path: '/' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
    onSetCookie: (values) => received.push(values),
  })
  void response.then(() => {
    if (received.length === 0) resolvedBeforeCallback = true
  })
  await response
  // Assert
  assert.equal(resolvedBeforeCallback, false)
  assert.deepEqual(received, [['sid=abc123; Path=/', 'theme=dark']])
})

// protects=a throwing onSetCookie hook rejects the response with REQUEST_FAILED naming the status and never the thrown text; fails_when=the throw escapes as an uncaught exception, the response stays pending, or the error text is quoted; no_claim=the cookie hook's own logic (a throwing stand-in is injected)
test('a throwing onSetCookie hook rejects the response with REQUEST_FAILED without quoting the error', async (t) => {
  // Arrange
  const port = await startCookieServer(t)
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port,
    request: { method: 'GET', path: '/' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
    onSetCookie: () => {
      throw new Error('leaky-cookie-detail')
    },
  })
  const error = await response.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'REQUEST_FAILED')
  assert.equal(
    error.message,
    'The server answered with HTTP 200, but Codebook could not process its session cookies.',
  )
})

/**
 * Starts a loopback TCP server that counts every byte it receives and answers each connection with a fixed HTTP 200.
 * @param t - The test context; the server and its sockets close when the test ends.
 * @returns The listening port and a live count of received request bytes.
 */
async function startByteCountingServer(t: {
  after: (hook: () => void) => void
}): Promise<{ port: number; receivedBytes: () => number }> {
  let received = 0
  const sockets = new Set<Socket>()
  const server = createTcpServer((socket) => {
    sockets.add(socket)
    socket.on('data', (chunk) => {
      received += chunk.length
      socket.end(
        'HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
      )
    })
    socket.on('error', () => undefined)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  const address = server.address()
  if (address === null || typeof address === 'string')
    throw new Error('The byte-counting server has no port.')
  return { port: address.port, receivedBytes: () => received }
}

// protects=a run's last synchronous check (beforeWrite) can stop the real sender after the peer passed and before any request byte leaves; fails_when=the sender writes the request although beforeWrite threw, or rejects with another error; no_claim=the run's own stop bookkeeping
test(
  'a beforeWrite that throws leaves zero request bytes on the wire and rejects the send with its error',
  { timeout: 15_000 },
  async (t) => {
    // Arrange
    const server = await startByteCountingServer(t)
    const refusal = new StudyError(
      'RUN_NOT_READY',
      'A declared stop was withdrawn.',
    )
    // Act
    const { written, response } = sendDeclaredRequest({
      host: '127.0.0.1',
      port: server.port,
      request: { method: 'GET', path: '/health' },
      runId: 'run-1',
      verifyPeer: acceptPeer,
      beforeWrite: () => {
        throw refusal
      },
      signal: new AbortController().signal,
    })
    const writtenOutcome = await written.then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    const responseOutcome = await response.then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    // Give the server a moment to receive bytes that should never arrive.
    // gstack-timing-ok: the wait only lets bytes a regression wrote reach the server; a slower machine can make it miss a regression, never fail a correct build
    await new Promise((resolve) => setTimeout(resolve, 100))
    // Assert
    assert.equal(writtenOutcome, refusal)
    assert.equal(responseOutcome, refusal)
    assert.equal(server.receivedBytes(), 0)
  },
)

// protects=a beforeWrite that returns lets the real sender write its request; fails_when=the hook blocks or drops the write on the passing path; no_claim=response parsing
test(
  'a beforeWrite that returns lets the request reach the server',
  { timeout: 15_000 },
  async (t) => {
    // Arrange
    const server = await startByteCountingServer(t)
    let beforeWriteCalls = 0
    // Act
    const { written, response } = sendDeclaredRequest({
      host: '127.0.0.1',
      port: server.port,
      request: { method: 'GET', path: '/health' },
      runId: 'run-1',
      verifyPeer: acceptPeer,
      beforeWrite: () => {
        beforeWriteCalls += 1
      },
      signal: new AbortController().signal,
    })
    await written
    const observed = await response
    // Assert
    assert.equal(beforeWriteCalls, 1)
    assert.equal(observed.status, 200)
    assert.ok(server.receivedBytes() > 0)
  },
)

// Value: protects=Step 7 Coverage Gap #1: async Promise-returning onSetCookie pauses response body delivery until registration resolves, rejects cleanly without quoting error text when rejected, and refuses early FIN before response completion; fails_when=body resolves before async onSetCookie settles or rejected async hook leaks error text; no_claim=SecretWriteGate internals (tested in learnerSecretCheckpointRecovery.test.ts)
test(
  'async onSetCookie pauses response delivery until settled and handles rejection without leaking details',
  { timeout: 15_000 },
  async (t) => {
    // Arrange
    const port = await startCookieServer(t)
    let hookSettled = false
    let hookEntered!: () => void
    const hookEnteredPromise = new Promise<void>((resolve) => {
      hookEntered = resolve
    })
    let releaseHook!: () => void
    const hookGate = new Promise<void>((resolve) => {
      releaseHook = resolve
    })

    // Act 1: async resolving hook holds response until hook resolves.
    const { response } = sendDeclaredRequest({
      host: '127.0.0.1',
      port,
      request: { method: 'GET', path: '/' },
      runId: 'run-async-cookie',
      verifyPeer: acceptPeer,
      signal: new AbortController().signal,
      onSetCookie: async () => {
        hookEntered()
        await hookGate
        hookSettled = true
      },
    })
    let resolvedEarly = false
    void response.then(() => {
      if (!hookSettled) resolvedEarly = true
    })
    await hookEnteredPromise
    await Promise.resolve()
    assert.equal(resolvedEarly, false)
    releaseHook()
    const observed = await response

    // Assert 1
    assert.equal(hookSettled, true)
    assert.equal(resolvedEarly, false)
    assert.equal(observed.status, 200)

    // Act 2: async rejecting hook fails with REQUEST_FAILED without quoting thrown detail.
    const rejected = sendDeclaredRequest({
      host: '127.0.0.1',
      port,
      request: { method: 'GET', path: '/' },
      runId: 'run-async-cookie-reject',
      verifyPeer: acceptPeer,
      signal: new AbortController().signal,
      onSetCookie: async () => {
        await Promise.resolve()
        throw new Error('sensitive-async-cookie-detail')
      },
    }).response.then(
      () => undefined,
      (error: unknown) => error,
    )
    const thrown = await rejected

    // Assert 2
    assert.ok(thrown instanceof StudyError)
    assert.equal(thrown.code, 'REQUEST_FAILED')
    assert.equal(
      thrown.message.includes('sensitive-async-cookie-detail'),
      false,
    )

    // Act 3: server closes connection with early FIN (aborted before full Content-Length body) while async onSetCookie is pending.
    let triggerServerFin!: () => void
    const triggerServerFinPromise = new Promise<void>((resolve) => {
      triggerServerFin = resolve
    })
    let serverSocketEnded!: () => void
    const serverSocketEndedPromise = new Promise<void>((resolve) => {
      serverSocketEnded = resolve
    })
    let releaseEarlyFinHook!: () => void
    const earlyFinHookGate = new Promise<void>((resolve) => {
      releaseEarlyFinHook = resolve
    })
    let earlyFinHookEntered!: () => void
    const earlyFinHookEnteredPromise = new Promise<void>((resolve) => {
      earlyFinHookEntered = resolve
    })
    const earlyFinServer = createServer((_request, response) => {
      response.setHeader('content-length', '200')
      response.setHeader('set-cookie', 'sid=a; Path=/')
      response.writeHead(200)
      response.write('partial')
      void triggerServerFinPromise.then(() => {
        response.socket?.once('close', () => {
          serverSocketEnded()
        })
        response.socket?.end()
      })
    })
    await new Promise<void>((resolve) =>
      earlyFinServer.listen(0, '127.0.0.1', () => resolve()),
    )
    t.after(
      () =>
        new Promise<void>((resolve) => earlyFinServer.close(() => resolve())),
    )
    const earlyFinAddress = earlyFinServer.address()
    assert.ok(earlyFinAddress && typeof earlyFinAddress === 'object')
    const earlyFinPort = earlyFinAddress.port
    const earlyFinResult = sendDeclaredRequest({
      host: '127.0.0.1',
      port: earlyFinPort,
      request: { method: 'GET', path: '/' },
      runId: 'run-async-cookie-early-fin',
      verifyPeer: acceptPeer,
      signal: new AbortController().signal,
      onSetCookie: async () => {
        earlyFinHookEntered()
        triggerServerFin()
        await serverSocketEndedPromise
        // Yield one I/O turn so the client socket processes the premature FIN while `incoming` is paused inside onSetCookie.
        await new Promise<void>((resolve) => setImmediate(resolve))
        await earlyFinHookGate
      },
    }).response.then(
      () => undefined,
      (error: unknown) => error,
    )
    await earlyFinHookEnteredPromise
    await serverSocketEndedPromise
    // Assert 3 (Minor #16): response rejects immediately on premature FIN without waiting for onSetCookie to finish.
    let earlyFinError: unknown
    try {
      earlyFinError = await earlyFinResult
    } finally {
      releaseEarlyFinHook()
    }
    assert.ok(earlyFinError instanceof StudyError)
    assert.equal(earlyFinError.code, 'REQUEST_FAILED')
  },
)

// protects=what a stream shows once a hold on it ends or a value is learned, also when nothing more arrives; fails_when=the text prepared before is shown for good: nothing at all, or a value that is a secret by now; no_claim=when the run learns a value
test('an open response is prepared again once another part of it may be shown', async (t) => {
  // Arrange
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/plain' })
    response.write('welcome guest\n\n')
  })
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const abort = new AbortController()
  let mask = { revision: 1, show: (_text: string) => '' }
  const { response, responseSoFar } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: address.port,
    request: { method: 'GET', path: '/' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: abort.signal,
    settledPart: (text) => mask.show(text),
    settledRevision: () => mask.revision,
  })
  const ended = response.catch(() => 'aborted')
  await waitUntil(
    () => responseSoFar()?.bodyBytes === 15,
    'the first part of the stream',
    5_000,
  )
  // Act
  const whileHeld = responseSoFar()?.body
  mask = {
    revision: 2,
    show: (text) => text.replace('guest', '[masked]'),
  }
  const onceKnown = responseSoFar()?.body
  abort.abort(new Error('done'))
  await ended
  // Assert
  assert.equal(whileHeld, ' … at least 15 more bytes (still open)')
  assert.equal(onceKnown, 'welcome [masked]\n\n … more (still open)')
})

// protects=a token never stands in the answer that gives it, and goes out in its own header; fails_when=the body is shaped before the run read it, or the header is not sent; no_claim=where the token stands in the body
test('a body is handed over whole before it is shaped, and a carried token is sent in its header', async (t) => {
  // Arrange
  const server = await startFixtureServer(t)
  const known: string[] = []
  // Act
  const { response } = sendDeclaredRequest({
    host: '127.0.0.1',
    port: server.port,
    request: { method: 'GET', path: '/echo' },
    runId: 'run-1',
    verifyPeer: acceptPeer,
    signal: new AbortController().signal,
    tokenHeaders: { 'x-csrf-token': 'opaque-token-77' },
    onBody: async (body) => {
      await Promise.resolve()
      if (body.toString('utf8').includes('opaque-token-77'))
        known.push('opaque-token-77')
    },
    sanitize: (text) =>
      known.reduce((masked, value) => masked.replaceAll(value, '•'), text),
  })
  const echoed = echoSchema.parse(JSON.parse((await response).body))
  // Assert
  assert.equal(echoed.headers['x-csrf-token'], '•')
})
