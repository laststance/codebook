import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import {
  createServer,
  request as httpRequest,
  IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http'
import { test, type TestContext } from 'node:test'
import { runInThisContext } from 'node:vm'

// The preload as a node-server run imports it into the server process: here into this test's own process, whose servers it then sees.
import '../runtimeSupport/nodeRequestContext'
import { NODE_SERVER_REQUEST_CONTEXT_EXPRESSION } from '../constants'
import type { RequestContextHolder } from '../runtimeSupport/requestContextHolder'
import { requestContextAnswerOf } from '../utils/requestContextAnswerOf'

/**
 * Tells whether a value is the request-context holder the preload installs.
 * @param value - What the global symbol holds.
 * @returns `true` for an object with the store and the set of values met.
 */
function isHolder(value: unknown): value is RequestContextHolder {
  return (
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, 'store') instanceof AsyncLocalStorage &&
    Reflect.get(value, 'seen') instanceof Set
  )
}

/** The holder the preload installed in this process. */
function holderOfProcess(): RequestContextHolder {
  const holder: unknown = Reflect.get(
    globalThis,
    Symbol.for('codebook.request'),
  )
  assert.ok(isHolder(holder))
  return holder
}

/**
 * Starts a `node:http` server in this process; it is closed after the test.
 * @param t - The test, which closes the server when it ends.
 * @param handler - The server's request handler.
 * @returns The port it listens on.
 */
async function startServer(
  t: TestContext,
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<number> {
  const server = createServer(handler)
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  )
  await new Promise<void>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve()),
  )
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return address.port
}

/**
 * Reads the request of an `http.server.request.start` message, as a subscriber of the server's own does.
 * @param message - What the channel delivered.
 * @returns The request; `undefined` for a message without one.
 */
function requestOfStart(message: unknown): IncomingMessage | undefined {
  const request: unknown =
    typeof message === 'object' && message !== null
      ? Reflect.get(message, 'request')
      : undefined
  return request instanceof IncomingMessage ? request : undefined
}

/**
 * Sends one request and reads its whole answer.
 * @param port - The server's port.
 * @param options - The method, the `x-codebook-request` value (none when absent), other headers (a list value goes out as one header line per item) and a body.
 * @returns The answer's body.
 */
function send(
  port: number,
  options: {
    method?: string
    codebookRequest?: string
    headers?: OutgoingHttpHeaders
    body?: string
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: '127.0.0.1',
        port,
        method: options.method ?? 'GET',
        path: '/',
        headers: {
          Connection: 'close',
          ...(options.codebookRequest === undefined
            ? {}
            : { 'x-codebook-request': options.codebookRequest }),
          ...options.headers,
        },
      },
      (response) => {
        let body = ''
        response.on('data', (chunk: Buffer) => (body += chunk.toString('utf8')))
        response.on('end', () => resolve(body))
      },
    )
    outgoing.on('error', reject)
    outgoing.end(options.body)
  })
}

// Value: protects=the preload gives the handler of a request that carries x-codebook-request that value as its context, and the timer and the promise the handler starts carry it on; fails_when=the request-start subscription is missing, enters no value, or the value is lost across the timer or the promise, so a stop in work the declared request scheduled reads as outside the request; why_new=Issue 388 task 1 (O1): the preload is new; seam=the real preload in this test's process and a real node:http server; no_claim=a debugger's read on a paused frame (the real-process tests do it)
test('a handler and the timer and promise it starts run in the context of the Codebook request they serve', async (t) => {
  // Arrange
  const holder = holderOfProcess()
  const port = await startServer(t, (_request, response) => {
    const inHandler = holder.store.getStore()
    setTimeout(() => {
      const inTimer = holder.store.getStore()
      void Promise.resolve().then(() =>
        response.end(
          JSON.stringify({
            inHandler,
            inTimer,
            inPromise: holder.store.getStore(),
          }),
        ),
      )
    }, 1)
  })
  // Act
  const answer = await send(port, { codebookRequest: 'run-1/declared' })
  // Assert
  assert.deepEqual(JSON.parse(answer), {
    inHandler: 'run-1/declared',
    inTimer: 'run-1/declared',
    inPromise: 'run-1/declared',
  })
})

