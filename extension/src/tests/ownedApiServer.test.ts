import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { get } from 'node:http'
import { createServer, type Server } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  OwnedApiServer,
  type OwnedApiServerExit,
  type OwnedApiServerInput,
} from '../ownedApiServer'
import { Cdp } from '../runtimeSupport/cdp'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'

import { freeLoopbackPort } from './utils/freeLoopbackPort'
import { removeTestFolder } from './utils/removeTestFolder'

/** The test-only HTTP server and the tsx-shaped stand-in loader as compiled beside this test; neither ships. */
const FIXTURE_SERVER = join(__dirname, 'fixtures/node-server/server.js')
const FIXTURE_LOADER = join(__dirname, 'fixtures/node-server/loader.js')

/** A repository folder with an API in `api/`, a stand-in tsx in `node_modules/tsx`, and the API's own settings file. */
type ApiRepository = {
  workspace: string
  packageRoot: string
  port: number
}

/**
 * Builds a repository whose API reads its settings from its own `fixture-server.json`, as a repository's server reads its `.env`; Codebook sets nothing.
 * @param context - The test, which removes the folder.
 * @param settings - The fixture's settings (mode, secrets to echo, files to write).
 * @returns The repository folders and the port the API will listen on.
 * @example const repository = await apiRepository(t, { mode: 'api' })
 */
async function apiRepository(
  context: TestContext,
  settings: Record<string, unknown>,
): Promise<ApiRepository> {
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-api-')),
  )
  context.after(() => removeTestFolder(workspace))
  const packageRoot = join(workspace, 'api')
  const loaderFolder = join(workspace, 'node_modules', 'tsx', 'dist')
  await mkdir(packageRoot, { recursive: true })
  await mkdir(loaderFolder, { recursive: true })
  await copyFile(FIXTURE_SERVER, join(packageRoot, 'server.cjs'))
  await copyFile(FIXTURE_LOADER, join(loaderFolder, 'loader.js'))
  await writeFile(
    join(workspace, 'node_modules', 'tsx', 'package.json'),
    JSON.stringify({
      name: 'tsx',
      exports: { '.': { import: './dist/loader.js' } },
    }),
  )
  const port = await freeLoopbackPort()
  await writeFile(
    join(packageRoot, 'fixture-server.json'),
    JSON.stringify({ mode: 'api', host: '127.0.0.1', port, ...settings }),
  )
  return { workspace, packageRoot: await realpath(packageRoot), port }
}

/**
 * Builds the input of {@link OwnedApiServer.check} for a test repository.
 * @param repository - The repository.
 * @param extra - Further input members.
 * @returns The input, with the journal in `journal`.
 * @example const { input, journal } = apiInput(repository, { readyTimeoutMs: 300 })
 */
function apiInput(
  repository: ApiRepository,
  extra: Partial<OwnedApiServerInput> = {},
) {
  const journal: { type: string; detail: unknown }[] = []
  const input: OwnedApiServerInput = {
    workspace: repository.workspace,
    declaration: {
      packageRoot: 'api',
      entry: 'server.cjs',
      loader: 'tsx',
      port: repository.port,
    },
    node: { executable: process.execPath, version: process.versions.node },
    record: (type, detail) => journal.push({ type, detail }),
    ...extra,
  }
  return { input, journal }
}

/**
 * Checks and launches an owned API; the test ends its group (and any CDP connection) however the test ends.
 * @param context - The test.
 * @param repository - The repository.
 * @param extra - Further input members.
 * @returns The owned API and its journal.
 * @example const { api } = await launchApi(t, repository)
 */
async function launchApi(
  context: TestContext,
  repository: ApiRepository,
  extra: Partial<OwnedApiServerInput> = {},
) {
  const { input, journal } = apiInput(repository, extra)
  const api = await (await OwnedApiServer.check(input)).launch()
  context.after(async () => {
    // Whatever the test left running ends here, so no process outlives it.
    await api.killIfPaused().catch(() => undefined)
    if (!isProcessGroupGone(api.processGroup))
      process.kill(-api.processGroup, 'SIGKILL')
  })
  return { api, journal }
}

/**
 * Connects an inspector to the API, as the browser run's debugger does, closed when the test ends.
 * @param context - The test.
 * @param api - The launched API.
 * @returns The connected inspector, still paused before the entry.
 * @example const cdp = await connectInspector(t, api)
 */
