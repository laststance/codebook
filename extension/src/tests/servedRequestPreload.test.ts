import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { request as httpRequest, type OutgoingHttpHeaders } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { SERVED_REQUEST_EXPRESSION } from '../constants'
import { SERVED_REQUEST_PRELOAD } from '../runtimeSupport/servedRequestPath'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { servedRequestAnswerOf } from '../utils/servedRequestAnswerOf'

import { removeTestFolder } from './utils/removeTestFolder'

/** The origin that the browser writes into a request of the extension. */
const EXTENSION_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'

/** What a server's code asks where a debugger would: the product's expression, in the scope and the context of the code that runs. */
const ASK = `(0, eval)(${JSON.stringify(SERVED_REQUEST_EXPRESSION)})`

/** A server that reads its body with listeners behind a router which rewrites the address, and says at each step which request it works for. */
const ROUTER_SERVER = `
const answers = async (request, response) => {
  const said = { atStart: ${ASK} }
  // A router of an application cuts its own prefix off.
  request.url = '/'
  said.afterRouter = ${ASK}
  await new Promise((resolve) => request.on('data', () => (said.inData = ${ASK})).on('end', () => {
    said.inEnd = ${ASK}
    resolve()
  }))
  said.afterAwait = ${ASK}
  await new Promise((resolve) => setTimeout(resolve, Number(request.headers['x-wait'] ?? 1)))
  said.afterTimer = ${ASK}
  response.on('finish', () => console.log('finished ' + ${ASK}))
  response.end(JSON.stringify(said))
}
`

/** Starts the server on a port of the system's choice and prints it, as a server prints its address. */
const LISTEN = `
const server = createServer(answers)
server.listen(0, '127.0.0.1', () => console.log('port ' + server.address().port))
`

/**
 * Runs a server in a Node process of its own, with the preload that a run of an extension imports into it.
 * @param t - The test, which ends the process and removes its folder.
 * @param entry - The entry's file name and text.
 * @param options.preload - `false` for the same server as the learner starts it.
 * @returns The port, and what the process has printed besides it.
 */
async function startServerProcess(
  t: TestContext,
  entry: { name: string; text: string },
  { preload = true }: { preload?: boolean } = {},
) {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-served-request-'))
  await writeFile(join(folder, entry.name), entry.text)
  const child = spawn(
    process.execPath,
    [...(preload ? ['--import', SERVED_REQUEST_PRELOAD] : []), entry.name],
    { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  const ended = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  )
  t.after(async () => {
    child.kill('SIGKILL')
    await ended
    await removeTestFolder(folder)
  })
  const port = await waitUntil(
    () => Number(/^port (\d+)$/m.exec(stdout)?.[1] ?? 0),
    `the server's port (${stderr})`,
  )
  return {
    port,
    printed: () => ({
      stdout: stdout.replace(/^port \d+\n/m, ''),
      stderr,
    }),
  }
}

/** Sends one request and reads its whole answer. */
function send(
  port: number,
  path: string,
  {
    method = 'GET',
    headers = {},
    body,
  }: { method?: string; headers?: OutgoingHttpHeaders; body?: string } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: '127.0.0.1', port, method, path, headers },
      (response) => {
        let text = ''
        response.on('data', (chunk: Buffer) => (text += chunk.toString()))
        response.on('end', () => resolve(text))
      },
    )
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

/** The hash under which an address leaves the server's process. */
const hashOf = (target: string): string =>
  createHash('sha256').update(target).digest('hex')

/** Reads each answer of the server as the run reads it from a paused frame. */
function readAnswers(text: string): Record<string, unknown> {
  const said: unknown = JSON.parse(text)
  assert.ok(typeof said === 'object' && said !== null)
  return Object.fromEntries(
    Object.entries(said).map(([step, answer]) => [
      step,
      servedRequestAnswerOf(typeof answer === 'string' ? answer : undefined),
    ]),
  )
}

