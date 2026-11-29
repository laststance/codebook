import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { Protocol } from 'devtools-protocol'

import { NODE_SERVER_REQUEST_CONTEXT_EXPRESSION } from '../constants'
import { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { CodebookRequestRole } from '../utils/codebookRequestHeaderValue'
import { launchNodeServer } from '../utils/launchNodeServer'
import { readListeningPortsOfProcess } from '../utils/readListeningPortsOfProcess'
import { requestContextAnswerOf } from '../utils/requestContextAnswerOf'
import {
  requestContextVerdict,
  type RequestContextVerdict,
} from '../utils/requestContextVerdict'
import { resolveNodeServerLaunch } from '../utils/resolveNodeServerLaunch'
import { sendDeclaredRequest } from '../utils/sendDeclaredRequest'

import { removeTestFolder } from './utils/removeTestFolder'

/** The run id the requests carry and the verdicts are judged against. */
const RUN_ID = 'bun-run'

/** How long one real-Bun test may run, its server's start and stop included, before it fails. */
const BUN_TEST_TIMEOUT_MS = 60_000

/** Who reached the declared line, and what the request context said about it. */
type ObservedStop = {
  origin: string
  verdict: RequestContextVerdict | undefined
}

/**
 * The Bun server of these tests: a `routes` handler signs in, `fetch` answers the declared request, and the declared line is a `debugger` statement in `explain`, which every origin reaches with its own name.
 * Every server of these tests listens on port 0: Bun's own bind takes a port the system picks, which no other process holds, and {@link bunContextServer} reads it from the launched process.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out; `boot-interval`: an interval started at boot does.
 * @returns The server's TypeScript source.
 */
function bunServerSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    "if (mode === 'boot-interval') onceDeclaredIsOut(() => explain('boot interval'))",
    'Bun.serve({',
    '  port,',
    "  hostname: '127.0.0.1',",
    '  routes: {',
    "    '/sign-in': {",
    '      POST: async (request: Request) => {',
    '        await request.text()',
    "        if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "        return new Response('{}', { headers: { 'Set-Cookie': 'sid=fixture-session; Path=/' } })",
    '      },',
    '    },',
    '  },',
    '  async fetch() {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '})',
    '',
  ].join('\n')
}

/**
 * A Bun server that is the entry's default export, as a Hono app on Bun is: Bun serves it itself, and its `fetch` answers both the sign-in and the declared request; the declared line is the `debugger` statement in `explain`, as in {@link bunServerSource}.
 * @param mode - `sign-in-timer`: a timer the sign-in starts reaches the line once the declared request is out.
 * @returns The server's TypeScript source.
 */
function bunDefaultExportSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'export default {',
    '  port,',
    "  hostname: '127.0.0.1',",
    '  async fetch(request: Request): Promise<Response> {',
    "    if (new URL(request.url).pathname === '/sign-in') {",
    '      await request.text()',
    "      if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "      return new Response('{}')",
    '    }',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '}',
    '',
  ].join('\n')
}

/**
 * A Bun server whose sign-in route is a plain function, the form Bun's documentation shows first (`'/sign-in': (request) => …`), where {@link bunServerSource} declares a per-method object; `fetch` answers the declared request.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out.
 * @returns The server's TypeScript source.
 */
function bunPlainFunctionRouteSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'Bun.serve({',
    '  port,',
    "  hostname: '127.0.0.1',",
    '  routes: {',
    "    '/sign-in': async (request: Request) => {",
    '      await request.text()',
    "      if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "      return new Response('{}')",
    '    },',
    '  },',
    '  async fetch() {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '})',
    '',
  ].join('\n')
}

/**
 * A Bun server whose options are an instance of a configuration class that keeps its port in a private field behind a getter (`get port() { return this.#port }`); its `routes` sign the learner in and its `fetch` answers the declared request, as in {@link bunServerSource}.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out.
 * @returns The server's TypeScript source.
 */
function bunOptionsClassSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'class ServerOptions {',
    '  #port: number',
    '  constructor(value: number) {',
    '    this.#port = value',
    '  }',
    '  get port(): number {',
    '    return this.#port',
    '  }',
    "  hostname = '127.0.0.1'",
    '  routes = {',
    "    '/sign-in': {",
    '      POST: async (request: Request) => {',
    '        await request.text()',
    "        if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "        return new Response('{}')",
    '      },',
    '    },',
    '  }',
    '  async fetch(): Promise<Response> {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  }',
    '}',
    'Bun.serve(new ServerOptions(port))',
    '',
  ].join('\n')
}