async function connectInspector(
  context: TestContext,
  api: OwnedApiServer,
): Promise<Cdp> {
  const cdp = await Cdp.connect(
    await api.inspectorEndpoint(AbortSignal.timeout(10_000)),
    () => undefined,
  )
  context.after(() => cdp.close())
  return cdp
}

/**
 * Releases the API from its start pause the way a debugger does and waits for its entry pause, where the identity checks run.
 * @param cdp - The connected inspector.
 * @returns The reasons of every pause seen so far; the list keeps growing.
 * @example const pauses = await reachEntry(cdp)
 */
async function reachEntry(cdp: Cdp): Promise<string[]> {
  const pauses: string[] = []
  cdp.on('Debugger.paused', (event) => pauses.push(event.reason))
  await cdp.request('Debugger.enable', undefined)
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  await waitUntil(
    () => (pauses.length > 0 ? true : undefined),
    'the entry pause',
    10_000,
  )
  return pauses
}

/**
 * Sends one GET on loopback and reads its status.
 * @param port - The API's port.
 * @param path - The request path.
 * @returns The status code.
 * @example await getStatus(4100, '/health') // => 200
 */
function getStatus(port: number, path: string): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    get({ host: '127.0.0.1', port, path, agent: false }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode))
    }).once('error', reject)
  })
}

/**
 * Opens a listener on a loopback port that is not the API's, closed when the test ends.
 * @param context - The test.
 * @param port - The port to take.
 * @returns The listening server.
 * @example await foreignListener(t, 4100)
 */
async function foreignListener(
  context: TestContext,
  port: number,
): Promise<Server> {
  const server = createServer((socket) => socket.destroy())
  context.after(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  )
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return server
}

test('an owned API launches with the inspector, the stand-in loader and the entry, and adds no variable', async (t) => {
  // protects: the launch command and environment stay the node-server launcher's (D18/D22: no variable added; the Node that runs the API first on its PATH); fails_when: an argument, the loader import or an added variable differs; no_claim: real tsx and js-debug attach are covered only by the native check.
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const { api, journal } = await launchApi(t, repository)
  const cdp = await connectInspector(t, api)
  await reachEntry(cdp)

  // Act
  const loaderRan = await cdp.request('Runtime.evaluate', {
    expression: 'globalThis.standInLoaderRan === true',
    returnByValue: true,
  })

  // Assert
  const started = journal.find((entry) => entry.type === 'node-server.started')
  assert.deepEqual((started?.detail as { args: string[] }).args, [
    '--inspect-brk=127.0.0.1:0',
    '--require',
    '<baseline-tier-off>',
    '--import',
    '<workspace>/node_modules/tsx/dist/loader.js',
    '<workspace>/api/server.cjs',
  ])
  // The child's real environment, read from the child itself.
  const childEnvironment: Record<string, string> = JSON.parse(
    (
      await cdp.request('Runtime.evaluate', {
        expression: 'JSON.stringify(process.env)',
        returnByValue: true,
      })
    ).result.value as string,
  )
  const { PATH, ...others } = childEnvironment
  for (const [name, value] of Object.entries(others))
    assert.equal(process.env[name], value, `${name} differs from the parent`)
  // The folder of the Node that runs the API may stand in front ({@link withNodeFirst}).
  assert.ok(PATH?.endsWith(process.env.PATH!), PATH)
  for (const name of ['NODE_OPTIONS', 'PORT', 'NODE_ENV', 'CI', 'HTTP_PROXY'])
    assert.equal(name in childEnvironment, false, `${name} was added`)
  assert.equal(loaderRan.result.value, true)
})

test('an owned API proves its inspector is the launched main thread in its package root and group', async (t) => {
  // protects: ownership verification (cwd, process group, main thread) that the browser run selects the server by; fails_when: a field is missing or a foreign inspector would pass; no_claim: js-debug's proxy sessions.
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const { api } = await launchApi(t, repository)
  const cdp = await connectInspector(t, api)
  await reachEntry(cdp)

  // Act
  const identity = await api.verifyInspector(cdp, AbortSignal.timeout(10_000))

  // Assert
  assert.deepEqual(identity, {
    pid: api.pid,
    processGroup: api.pid,
    workspace: repository.packageRoot,
    isMainThread: true,
    threadId: 0,
  })
  assert.equal(api.packageRoot, repository.packageRoot)
})