for (const { kind, entry } of [
  {
    kind: 'a CommonJS entry',
    entry: {
      name: 'server.cjs',
      text: `const { createServer } = require('node:http')\n${ROUTER_SERVER}${LISTEN}`,
    },
  },
  {
    kind: 'an ES module entry',
    entry: {
      name: 'server.mjs',
      text: `import { createServer } from 'node:http'\n${ROUTER_SERVER}${LISTEN}`,
    },
  },
])
  // Value: protects=a stop anywhere in a route names the request as the extension sent it, however far into the route it stands; fails_when=the name is read from request.url, which a router has rewritten, or the request is lost behind a body listener, an await or a timer, so a stop there reads as run for no request; seam=the built preload in a real Node process with a node:http server; no_claim=the read on a paused frame (extensionApiServerProcess.test.ts)
  test(`a route of ${kind} knows its request behind a router, a body read with listeners, an await and a timer`, async (t) => {
    // Arrange
    const server = await startServerProcess(t, entry)
    // Act
    const text = await send(server.port, '/links?token=typed-by-nobody', {
      method: 'POST',
      headers: { Origin: EXTENSION_ORIGIN },
      body: '{"title":"A page"}',
    })
    // Assert
    const saved = {
      kind: 'request',
      request: {
        method: 'POST',
        path: '/links',
        hash: hashOf('/links?token=typed-by-nobody'),
        origin: EXTENSION_ORIGIN,
        asksFirst: false,
        isAnswered: false,
      },
    }
    assert.deepEqual(readAnswers(text), {
      atStart: saved,
      afterRouter: saved,
      inData: saved,
      inEnd: saved,
      afterAwait: saved,
      afterTimer: saved,
    })
    // What the route does once its answer is out still belongs to the request, and says that it is answered.
    const finished = await waitUntil(
      () => /^finished (.*)$/m.exec(server.printed().stdout)?.[1],
      'the line after the answer',
    )
    assert.deepEqual(servedRequestAnswerOf(finished), {
      kind: 'request',
      request: { ...saved.request, isAnswered: true },
    })
    // The query can hold what nobody should read, so it stays in the process.
    assert.equal(text.includes('typed-by-nobody'), false)
  })

// Value: protects=a popup that asks for two things at once is told which of them a paused route answers; fails_when=the later request replaces the earlier one for the whole process, so the first route names the second request once it goes on; seam=two requests that a real server handles side by side, the first one longer; no_claim=two of the same address (extensionRequestLogServedBy.test.ts)
test('two requests at once keep their own names until both are answered', async (t) => {
  // Arrange
  const server = await startServerProcess(t, {
    name: 'server.cjs',
    text: `const { createServer } = require('node:http')\n${ROUTER_SERVER}${LISTEN}`,
  })
  // Act
  const slow = send(server.port, '/slow', { headers: { 'X-Wait': '200' } })
  const fast = send(server.port, '/fast', { headers: { 'X-Wait': '50' } })
  const texts = await Promise.all([slow, fast])
  // Assert
  assert.deepEqual(
    texts
      .map(readAnswers)
      .map(({ atStart, afterTimer }) => [
        Reflect.get(Object(Reflect.get(Object(atStart), 'request')), 'path'),
        Reflect.get(Object(Reflect.get(Object(afterTimer), 'request')), 'path'),
      ]),
    [
      ['/slow', '/slow'],
      ['/fast', '/fast'],
    ],
  )
})

// Value: protects=work that the server does by itself is not told as an answer to the extension; fails_when=a timer of the start takes the name of a request that arrived meanwhile; seam=a real server whose start sets a timer that outlives a request; no_claim=a timer that a route sets, which belongs to its request
test('a timer that the server set at its start works for no request, also after requests came', async (t) => {
  // Arrange
  const server = await startServerProcess(t, {
    name: 'server.cjs',
    text: `const { createServer } = require('node:http')
const atLoad = ${ASK}
let inTimer = 'never ran'
setInterval(() => { inTimer = ${ASK} }, 5)
const answers = (request, response) => setTimeout(() => response.end(JSON.stringify({ atLoad, inTimer })), 30)
${LISTEN}`,
  })
  await send(server.port, '/first')
  // Act
  const text = await send(server.port, '/second')
  // Assert
  assert.deepEqual(readAnswers(text), {
    atLoad: { kind: 'none' },
    inTimer: { kind: 'none' },
  })
})