// Value: protects=a handler that reads its body with data and end listeners keeps the request's context in those listeners and the work they start; fails_when=only the request event gets the context, so on Node 24 (AsyncLocalStorage over AsyncContextFrame runs the body's events in the connection's context) the declared request's own stop after a callback-style body read reads as outside the request; why_new=measured on Node 24.22.1 while implementing Issue 388: enterWith alone left the end listener without the value; seam=the real preload and a real node:http server reading a 100 kB body; no_claim=other emitters the handler creates itself
test('a callback-style body read keeps the request context in its data and end listeners', async (t) => {
  // Arrange
  const holder = holderOfProcess()
  const port = await startServer(t, (request, response) => {
    const inData: Array<string | undefined> = []
    request.on('data', () => inData.push(holder.store.getStore()))
    request.on('end', () => {
      const inEnd = holder.store.getStore()
      setTimeout(
        () =>
          response.end(
            JSON.stringify({
              everyDataChunk: [...new Set(inData)],
              inEnd,
              inTimerFromEnd: holder.store.getStore(),
            }),
          ),
        1,
      )
    })
  })
  // Act
  const answer = await send(port, {
    method: 'POST',
    codebookRequest: 'run-1/declared',
    body: 'x'.repeat(100_000),
  })
  // Assert
  assert.deepEqual(JSON.parse(answer), {
    everyDataChunk: ['run-1/declared'],
    inEnd: 'run-1/declared',
    inTimerFromEnd: 'run-1/declared',
  })
})

// Value: protects=work started outside every Codebook request (a timer the process starts by itself) and a request that carries no x-codebook-request run with no context, a header of another shape is ignored, and seen lists only the values Codebook sends; fails_when=a value leaks into work no Codebook request started, or a foreign header enters a context or seen, so such work could pass for the declared request's; why_new=Issue 388 task 1 (O1); seam=the real preload and a real node:http server; no_claim=the run's decision from these answers (the classify tests)
test('work outside every request and requests without a Codebook value carry no context, and seen lists only Codebook values', async (t) => {
  // Arrange
  const holder = holderOfProcess()
  const inOwnTimer = await new Promise<string | undefined>((resolve) =>
    setTimeout(() => resolve(holder.store.getStore()), 1),
  )
  const port = await startServer(t, (_request, response) =>
    response.end(JSON.stringify({ context: holder.store.getStore() ?? null })),
  )
  // Act
  const withoutHeader = await send(port)
  const otherShape = await send(port, { codebookRequest: 'run-1/other' })
  const signIn = await send(port, { codebookRequest: 'run-2/sign-in' })
  // Assert
  assert.equal(inOwnTimer, undefined)
  assert.deepEqual(JSON.parse(withoutHeader), { context: null })
  assert.deepEqual(JSON.parse(otherShape), { context: null })
  assert.deepEqual(JSON.parse(signIn), { context: 'run-2/sign-in' })
  assert.equal(holder.seen.has('run-1/other'), false)
  assert.equal(holder.seen.has('run-2/sign-in'), true)
})