test('an owned API reports its own listener once the entry is released', async (t) => {
  // protects: the listener wait after release (declared port, owned listener); fails_when: it returns before the API answers or refuses its own listener; no_claim: the browser run's DAP release.
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const { api } = await launchApi(t, repository)
  const cdp = await connectInspector(t, api)

  // Act
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  const listener = await api.waitForListener(AbortSignal.timeout(10_000))

  // Assert
  assert.deepEqual(listener, { host: '127.0.0.1', port: repository.port })
  assert.equal(await getStatus(repository.port, '/health'), 200)
})

test('an owned API that exits early gives its exit and a tail with a later-typed secret masked', async (t) => {
  // protects: the exit fact with a masked tail (E-6, E-8); fails_when: the code is lost, SERVER_EXITED is not raised, or the secret typed after launch reaches the tail; no_claim: the failure arbiter of the browser run.
  // Arrange
  const secrets = new Set<string>()
  const repository = await apiRepository(t, {
    mode: 'exit-after-echo',
    echo: 'hunter2-password',
  })
  const output: string[] = []
  const { api } = await launchApi(t, repository, {
    secrets: () => secrets,
    onOutput: (event) => void output.push(event.text),
  })
  const cdp = await connectInspector(t, api)
  // The learner types the password only after the API started.
  secrets.add('hunter2-password')

  // Act
  // The API exits right after the release, so the reply to the release may never come.
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  const waiting = api.waitForListener(AbortSignal.timeout(10_000))
  waiting.catch(() => undefined)
  // Node keeps an exiting program alive until its debugger lets go and says so on stderr; the run's debugger detaches then.
  await waitUntil(
    () =>
      output.join('').includes('Waiting for the debugger to disconnect')
        ? true
        : undefined,
    'the debugger-disconnect notice',
    10_000,
  )
  cdp.close()
  const exit: OwnedApiServerExit = await api.whenExited()

  // Assert
  assert.equal(exit.exitCode, 5)
  assert.equal(exit.outputTail.includes('hunter2-password'), false)
  assert.match(exit.outputTail, /login failed for \[masked\]/)
  await assert.rejects(waiting, { code: 'SERVER_EXITED' })
})

test('an owned API that never listens fails as SERVER_NOT_LISTENING within the ready bound', async (t) => {
  // protects: the ready bound of the listener wait; fails_when: the wait hangs, or names another code; no_claim: the 30 s product bound (a short one is injected).
  // Arrange
  const repository = await apiRepository(t, { mode: 'never-listen' })
  const { api } = await launchApi(t, repository, { readyTimeoutMs: 300 })
  const cdp = await connectInspector(t, api)

  // Act
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  const waiting = api.waitForListener(AbortSignal.timeout(10_000))

  // Assert
  await assert.rejects(waiting, { code: 'SERVER_NOT_LISTENING' })
})

test('an owned API refuses a listener that is not its own process group', async (t) => {
  // protects: listener ownership (a foreign process on the declared port is never trusted); fails_when: the foreign listener is accepted; no_claim: lsof/ss differences between hosts beyond this one.
  // Arrange
  const repository = await apiRepository(t, { mode: 'never-listen' })
  const { api } = await launchApi(t, repository, { readyTimeoutMs: 5_000 })
  const cdp = await connectInspector(t, api)
  // Something else takes the declared port after the check passed.
  await foreignListener(t, repository.port)

  // Act
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  const waiting = api.waitForListener(AbortSignal.timeout(10_000))

  // Assert
  await assert.rejects(waiting, { code: 'LISTENER_NOT_OWNED' })
})

test('an owned API check refuses a declared port that is already taken and launches nothing', async (t) => {
  // protects: the side-effect-free check (D29: PORT_UNAVAILABLE for a port a node-server run or another process holds); fails_when: the check passes or spawns; no_claim: a Codebook node-server run holding the port (same claim path).
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  await foreignListener(t, repository.port)
  const { input, journal } = apiInput(repository)

  // Act
  const checking = OwnedApiServer.check(input)

  // Assert
  await assert.rejects(checking, { code: 'PORT_UNAVAILABLE' })
  assert.deepEqual(journal, [])
})