/**
 * A Bun server whose sign-in route is a per-method object with its `POST` defined by `Object.defineProperty`, so not enumerable, which Bun serves all the same (Bun 1.4.5); `fetch` answers the declared request.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out.
 * @returns The server's TypeScript source.
 */
function bunHiddenMethodRouteSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'const signIn = {}',
    "Object.defineProperty(signIn, 'POST', {",
    '  value: async (request: Request) => {',
    '    await request.text()',
    "    if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "    return new Response('{}')",
    '  },',
    '})',
    'Bun.serve({',
    '  port,',
    "  hostname: '127.0.0.1',",
    "  routes: { '/sign-in': signIn },",
    '  async fetch() {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '})',
    '',
  ].join('\n')
}

/**
 * A Bun server that declares its sign-in route in `static`, the route table Bun also serves when `routes` is absent (Bun 1.4.5), where {@link bunServerSource} uses `routes`; `fetch` answers the declared request.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out.
 * @returns The server's TypeScript source.
 */
function bunStaticRouteSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'Bun.serve({',
    '  port,',
    "  hostname: '127.0.0.1',",
    '  static: {',
    "    '/sign-in': {",
    '      POST: async (request: Request) => {',
    '        await request.text()',
    "        if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "        return new Response('{}')",
    '      },',
    '    },',
    '  },',
    '  async fetch() {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '})',
    '',
  ].join('\n')
}

/**
 * A Bun server that starts with a placeholder `fetch`, then hands its sign-in route and the declared request's `fetch` to `server.reload`, in the route table it names; the reload keeps the port the start bound.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out.
 * @param table - The reload's route table for the sign-in route: `routes`, or `static`, which Bun's reload takes too (Bun 1.4.5).
 * @returns The server's TypeScript source.
 */
function bunReloadSource(mode: string, table: 'routes' | 'static'): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'const server = Bun.serve({',
    '  port,',
    "  hostname: '127.0.0.1',",
    "  fetch: () => new Response('placeholder'),",
    '})',
    'server.reload({',
    `  ${table}: {`,
    "    '/sign-in': {",
    '      POST: async (request: Request) => {',
    '        await request.text()',
    "        if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "        return new Response('{}')",
    '      },',
    '    },',
    '  },',
    '  async fetch() {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '})',
    '',
  ].join('\n')
}

/**
 * A Bun server shaped as {@link bunServerSource} whose options also carry a `static` getter that throws: Bun never reads `static` while `routes` is present (Bun 1.4.5), so without Codebook the server starts.
 * @param mode - `sign-in-timer`: a timer the sign-in handler starts reaches the line once the declared request is out.
 * @returns The server's TypeScript source.
 */
function bunThrowingStaticSource(mode: string): string {
  return [
    'const port: number = 0',
    `const mode: string = '${mode}'`,
    'let declaredArrived = false',
    'let otherWorkPassed: () => void = () => undefined',
    'const otherWorkFinished = new Promise<void>((resolve) => { otherWorkPassed = resolve })',
    'function explain(origin: string): string {',
    '  debugger',
    '  return `${origin} explained`',
    '}',
    'function onceDeclaredIsOut(work: () => void): void {',
    '  const poll = setInterval(() => {',
    '    if (!declaredArrived) return',
    '    clearInterval(poll)',
    '    work()',
    '    otherWorkPassed()',
    '  }, 5)',
    '}',
    'Bun.serve({',
    '  port,',
    "  hostname: '127.0.0.1',",
    '  routes: {',
    "    '/sign-in': {",
    '      POST: async (request: Request) => {',
    '        await request.text()',
    "        if (mode === 'sign-in-timer') onceDeclaredIsOut(() => explain('sign-in timer'))",
    "        return new Response('{}')",
    '      },',
    '    },',
    '  },',
    '  get static(): never {',
    "    throw new Error('static is not read beside routes')",
    '  },',
    '  async fetch() {',
    '    declaredArrived = true',
    '    await otherWorkFinished',
    "    return new Response(explain('declared request'))",
    '  },',
    '})',
    '',
  ].join('\n')
}

/** A Bun server these tests launched. */
type LaunchedBunServer = Awaited<ReturnType<typeof launchNodeServer>>