// Value: protects=the browser's question before a request is told apart from the request that a learner waits for, and from an OPTIONS request of the extension's own; fails_when=a stop in shared middleware names the question as the request; seam=a real server; no_claim=that Chrome asks before a request of an extension
test('the browser’s question before a request is told apart from an OPTIONS request', async (t) => {
  // Arrange
  const server = await startServerProcess(t, {
    name: 'server.cjs',
    text: `const { createServer } = require('node:http')
const answers = (request, response) => response.end(JSON.stringify({ said: ${ASK} }))
${LISTEN}`,
  })
  const asksFirstOf = (text: string): unknown =>
    Reflect.get(
      Object(Reflect.get(Object(readAnswers(text).said), 'request')),
      'asksFirst',
    )
  // Act
  const question = await send(server.port, '/links', {
    method: 'OPTIONS',
    headers: {
      Origin: EXTENSION_ORIGIN,
      'Access-Control-Request-Method': 'POST',
    },
  })
  const ownOptions = await send(server.port, '/links', { method: 'OPTIONS' })
  // Assert
  assert.equal(asksFirstOf(question), true)
  assert.equal(asksFirstOf(ownOptions), false)
})

// Value: protects=the learner's server behaves and prints as it does without Codebook: the request it sees has the same raw headers, headers and own keys, and a subscriber of its own to Node's channel still changes them; fails_when=the preload reads request.headers, leaves a member on the request, or writes a line; seam=one server run twice, with and without the preload; no_claim=process.execArgv, which names the preload as in every server run
test('the application sees the same request and prints the same lines as without the preload', async (t) => {
  // Arrange
  const entry = {
    name: 'server.cjs',
    text: `const { createServer } = require('node:http')
const { subscribe } = require('node:diagnostics_channel')
subscribe('http.server.request.start', ({ request }) => {
  const at = request.rawHeaders.indexOf('X-Tenant')
  if (at >= 0) request.rawHeaders[at + 1] = request.rawHeaders[at + 1].toLowerCase()
})
const answers = (request, response) => {
  console.log('asked ' + request.url)
  response.end(JSON.stringify({
    rawHeaders: request.rawHeaders,
    headers: request.headers,
    requestKeys: Object.keys(request),
    responseKeys: Object.keys(response),
    globals: Object.keys(globalThis),
  }))
}
${LISTEN}`,
  }
  const followed = await startServerProcess(t, entry)
  const plain = await startServerProcess(t, entry, { preload: false })
  const headers = {
    Host: 'links.test',
    Origin: EXTENSION_ORIGIN,
    'X-Tenant': 'ACME',
    'X-Twice': ['one', 'two'],
  }
  // Act
  const withPreload = await send(followed.port, '/links', { headers })
  const without = await send(plain.port, '/links', { headers })
  // The line and the answer come over two pipes.
  for (const { printed } of [followed, plain])
    await waitUntil(
      () => printed().stdout.endsWith('\n'),
      "the server's own line",
    )
  // Assert
  const seen: unknown = JSON.parse(withPreload)
  assert.deepEqual(seen, JSON.parse(without))
  assert.equal(
    Reflect.get(Object(Reflect.get(Object(seen), 'headers')), 'x-tenant'),
    'acme',
  )
  assert.deepEqual(followed.printed(), {
    stdout: 'asked /links\n',
    stderr: '',
  })
  assert.deepEqual(plain.printed(), followed.printed())
})

// Value: protects=a process that Codebook's preload is not in, or one that answers something else, names no request instead of a wrong one; fails_when=text of the learner's process is taken as an answer; seam=the reader of the answer; no_claim=nothing
test('an answer that is none of the preload’s is read as unknown', () => {
  // Act
  const answers = [
    undefined,
    "'unknown'",
    "'none'",
    '',
    '{"method":"GET"}',
    `{"method":"GET","path":"/links","hash":"not a hash","asksFirst":false}`,
  ].map((text) => servedRequestAnswerOf(text).kind)
  // Assert
  assert.deepEqual(answers, [
    'unknown',
    'unknown',
    'none',
    'unknown',
    'unknown',
    'unknown',
  ])
})