test('closing an owned API ends its whole group, including a grandchild, and frees the port', async (t) => {
  // protects: the stop observes the group gone (leader and descendant) and the port free; fails_when: the grandchild or the listener outlives close(); no_claim: the graceful detach of a real js-debug session.
  // Arrange
  const repository = await apiRepository(t, {
    mode: 'api',
    grandchildPidFile: 'grandchild.pid',
  })
  const { api } = await launchApi(t, repository)
  const cdp = await connectInspector(t, api)
  await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
  await api.waitForListener(AbortSignal.timeout(10_000))
  const grandchildPid = Number(
    await readFile(join(repository.packageRoot, 'grandchild.pid'), 'utf8'),
  )
  assert.equal(isProcessGroupGone(api.processGroup), false)

  // Act
  const exit = await api.close(async () => cdp.close())

  // Assert
  assert.equal(isProcessGroupGone(api.processGroup), true)
  assert.throws(() => process.kill(grandchildPid, 0), { code: 'ESRCH' })
  assert.equal(exit.exitCode === 0 || exit.signal !== null, true)
  await assert.rejects(getStatus(repository.port, '/health'), {
    code: 'ECONNREFUSED',
  })
})

test('killing a paused owned API first never lets the held handler write its marker', async (t) => {
  // protects: kill-first (E-4): a handler paused at a breakable line is SIGKILLed with its group and never resumes; fails_when: the group survives killIfPaused() or the marker file appears; no_claim: the browser run's seal-failure path and real js-debug pauses.
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const markerFile = join(repository.packageRoot, 'marker.txt')
  await writeFile(
    join(repository.packageRoot, 'fixture-server.json'),
    JSON.stringify({
      mode: 'api',
      host: '127.0.0.1',
      port: repository.port,
      markerFile,
    }),
  )
  const { api } = await launchApi(t, repository)
  const cdp = await connectInspector(t, api)
  const pauses = await reachEntry(cdp)
  // The entry pause is released, as the browser run's DAP continue does.
  await cdp.request('Debugger.resume', {})
  await api.waitForListener(AbortSignal.timeout(10_000))
  // A request is in flight to a handler that reaches `debugger` before it writes its marker.
  const inFlight = getStatus(repository.port, '/marker').catch(() => undefined)
  await waitUntil(
    () => (pauses.length > 1 ? true : undefined),
    'handler pause',
    10_000,
  )
  assert.equal(existsSync(markerFile), false)

  // Act
  await api.killIfPaused()
  // gstack-timing-ok: a negative check; killIfPaused already awaited the group's end, the bound only gives a resumed handler time to write the marker it must never write.
  await delay(300)

  // Assert
  assert.equal(isProcessGroupGone(api.processGroup), true)
  assert.equal(existsSync(markerFile), false)
  assert.equal(await inFlight, undefined)
})

test('killing a live paused owned API signals its group once with SIGKILL and never ends it with a later SIGTERM', async (t) => {
  // protects: no signal follows the group's observed end (R3: the id may belong to another group by then); fails_when: close() sends SIGTERM to the group killIfPaused() already ended; no_claim: real id reuse by the operating system.
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const signals: string[] = []
  const { api } = await launchApi(t, repository, {
    signalGroup: (group, signal) => {
      signals.push(signal)
      process.kill(-group, signal)
    },
  })

  // Act
  await api.killIfPaused()

  // Assert
  assert.deepEqual(signals, ['SIGKILL'])
  assert.equal(isProcessGroupGone(api.processGroup), true)
})

test('closing an owned API whose group already ended sends no signal', async (t) => {
  // protects: close() leaves a gone group alone (R3); fails_when: SIGTERM or SIGKILL is delivered to the id of a group that no longer exists; no_claim: real id reuse by the operating system.
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const signals: string[] = []
  const { api } = await launchApi(t, repository, {
    signalGroup: (_group, signal) => void signals.push(signal),
  })
  process.kill(-api.processGroup, 'SIGKILL')
  await waitUntil(
    () => (isProcessGroupGone(api.processGroup) ? true : undefined),
    'the group exit',
    10_000,
  )

  // Act
  await api.close()
  await api.killIfPaused()

  // Assert
  assert.deepEqual(signals, [])
})