/**
 * Reads the port the launched Bun server listens on: the one port of the process's own listeners beside its inspector's.
 * Why: a port probed free and written into the source could be taken by another test's listener before Bun's bind; Bun then exited with EADDRINUSE while the other listener answered the test's requests (Cycle 0155 CI, an empty declared answer in 72 ms). A port read from the launched process is held by it, so no other process answers there. Called by {@link bunContextServer} until it answers.
 * @param server - The launched server, which binds port 0.
 * @param inspectorPort - The port of the server's inspector, which the process listens on too.
 * @returns
 * - the server's port once the process listens on one beside its inspector's
 * - `undefined` while it listens on its inspector's port only, or the listener tool gave no answer
 * @throws When the server ended before it listened (naming its output, e.g. Bun's "Failed to start server"), or the process listens on more than one port beside its inspector's.
 * @example await listeningServerPort(server, 49470) // => 49468
 */
async function listeningServerPort(
  server: LaunchedBunServer,
  inspectorPort: number,
): Promise<number | undefined> {
  const exit = server.exited()
  // A server that ended before it listened fails the wait at once with its own words, instead of at the wait's deadline.
  if (exit)
    throw new Error(
      `The Bun server ended (${exit.exitCode ?? exit.signal}) before it listened: ${server.output()}`,
    )
  if (server.pid === undefined)
    throw new Error('The Bun server started without a process id.')
  const ports = (await readListeningPortsOfProcess(server.pid)).filter(
    (port) => port !== inspectorPort,
  )
  // Bun.serve binds one port; a second one leaves no single server to send to.
  if (ports.length > 1)
    throw new Error(
      `The Bun server listens on ${ports.join(', ')} beside its inspector's port ${inspectorPort}, not on one port.`,
    )
  return ports[0]
}

/**
 * Starts the Bun server with Codebook's compiled bootstrap, attaches a raw inspector connection that reads, at every `debugger` stop, the product's request-context expression and the stop's `origin` on the paused top frame, then lets the stop run on, also when a read failed; the server ends after the test.
 * The server binds port 0 and every request goes to the port the launched process itself listens on ({@link listeningServerPort}), so no other process can answer one.
 * @param t - The test.
 * @param mode - The server's mode ({@link bunServerSource}).
 * @param serverSource - Writes the server's source for its mode; {@link bunServerSource} unless a test names another shape of Bun server.
 * @returns The stops read so far, what failed while a stop was read or resumed (each as `<step>: <message>`), and a sender of one request with its role.
 */