// Value: protects=the preload reads x-codebook-request from rawHeaders and never builds request.headers, so a request-start subscriber of the server's own that normalizes rawHeaders before its first headers read finds its change in request.headers, as without Codebook, on requests with and without the Codebook header; fails_when=the preload reads request.headers, which Node 24 builds once from rawHeaders and keeps, so the subscriber and the handler read the header as the client sent it; why_new=Cycle 0155 /gstack-ship pass 1 (Codex structured): the preload read request.headers at the request's start; seam=the real preload in this test's process, a later request-start subscriber standing for the server's own, and a real node:http server over HTTP/1.1; no_claim=middleware in the request handler (Node 24.22.1 builds request.headers itself before the request event, preload or not)
test('a request-start subscriber of the server that normalizes rawHeaders finds its change in request.headers, with and without the Codebook header', async (t) => {
  // Arrange
  const lowercaseTenant = (message: unknown): void => {
    const rawHeaders = requestOfStart(message)?.rawHeaders ?? []
    const index = rawHeaders.findIndex(
      (name) => name.toLowerCase() === 'x-tenant',
    )
    // Only a request that names a tenant has a value to normalize.
    if (index >= 0)
      rawHeaders[index + 1] = rawHeaders[index + 1]?.toLowerCase() ?? ''
  }
  subscribe('http.server.request.start', lowercaseTenant)
  t.after(() => {
    unsubscribe('http.server.request.start', lowercaseTenant)
  })
  const port = await startServer(t, (request, response) =>
    response.end(JSON.stringify({ tenant: request.headers['x-tenant'] })),
  )
  // Act
  const withCodebook = await send(port, {
    codebookRequest: 'run-4/declared',
    headers: { 'X-Tenant': 'ACME' },
  })
  const withoutCodebook = await send(port, { headers: { 'X-Tenant': 'ACME' } })
  // Assert
  assert.deepEqual(JSON.parse(withCodebook), { tenant: 'acme' })
  assert.deepEqual(JSON.parse(withoutCodebook), { tenant: 'acme' })
})

// Value: protects=the preload's raw header read keeps what request.headers gave it: a Codebook header whose name the client wrote in capitals carries its value, and one sent twice carries no context and enters no value in seen; fails_when=the raw read matches the name case-sensitively, so a client or proxy that capitalizes header names loses the request's context, or it takes one of two repeated values, so a request that names two roles passes for one of them; why_new=the preload now reads rawHeaders, where Node keeps each name as sent and each repeat apart (request.headers lowercased the names and joined a repeat into one value, which Codebook refuses); seam=the real preload in this test's process and a real node:http server; no_claim=header spellings Node's parser refuses
test('a Codebook header written in capitals carries its value and one sent twice carries no context', async (t) => {
  // Arrange
  const holder = holderOfProcess()
  const port = await startServer(t, (_request, response) =>
    response.end(JSON.stringify({ context: holder.store.getStore() ?? null })),
  )
  // Act
  const capitalized = await send(port, {
    headers: { 'X-Codebook-Request': 'run-5/declared' },
  })
  const repeated = await send(port, {
    headers: { 'x-codebook-request': ['run-6/declared', 'run-6/sign-in'] },
  })
  // Assert
  assert.deepEqual(JSON.parse(capitalized), { context: 'run-5/declared' })
  assert.deepEqual(JSON.parse(repeated), { context: null })
  assert.deepEqual(
    {
      declared: holder.seen.has('run-6/declared'),
      signIn: holder.seen.has('run-6/sign-in'),
    },
    { declared: false, signIn: false },
  )
})

// Value: protects=the expression the debugger evaluates on a paused frame reads the holder this preload installs: inside a request it answers that request's value and every value met, outside it a context of null; fails_when=the expression and the holder disagree (symbol, field names, shape), so every read answers no answer or no-store and the run silently keeps timing; why_new=Issue 388 task 1: the preload cannot import the constant it must match; seam=the product's expression text evaluated in this process, inside a real request's handler and at the top level; no_claim=an evaluate on a paused call frame (the real-process tests do it)
test('the product expression answers the request context the preload keeps, inside and outside a request', async (t) => {
  // Arrange
  const evaluate = (): unknown =>
    // The expression runs in this process's global scope and current async context, as the frame read sees the holder.
    runInThisContext(NODE_SERVER_REQUEST_CONTEXT_EXPRESSION)
  const port = await startServer(t, (_request, response) =>
    response.end(String(evaluate())),
  )
  // Act
  const inside = requestContextAnswerOf(
    await send(port, { codebookRequest: 'run-3/declared' }),
  )
  const outside = requestContextAnswerOf(evaluate())
  // Assert
  assert.ok(inside?.kind === 'read')
  assert.equal(inside.context, 'run-3/declared')
  assert.ok(inside.seen.includes('run-3/declared'))
  assert.ok(outside?.kind === 'read')
  assert.equal(outside.context, null)
})