test('an owned API exit tail hides the repository and home paths its output names', async (t) => {
  // protects: whenExited() hands every consumer a tail without private paths (F1); fails_when: an absolute path inside the workspace or the home folder reaches outputTail; no_claim: paths outside both, which the failure words hide.
  // Arrange
  const repository = await apiRepository(t, { mode: 'exit-after-echo' })
  // The echoed line names a path inside the repository and one inside the home folder.
  await writeFile(
    join(repository.packageRoot, 'fixture-server.json'),
    JSON.stringify({
      mode: 'exit-after-echo',
      host: '127.0.0.1',
      port: repository.port,
      echo: `at ${join(repository.packageRoot, 'server.cjs')} and ${homedir()}/notes/private.txt`,
    }),
  )
  const output: string[] = []
  const { api } = await launchApi(t, repository, {
    onOutput: (event) => void output.push(event.text),
  })
  const cdp = await connectInspector(t, api)

  // Act
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  await waitUntil(
    () =>
      output.join('').includes('Waiting for the debugger to disconnect')
        ? true
        : undefined,
    'the debugger-disconnect notice',
    10_000,
  )
  cdp.close()
  const exit = await api.whenExited()

  // Assert
  assert.equal(exit.outputTail.includes(repository.workspace), false)
  assert.equal(exit.outputTail.includes(homedir()), false)
  assert.match(
    exit.outputTail,
    /at <workspace>\/api\/server\.cjs and ~\/notes\/private\.txt/,
  )
})

test('an owned API that has exited when the ready bound passes fails as SERVER_EXITED, not SERVER_NOT_LISTENING', async (t) => {
  // protects: exit and ready bound coinciding report the exit (F2); fails_when: the wait throws SERVER_NOT_LISTENING for a process that already ended; no_claim: the 30 s product bound (a zero bound is injected).
  // Arrange
  const repository = await apiRepository(t, { mode: 'exit-before-listen' })
  const output: string[] = []
  const { api } = await launchApi(t, repository, {
    readyTimeoutMs: 0,
    onOutput: (event) => void output.push(event.text),
  })
  const cdp = await connectInspector(t, api)
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  // Node keeps an exiting program alive until its debugger lets go.
  await waitUntil(
    () =>
      output.join('').includes('Waiting for the debugger to disconnect')
        ? true
        : undefined,
    'the debugger-disconnect notice',
    10_000,
  )
  cdp.close()
  await api.whenExited()

  // Act
  const waiting = api.waitForListener(AbortSignal.timeout(10_000))

  // Assert
  await assert.rejects(waiting, { code: 'SERVER_EXITED' })
})

// ---------------------------------------------------------------------------
// The debugger-disconnect notice, read on the raw stderr lines (Cycle 0099, review round 1)
// ---------------------------------------------------------------------------

// Value: protects=E-6 with a typed password: the notice is found as a complete raw stderr line although the live secret mask holds published text back, so the debugger is let go and SERVER_EXITED wins; fails_when=detection depends on one published chunk holding the whole notice (the run waits for the debugger forever after a password was typed); no_claim=how the published output is cut
test('the debugger-disconnect notice is found on raw stderr lines after a password was typed and the run ends SERVER_EXITED', async (t) => {
  // Arrange
  const secrets = new Set<string>()
  const repository = await apiRepository(t, {
    mode: 'exit-after-echo',
    echo: 'hunter2-password',
  })
  let notices = 0
  let cdp: Cdp | undefined
  const { api } = await launchApi(t, repository, {
    secrets: () => secrets,
    // The run lets go of its debugger on the notice, as the browser run does.
    onDebuggerDisconnectNotice: () => {
      notices += 1
      cdp?.close()
    },
  })
  cdp = await connectInspector(t, api)
  secrets.add('hunter2-password-of-a-longer-form')
  // Act
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  const waiting = api.waitForListener(AbortSignal.timeout(10_000))
  waiting.catch(() => undefined)
  const exit = await api.whenExited()
  // Assert
  assert.equal(notices, 1)
  assert.equal(exit.exitCode, 5)
  await assert.rejects(waiting, { code: 'SERVER_EXITED' })
})

// Value: protects=a server that forks a child answers under Codebook as it does without it; fails_when=the child takes the inspector's option over from process.execArgv, waits for a debugger that nobody starts, and its parent waits for it; seam=a real Node with the whole launch; no_claim=worker threads, which take the option from Node itself
test('a child that the server forks runs its own code', async (t) => {
  // Arrange
  const repository = await apiRepository(t, {})
  await writeFile(
    join(repository.packageRoot, 'server.cjs'),
    [
      "if (process.argv[2] === 'child') process.send('CHILD RAN')",
      "else require('node:child_process').fork(__filename, ['child']).on('message', (said) => console.log(said))",
    ].join('\n'),
  )
  let printed = ''
  const { api } = await launchApi(t, repository, {
    onOutput: ({ text }) => {
      printed += text
    },
  })
  const cdp = await connectInspector(t, api)
  // Act
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  // Assert
  await waitUntil(() => printed.includes('CHILD RAN'), 'the child’s message')
})