async function bunContextServer(
  t: TestContext,
  mode: string,
  serverSource: (mode: string) => string = bunServerSource,
) {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-bun-request-context-')),
  )
  let server: LaunchedBunServer | undefined
  let inspector: Cdp | undefined
  // A failed test still ends the server and its inspector connection, before its folder is removed.
  t.after(async () => {
    inspector?.close()
    await server?.close().catch(() => undefined)
    await removeTestFolder(workspace)
  })
  await writeFile(join(workspace, 'server.ts'), serverSource(mode))
  const launch = await resolveNodeServerLaunch(workspace, {
    packageRoot: '.',
    entry: 'server.ts',
    loader: 'bun',
  })
  const launched = await launchNodeServer(
    {
      ...launch,
      workspace,
      node: { executable: process.execPath, version: process.versions.node },
    },
    () => undefined,
  )
  server = launched
  const endpoint = await launched.inspectorEndpoint(AbortSignal.timeout(20_000))
  const connected = await Cdp.connect(endpoint, () => undefined)
  inspector = connected
  const stops: ObservedStop[] = []
  /** What failed while a stop was read or resumed, named in the assertions instead of rejecting unhandled. */
  const failures: string[] = []
  /** Records a failure of the stop's reads or of its resume. */
  const recordFailure = (step: string, error: unknown): void => {
    failures.push(
      `${step}: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  /** Reads one expression on the paused top frame as a raw value. */
  const read = (frame: Protocol.Debugger.CallFrame, expression: string) =>
    connected
      .request('Debugger.evaluateOnCallFrame', {
        callFrameId: frame.callFrameId,
        expression,
        returnByValue: true,
      })
      .then((evaluated): unknown => evaluated.result.value)
  connected.on('Debugger.paused', (event) => {
    const [frame] = event.callFrames
    if (!frame) return
    void (async () => {
      try {
        const answer = await read(frame, NODE_SERVER_REQUEST_CONTEXT_EXPRESSION)
        const origin = await read(frame, 'origin')
        stops.push({
          origin: String(origin),
          verdict: requestContextVerdict(
            requestContextAnswerOf(answer),
            RUN_ID,
          ),
        })
      } catch (error) {
        recordFailure('reading the stop', error)
      } finally {
        // The stop runs on whatever its reads gave, so a failed read never holds the server's answer until the request's own deadline.
        await connected
          .request('Debugger.resume', {})
          .catch((error: unknown) => recordFailure('resuming the stop', error))
      }
    })()
  })
  await connected.request('Debugger.enable', {})
  await connected.request('Runtime.runIfWaitingForDebugger', undefined)
  const inspectorPort = Number(new URL(endpoint).port)
  const port = await waitUntil(
    () => listeningServerPort(launched, inspectorPort),
    'the Bun server listening',
    20_000,
  )
  /** Sends one request of the run with its role and reads its answer. */
  const send = async (
    requestRole: CodebookRequestRole,
    request: Parameters<typeof sendDeclaredRequest>[0]['request'],
  ): Promise<string> => {
    const { response } = sendDeclaredRequest({
      host: '127.0.0.1',
      port,
      request,
      runId: RUN_ID,
      requestRole,
      verifyPeer: async () => undefined,
      signal: AbortSignal.timeout(20_000),
    })
    return (await response).body
  }
  return { stops, failures, send }
}

// Value: protects=on a real Bun 1.4.5, Codebook's bootstrap keeps each request's x-codebook-request in the async context of its Bun.serve handlers (a routes handler and fetch), so a timer the sign-in handler started reads as the sign-in's work and the declared request's own stop as the declared request's, also while the declared request is out (AC 2a and 2c on Bun); fails_when=the bootstrap does not wrap Bun.serve, its routes or its fetch, or loses the context across the timer or an await, so the run falls back to timing on Bun, or a read on a stop fails (its message is named, and the stop still runs on); why_new=Issue 388 task 1, the Bun check: Bun answers an evaluate on a paused frame; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, and a raw inspector connection in place of js-debug; no_claim=js-debug's DAP evaluate on Bun and the run's own classification of a Bun stop (the native check and the Node real-process tests cover them)
test(
  'on Bun a timer the sign-in started reads as the sign-in work and the declared request own stop as the declared request',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(t, 'sign-in-timer')
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, an interval the server started at boot reads as outside every request of the run while the declared request is out, and the declared request's own stop as the declared request's (AC 2b on Bun); fails_when=work started at boot carries a request's context, or the process records no value of the run, so the run cannot tell the background work apart and captures it by timing, or a read on a stop fails (its message is named, and the stop still runs on); why_new=Issue 388 task 1, the Bun check; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, and a raw inspector connection in place of js-debug; no_claim=js-debug's DAP evaluate on Bun and the run's own classification of a Bun stop
test(
  'on Bun an interval started at boot reads as outside the request while the declared request is out',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(t, 'boot-interval')
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'boot interval', verdict: 'outside' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a server that is the entry's default export with fetch (a Hono app on Bun), which Bun serves itself, keeps each request's context in fetch; fails_when=Bun serves the default export past the bootstrap's Bun.serve, so such a server falls back to timing while the help and README name the default export as covered; why_new=the help and README name a default export with fetch among the Bun.serve paths; the Bun tests above call Bun.serve themselves; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=js-debug's DAP evaluate on Bun and the run's own classification of a Bun stop
test(
  'on Bun a server that is the default export keeps each request context in its fetch',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      bunDefaultExportSource,
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a routes entry that is a plain function (the form Bun's documentation shows first) runs in the context of the Codebook request it serves; fails_when=the bootstrap wraps only per-method route objects and fetch, so a plain-function route runs without context and its sign-in timer falls back to timing; why_new=the Bun tests above declare their route as a per-method object, the other branch of the routes wrapper; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=js-debug's DAP evaluate on Bun and the run's own classification of a Bun stop
test(
  'on Bun a routes entry that is a plain function runs in the context of the request it serves',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      bunPlainFunctionRouteSource,
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a server whose options are a configuration class that reads its port from a private field (get port() { return this.#port }) starts under Codebook's bootstrap, and its routes and fetch keep each request's context; fails_when=the bootstrap hands Bun a copy of the options that becomes the receiver of their getters, so this.#port throws "Cannot access invalid private field" and the learner's server never starts; why_new=Cycle 0155 /gstack-ship pass 1 (Codex, both passes): the options copy stopped such a server; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=js-debug's DAP evaluate on Bun and the run's own classification of a Bun stop
test(
  'on Bun a server whose options class reads its port from a private field starts and keeps each request context',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      bunOptionsClassSource,
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a per-method route whose POST is defined with Object.defineProperty (not enumerable), which Bun serves, still starts under the bootstrap and runs in the context of the request it serves; fails_when=the bootstrap copies only a route's enumerable methods, so the route becomes {}, Bun.serve refuses its routes and the learner's server never starts; why_new=Cycle 0155 /gstack-ship pass 1 (Codex structured); seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=js-debug's DAP evaluate on Bun and the run's own classification of a Bun stop
test(
  'on Bun a route method that is not enumerable is served in the context of the request it serves',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      bunHiddenMethodRouteSource,
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a handler of the static route table, which Bun serves when routes is absent, runs in the context of the Codebook request it serves, so a timer the sign-in started there reads as the sign-in's work; fails_when=the bootstrap wraps routes and fetch only, so the static handler runs outside the wrapper and its timer's stop reads as outside the request while seen holds the run's value, and is held instead of resumed; why_new=Cycle 0155 /gstack-ship pass 1 (Codex structured): Bun takes a route table under static too; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=which table answers when routes and static both name a path (Bun 1.4.5 serves routes and ignores static then, with or without Codebook)
test(
  'on Bun a static route handler runs in the context of the request it serves',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      bunStaticRouteSource,
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a server that swaps its handlers with server.reload (a placeholder fetch first, then its sign-in route and the declared fetch) keeps each request's context in the reloaded handlers; fails_when=the bootstrap replaces Bun.serve but not the started server's reload, so the reloaded handlers run without context and the run judges their stops by the request window; why_new=Cycle 0155 /gstack-ship pass 1 review: no test ran the reload wrapper; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=a reload Bun's --hot mode performs itself, and js-debug's DAP evaluate on Bun
test(
  'on Bun a server that reloads its routes and fetch keeps each request context in them',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      (mode) => bunReloadSource(mode, 'routes'),
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, a server that reloads with its sign-in route in a static table keeps each request's context in that handler and in the reloaded fetch; fails_when=the reload's options wrap routes but not static, or the started server's reload is not replaced, so the reloaded sign-in's timer reads as outside the request or the request window decides; why_new=the static route table (Cycle 0155 /gstack-ship pass 1) reaches Bun through reload too; seam=a real Bun with the compiled bootstrap, the product's sender, expression, answer reader and verdict, a raw inspector connection; no_claim=a reload Bun's --hot mode performs itself, and js-debug's DAP evaluate on Bun
test(
  'on Bun a server that reloads with a static route table keeps each request context in its handlers',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      (mode) => bunReloadSource(mode, 'static'),
    )
    await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    // Act
    const answer = await send('declared', { method: 'GET', path: '/profile' })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.equal(answer, 'declared request explained')
    assert.deepEqual(
      { stops, failures },
      {
        stops: [
          { origin: 'sign-in timer', verdict: 'sign-in' },
          { origin: 'declared request', verdict: 'declared' },
        ],
        failures: [],
      },
    )
  },
)

// Value: protects=on a real Bun 1.4.5, Codebook's own reads of the server options never stop a server Bun alone would start: a static getter that throws, which Bun never reads while routes is present, leaves the server starting and answering under the bootstrap; fails_when=a throw from the bootstrap's own read or copy of the options escapes Bun.serve, so the learner's server never starts; why_new=Cycle 0155 /gstack-ship pass 1: the bootstrap now reads static and every own property of a route, more than Bun reads; seam=a real Bun with the compiled bootstrap, the product's sender, a raw inspector connection; no_claim=the stops' verdicts (the bootstrap then hands Bun the server's own options, so the request window decides)
test(
  'on Bun a server whose static getter throws beside its routes still starts and answers under the bootstrap',
  { timeout: BUN_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const { stops, failures, send } = await bunContextServer(
      t,
      'sign-in-timer',
      bunThrowingStaticSource,
    )
    // Act
    const signInAnswer = await send('sign-in', {
      method: 'POST',
      path: '/sign-in',
      contentType: 'application/json',
      body: '{}',
    })
    const declaredAnswer = await send('declared', {
      method: 'GET',
      path: '/profile',
    })
    // Assert: a failed read shows its message beside the stops it left unread.
    assert.deepEqual(
      {
        signInAnswer,
        declaredAnswer,
        origins: stops.map((stop) => stop.origin),
        failures,
      },
      {
        signInAnswer: '{}',
        declaredAnswer: 'declared request explained',
        origins: ['sign-in timer', 'declared request'],
        failures: [],
      },
    )
  },
)