for (const { does, attachesToThreads } of [
  { does: 'attaches to the main thread alone', attachesToThreads: false },
  { does: 'attached to every thread before', attachesToThreads: true },
])
  // Value: protects=a server whose logger, image or other work runs in a worker thread answers under Codebook as it does without it; fails_when=the thread waits before its first line for a debugger that attaches to the main thread alone, and the server never answers; seam=a real Node with the whole launch, a debugger that is there, threads of a file, of a text and of another thread, a main thread that waits for one without letting go, and a debugger as js-debug 1.151 and as 1.140 is, which attaches to each thread until it is told to leave them; no_claim=a stop in a worker thread, which does not pause
  test(`the worker threads that the server starts run their own code under a debugger that ${does}`, async (t) => {
    // Arrange
    const repository = await apiRepository(t, {})
    await writeFile(
      join(repository.packageRoot, 'thread.cjs'),
      [
        "const { Worker, parentPort, workerData } = require('node:worker_threads')",
        "if (workerData === 'outer')",
        "  new Worker(__filename).on('message', (said) => parentPort.postMessage('INNER ' + said))",
        "else parentPort.postMessage('RAN')",
      ].join('\n'),
    )
    await writeFile(
      join(repository.packageRoot, 'server.cjs'),
      [
        "const { Worker } = require('node:worker_threads')",
        "const { join } = require('node:path')",
        "const file = join(__dirname, 'thread.cjs')",
        "new Worker(file).on('message', (said) => console.log('FILE ' + said))",
        "new Worker(file, { workerData: 'outer' }).on('message', (said) => console.log(said))",
        'const flag = new Int32Array(new SharedArrayBuffer(4))',
        'const text = "const { workerData } = require(\'node:worker_threads\'); Atomics.store(workerData, 0, 1); Atomics.notify(workerData, 0)"',
        'new Worker(text, { eval: true, workerData: flag })',
        // The thread may have set the flag before the server looks at it.
        "console.log(Atomics.wait(flag, 0, 0, 5000) === 'timed-out' ? 'WAITED in vain' : 'WAITED for ' + Atomics.load(flag, 0))",
      ].join('\n'),
    )
    let printed = ''
    const { api } = await launchApi(t, repository, {
      onOutput: ({ channel, text }) => {
        if (channel === 'stdout') printed += text
      },
    })
    const cdp = await connectInspector(t, api)
    if (attachesToThreads)
      await Reflect.apply(cdp.request, cdp, [
        'NodeWorker.enable',
        { waitForDebuggerOnStart: true },
      ])
    // Act
    await cdp.leaveWorkerThreads(5_000)
    void cdp
      .request('Runtime.runIfWaitingForDebugger', undefined)
      .catch(() => undefined)
    // Assert
    await waitUntil(
      () => printed.trim().split('\n').length === 3,
      'a line of each worker thread',
    )
    assert.deepEqual(printed.trim().split('\n').toSorted(), [
      'FILE RAN',
      'INNER RAN',
      'WAITED for 1',
    ])
  })

// Value: protects=the notice is application-controlled text: a line that repeats it while the API still listens on its declared port does not detach the debugger; fails_when=any stderr line equal to the notice detaches a healthy API; no_claim=a real process.exit under the debugger (the native check)
test('an application line that repeats the debugger-disconnect notice while the API still listens does not detach', async (t) => {
  // Arrange
  const repository = await apiRepository(t, {})
  await writeFile(
    join(repository.packageRoot, 'server.cjs'),
    [
      "const { createServer } = require('node:net')",
      "const settings = JSON.parse(require('node:fs').readFileSync('fixture-server.json', 'utf8'))",
      "createServer().listen(settings.port, '127.0.0.1', () => {",
      "  console.error('Waiting for the debugger to disconnect...')",
      '})',
    ].join('\n'),
  )
  let notices = 0
  const { api, journal } = await launchApi(t, repository, {
    onDebuggerDisconnectNotice: () => void (notices += 1),
  })
  const cdp = await connectInspector(t, api)
  // Act
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  await api.waitForListener(AbortSignal.timeout(10_000))
  await waitUntil(
    () =>
      journal.some((entry) => entry.type === 'api-server.notice-ignored')
        ? true
        : undefined,
    'the ignored notice',
    10_000,
  )
  // Assert
  assert.equal(notices, 0)
})

// Value: protects=kill-first never signals a group id that is not confirmed as the launched one; fails_when=SIGKILL is delivered after the identity check answered replaced; no_claim=real id reuse by the operating system (the confirmGroup seam answers replaced)
test('killing an owned API whose group id was replaced sends no signal', async (t) => {
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const signals: string[] = []
  let processGroup = 0
  let isOriginalGroupEnded = false
  const { api } = await launchApi(t, repository, {
    signalGroup: (_group, signal) => void signals.push(signal),
    // The original group ends on its own while the id is checked, as a leader that exited before the probe does; the id then reads as another group's. It ends once: a later check (the teardown's close) finds it gone.
    confirmGroup: async () => {
      if (!isOriginalGroupEnded) {
        isOriginalGroupEnded = true
        process.kill(-processGroup, 'SIGKILL')
      }
      return 'replaced'
    },
  })
  processGroup = api.processGroup

  // Act
  await api.killIfPaused()

  // Assert
  assert.deepEqual(signals, [])
})

// Value: protects=an unverifiable group is never signalled and the kill fails so the run records the cleanup failure; fails_when=SIGKILL is sent or the kill resolves; no_claim=real id reuse by the operating system (the confirmGroup seam answers unverifiable)
test('killing an owned API whose group identity cannot be confirmed fails and sends no signal', async (t) => {
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  const signals: string[] = []
  const { api } = await launchApi(t, repository, {
    signalGroup: (_group, signal) => void signals.push(signal),
    confirmGroup: async () => 'unverifiable',
  })

  // Act
  const outcome = await api.killIfPaused().then(
    () => 'killed',
    (error: Error) => error.message,
  )

  // Assert
  assert.deepEqual(
    { outcome, signals },
    {
      outcome:
        'Owned API server process group could not be confirmed as the launched one, so it was not signalled.',
      signals: [],
    },
  )
})

/**
 * Replaces the repository's API entry with a script that prints each given chunk 300 ms apart, then stays alive.
 * @param repository - The repository whose `api/server.cjs` is replaced.
 * @param chunks - The text of each stdout write, in order.
 * @example await chunkedEntry(repository, ['one ', 'two\n'])
 */
async function chunkedEntry(
  repository: ApiRepository,
  chunks: string[],
): Promise<void> {
  await writeFile(
    join(repository.packageRoot, 'server.cjs'),
    `const chunks = ${JSON.stringify(chunks)}
let index = 0
setInterval(() => {
  if (index < chunks.length) process.stdout.write(chunks[index++])
}, 300)
`,
  )
}

// Value: protects=a failed operation can show the API's output while the API still runs; fails_when=outputTailNow is empty or throws before the exit; no_claim=the view or error wiring
test('an owned API shows its output tail while it is still running', async (t) => {
  // Arrange
  const repository = await apiRepository(t, { mode: 'api' })
  await chunkedEntry(repository, ['first line\n'])
  const { api } = await launchApi(t, repository)
  const cdp = await connectInspector(t, api)

  // Act
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  const tail = await waitUntil(
    () =>
      api.outputTailNow().includes('first line')
        ? api.outputTailNow()
        : undefined,
    'the live tail',
    10_000,
  )

  // Assert
  // Node's inspector banner never reaches the tail, and the tail ends at the last line.
  assert.equal(tail, 'first line')
})

// Value: protects=one redaction path for the live and the exit tail; fails_when=whenExited().outputTail differs from outputTailNow() after exit; no_claim=masking itself
test('an owned API exit tail equals its output tail read after the exit', async (t) => {
  // Arrange
  const repository = await apiRepository(t, {
    mode: 'exit-after-echo',
    echo: 'plain',
  })
  const output: string[] = []
  const { api } = await launchApi(t, repository, {
    onOutput: (event) => void output.push(event.text),
  })
  const cdp = await connectInspector(t, api)
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  await waitUntil(
    () =>
      output.join('').includes('Waiting for the debugger to disconnect')
        ? true
        : undefined,
    'the debugger-disconnect notice',
    10_000,
  )
  cdp.close()

  // Act
  const exit = await api.whenExited()

  // Assert
  assert.equal(exit.outputTail, api.outputTailNow())
  assert.match(exit.outputTail, /login failed for plain/)
})

// Value: protects=a learner secret typed after launch and split across two output chunks never reaches the tail; fails_when=either half of the secret, or the whole, appears in outputTailNow; no_claim=the view and details wiring
test('a learner secret typed after launch and split across two output chunks never appears in the live tail', async (t) => {
  // Arrange
  const secrets = new Set<string>()
  const repository = await apiRepository(t, { mode: 'api' })
  await chunkedEntry(repository, [
    'login failed for hunter2-pa',
    'ssword done\n',
  ])
  const published: string[] = []
  const { api } = await launchApi(t, repository, {
    secrets: () => secrets,
    onOutput: (event) => void published.push(event.text),
  })
  const cdp = await connectInspector(t, api)
  // Node prints "Debugger attached." once the inspector connects, sometimes after connectInspector returned (Linux CI); the secret is added only after that line was published whole, so the live holdback never splits Node's banner around the app's line.
  await waitUntil(
    () =>
      published.join('').includes('Debugger attached.') ? true : undefined,
    'the inspector banner',
    10_000,
  )
  secrets.add('hunter2-password')

  // Act
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  const tails: string[] = []
  await waitUntil(
    () => {
      tails.push(api.outputTailNow())
      return api.outputTailNow().includes('done') ? true : undefined
    },
    'the second chunk',
    10_000,
  )

  // Assert
  assert.deepEqual(
    {
      leaked: tails.some(
        (tail) => tail.includes('hunter2') || tail.includes('ssword'),
      ),
      final: api.outputTailNow(),
    },
    { leaked: false, final: 'login failed for [masked] done' },
  )
})

/**
 * Launches an API whose entry prints the given chunks and returns its tail once the last chunk arrived.
 * Called by the tail-boundary tests.
 * @param context - The test.
 * @param chunks - What the entry prints, one chunk every 300 ms.
 * @param extra - Further input members.
 * @param lastMarker - A text of the last chunk that tells it was printed.
 * @returns The tail after the last chunk.
 * @example const { tail } = await tailAfter(t, ['a\n'], {}, 'a')
 */
async function tailAfter(
  context: TestContext,
  chunks: string[],
  extra: Partial<OwnedApiServerInput>,
  lastMarker: string,
) {
  const repository = await apiRepository(context, { mode: 'api' })
  await chunkedEntry(repository, chunks)
  const { api } = await launchApi(context, repository, extra)
  const cdp = await connectInspector(context, api)
  void cdp
    .request('Runtime.runIfWaitingForDebugger', undefined)
    .catch(() => undefined)
  const tail = await waitUntil(
    () =>
      api.outputTailNow().includes(lastMarker)
        ? api.outputTailNow()
        : undefined,
    'the last chunk',
    10_000,
  )
  return { tail }
}

// Value: protects=B1 a known value that the old 4096-character cut would have started inside never leaves a suffix in the tail, because the run's mask is applied to the whole output before the cut; fails_when=the tail is cut before maskText runs, so the end of the value stays; no_claim=which values the run masks
test('a known value that the tail bound would cut in half is masked whole, never left as a suffix', async (t) => {
  // Arrange
  const value = 'db-password-ABCDEFGHIJ'
  // The raw output is the value, a newline, then 4,070 filler characters: a raw cut at 4,096 characters starts inside the value.
  const chunks = [`${value}\n`, `${'z'.repeat(4069)}\n`, 'end-marker\n']
  // Act
  const { tail } = await tailAfter(
    t,
    chunks,
    { maskText: (text) => text.replaceAll(value, '[masked]') },
    'end-marker',
  )
  // Assert
  assert.deepEqual(
    {
      hasSuffix: tail.includes('ABCDEFGHIJ') || tail.includes('word-ABC'),
      endsWithMarker: tail.endsWith('end-marker'),
      fitsBound: tail.length <= 4096,
    },
    { hasSuffix: false, endsWithMarker: true, fitsBound: true },
  )
})

// Value: protects=B1 Node's inspector endpoint (ws://...) never remains in the tail when the old bound would have cut inside the banner line; fails_when=the cut precedes the banner filter and leaves the end of the Debugger listening line; no_claim=the banner filter itself (withoutInspectorBanner tests)
test('a tail bound inside the inspector banner never leaves the ws:// endpoint', async (t) => {
  // Arrange
  // The banner is about 150 characters; the filler makes the raw cut start inside its first line.
  const chunks = [`${'f'.repeat(3990)}\n`, 'end-marker\n']
  // Act
  const { tail } = await tailAfter(t, chunks, {}, 'end-marker')
  // Assert
  assert.deepEqual(
    {
      hasEndpoint: tail.includes('ws://') || tail.includes('127.0.0.1:'),
      endsWithMarker: tail.endsWith('end-marker'),
    },
    { hasEndpoint: false, endsWithMarker: true },
  )
})
