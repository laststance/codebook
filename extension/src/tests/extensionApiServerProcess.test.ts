import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ExtensionServerParts } from '../extensionApiServer'
import type {
  NodeServerDebugger,
  NodeServerDebuggerInput,
} from '../nodeServerDebugger'
import { OwnedApiServer, type OwnedApiServerInput } from '../ownedApiServer'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isProcessGone } from '../utils/isProcessGone'
import { isProcessGroupGone } from '../utils/isProcessGroupGone'
import type { NodeServerOrphanRecord } from '../utils/nodeServerOrphanRecords'
import { ownedDevelopmentPortState } from '../utils/ownedDevelopmentPorts'
import { readProcessStart } from '../utils/readProcessStart'

import { accepts } from './utils/accepts'
import { createCdpNodeServerDebugger } from './utils/cdpNodeServerDebugger'
import {
  createRepositoryFixture,
  parsedBaseline,
} from './utils/chromeExtensionFixture'
import {
  createRunHarness,
  resolvedHarnessRun,
  settledReceipt,
} from './utils/chromeExtensionRunHarness'
import { defer } from './utils/defer'
import { freeLoopbackPort } from './utils/freeLoopbackPort'

/** How long one test may run, the start and the end of its server included. */
const PROCESS_TEST_TIMEOUT_MS = 60_000
const EXTENSION_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop'

/** A server that leaves a file as it starts and another one when its route saves; `/quit` ends it, and a child of its own is left. */
const serverText = (port: number): string => `const fs = require('node:fs')
fs.writeFileSync('started.txt', 'ran')
const { spawn } = require('node:child_process')
const { createServer } = require('node:http')
createServer((request, response) => {
  if (request.url === '/quit') {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    fs.writeFileSync('child.txt', String(child.pid))
    process.exit(3)
  }
  const link = request.url
  fs.writeFileSync('saved.txt', link)
  response.end('saved')
}).listen(${port}, '127.0.0.1')
`

/** The line of the route right before the one that saves. */
const LINE_BEFORE_SAVE = 11

/** What a test changes in the real parts of the server. */
type RealServerOptions = {
  /** Wraps the debugger that drives the process's inspector. */
  wrapDebugger?: (debug: NodeServerDebugger) => NodeServerDebugger
  /** More of what the process is made with. */
  processInput?: Partial<OwnedApiServerInput>
}

/**
 * Makes a run of a popup whose server is a real Node process, driven over its inspector; the browser is a fake.
 * @param t - The test, which ends the run and what is left of its server.
 * @param options - What differs from the product's parts.
 */
async function runWithRealServer(
  t: TestContext,
  {
    wrapDebugger = (debug) => debug,
    processInput = {},
  }: RealServerOptions = {},
) {
  const port = await freeLoopbackPort()
  const workspace = await createRepositoryFixture(t, {
    'server/index.js': serverText(port),
  })
  const folder = join(workspace, 'server')
  const records: NodeServerOrphanRecord[] = []
  const seen: NodeServerOrphanRecord[] = []
  const parts: ExtensionServerParts = {
    check: (input) => OwnedApiServer.check({ ...input, ...processInput }),
    createDebugger: (input: NodeServerDebuggerInput) =>
      wrapDebugger(createCdpNodeServerDebugger(input)),
    node: { executable: process.execPath, version: process.versions.node },
    readEnvironmentValues: async () => [],
    rememberProcess: async (record) => {
      records.push(record)
      seen.push(record)
    },
    forgetProcess: async (runId) => {
      records.splice(
        0,
        records.length,
        ...records.filter((record) => record.runId !== runId),
      )
    },
    readProcessStart: (pid) => readProcessStart(pid),
    hasLearnerBreakpointOn: () => false,
  }
  const pressed = defer<void>()
  const harness = createRunHarness({
    workspace,
    configuration: parsedBaseline({
      clicks: [{ title: 'Save', selector: '#save' }],
      stops: [
        {
          path: 'server/index.js',
          line: LINE_BEFORE_SAVE,
          context: 'api-server',
          afterClick: 1,
        },
      ],
      apiServer: { packageRoot: 'server', entry: 'index.js', port },
    }),
    resolved: resolvedHarnessRun({
      stops: [],
      clicks: [
        {
          index: 1,
          title: 'Save',
          selector: '#save',
          kind: 'click',
          inputs: [],
        },
      ],
    }),
    createServerParts: async () => parts,
    receipts: {
      1: async () => {
        pressed.resolve()
        return settledReceipt(1)
      },
    },
  })
  harness.debuggerState.notReached = []
  const pidOf = (): number | undefined => {
    const started = harness.journal.find(
      ({ type }) => type === 'node-server.started',
    )
    const pid: unknown = Reflect.get(Object(started?.detail), 'pid')
    return typeof pid === 'number' ? pid : undefined
  }
  t.after(async () => {
    await harness.run.stop().catch(() => undefined)
    const pid = pidOf()
    // Whatever a failed test left running ends here.
    if (pid !== undefined && !isProcessGroupGone(pid))
      process.kill(-pid, 'SIGKILL')
  })
  return {
    ...harness,
    port,
    /** The servers that the next window would end now, and every one that was noted. */
    records,
    seen,
    pressed: pressed.promise,
    pidOf,
    /** Whether the server has left a file. */
    hasLeft: (name: string): Promise<boolean> =>
      access(join(folder, name)).then(
        () => true,
        () => false,
      ),
    readLeft: (name: string): Promise<string> =>
      readFile(join(folder, name), 'utf8'),
    /** The popup asks its server, in the harness's browser and for real. */
    ask: (path: string): void => {
      harness.surface.emit(
        'Network.requestWillBeSent',
        {
          requestId: '1',
          type: 'Fetch',
          request: { url: `http://127.0.0.1:${port}${path}`, method: 'POST' },
          wallTime: Date.now() / 1_000,
          timestamp: performance.now() / 1_000,
        },
        'surface-session',
      )
      httpRequest({
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: { Origin: EXTENSION_ORIGIN },
      })
        // The server ends while it answers.
        .on('error', () => undefined)
        .on('response', (response) => response.resume())
        .end()
    },
  }
}

/** Reads what is left of a server: its process group, a listener on its port, and the run's claim on it. */
async function leftOf({
  port,
  pidOf,
  records,
}: Awaited<ReturnType<typeof runWithRealServer>>) {
  const pid = pidOf()
  assert.ok(pid)
  return {
    isGroupGone: isProcessGroupGone(pid),
    isListening: await accepts('127.0.0.1', port),
    portClaim: ownedDevelopmentPortState(port),
    records: records.length,
  }
}

const NOTHING_LEFT = {
  isGroupGone: true,
  isListening: false,
  portClaim: undefined,
  records: 0,
}

// Value: protects=a learner who stops at a paused route keeps what was not saved unsaved, and may start again on the same port; fails_when=the debugger lets go before the process is killed, so the next line writes, or the process, its port or its record is left; seam=a real Node process with the product's launcher and preload, driven over its inspector; no_claim=js-debug (tools/drive, extension-server-stop)
test(
  'Stop at a paused route never runs its next line and leaves no process, port or record',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await runWithRealServer(t)
    await run.run.prepare()
    const pressing = run.run.click()
    await run.pressed
    run.ask('/links')
    const answer = await pressing
    const pid = run.pidOf()
    const [pause] = run.run.view().pauses
    const rememberedAtPause = [...run.records]
    // Act
    await run.run.stop()
    // Assert
    assert.equal(answer.outcome, 'paused')
    assert.deepEqual(
      [pause?.stopIndex, pause?.context, pause?.servesRequest?.sentence],
      [
        1,
        'api-server',
        'The server is answering POST /links, which the popup sent.',
      ],
    )
    // The next window finds the server by these, should this one be lost.
    const [record] = rememberedAtPause
    assert.ok(record)
    assert.deepEqual(
      [record.runId, record.pid, record.processGroup, record.declaredPort],
      ['run-1', pid, pid, run.port],
    )
    assert.ok(record.inspectorPort > 0)
    assert.ok(record.leaderStartedAt.length > 0)
    assert.equal(await run.hasLeft('started.txt'), true)
    assert.equal(await run.hasLeft('saved.txt'), false)
    assert.deepEqual(await leftOf(run), NOTHING_LEFT)
  },
)

// Value: protects=a server that Stop met before its first statement has done nothing; fails_when=the detach of the debugger lets the held entry go; seam=a real Node process held at its entry while its stops are set; no_claim=js-debug
test(
  'Stop while the entry is held never runs the first line of the server',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const arming = defer<void>()
    const run = await runWithRealServer(t, {
      wrapDebugger: (debug) => ({
        ...debug,
        armStops: () => {
          arming.resolve()
          return new Promise(() => undefined)
        },
      }),
    })
    const preparing = run.run.prepare()
    preparing.catch(() => undefined)
    await arming.promise
    // Act
    await run.run.stop()
    // Assert
    await assert.rejects(preparing, { code: 'RUNTIME_FAILED' })
    assert.equal(await run.hasLeft('started.txt'), false)
    assert.deepEqual(await leftOf(run), NOTHING_LEFT)
    assert.equal(run.log.includes('launch'), false)
  },
)

// Value: protects=a cancelled attach is no way for a held entry to run; fails_when=Stop reaches the debugger's own wait, which lets go of the process as it is cancelled, before the process is killed; seam=a debugger that lets go when its attach is cancelled, as the editor's does, over a real process; no_claim=js-debug
test(
  'Stop while the debugger attaches never runs the first line of the server',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const attached = defer<void>()
    const run = await runWithRealServer(t, {
      wrapDebugger: (debug) => ({
        ...debug,
        attach: async (input) => {
          await debug.attach(input)
          attached.resolve()
          await new Promise<void>((resolve) =>
            input.signal.addEventListener('abort', () => resolve()),
          )
          await debug.release()
          throw new Error('The attach was cancelled.')
        },
      }),
    })
    const preparing = run.run.prepare()
    preparing.catch(() => undefined)
    await attached.promise
    // Act
    await run.run.stop()
    // Assert
    await assert.rejects(preparing, { code: 'RUNTIME_FAILED' })
    assert.equal(await run.hasLeft('started.txt'), false)
    assert.deepEqual(await leftOf(run), NOTHING_LEFT)
  },
)

// Value: protects=a server that nobody could confirm gone is still held at its line, is named by its number, and is ended by a second Stop; fails_when=the run lets go of it after the failed kill, so the route saves after Stop, or cannot be stopped again; seam=a real process whose identity cannot be confirmed once; no_claim=when a system cannot tell (confirmLaunchedGroup)
test(
  'a server that cannot be confirmed gone stays at its line and is named, and a second Stop ends it',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    let isConfirmable = false
    const run = await runWithRealServer(t, {
      processInput: {
        confirmGroup: async () => (isConfirmable ? 'launched' : 'unverifiable'),
      },
    })
    await run.run.prepare()
    const pressing = run.run.click()
    await run.pressed
    run.ask('/links')
    await pressing
    // Act
    await run.run.stop()
    const afterFirst = {
      serverLeft: run.run.view().cleanup?.serverLeft,
      isGroupGone: (await leftOf(run)).isGroupGone,
      hasSaved: await run.hasLeft('saved.txt'),
      records: run.records.length,
    }
    isConfirmable = true
    await run.run.stop()
    // Assert
    assert.deepEqual(afterFirst, {
      serverLeft: run.pidOf(),
      isGroupGone: false,
      hasSaved: false,
      records: 1,
    })
    assert.equal(run.run.view().cleanup?.serverLeft, undefined)
    assert.equal(await run.hasLeft('saved.txt'), false)
    assert.deepEqual(await leftOf(run), NOTHING_LEFT)
  },
)

// Value: protects=a complete run ends the server that it started, after its route has answered; fails_when=the server is left, or its record; seam=a real process; no_claim=the server's own handling of SIGTERM
test(
  'a complete run leaves no process, port or record once its route has saved',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await runWithRealServer(t)
    await run.run.prepare()
    const pressing = run.run.click()
    await run.pressed
    run.ask('/links')
    await pressing
    const continueArguments = run.run.view().pauses[0]?.continueArguments
    assert.ok(continueArguments)
    // Act
    await run.run.continue(continueArguments)
    await waitUntil(() => run.hasLeft('saved.txt'), 'the saved link')
    run.surface.emit(
      'Network.responseReceived',
      {
        requestId: '1',
        timestamp: performance.now() / 1_000,
        response: { status: 200 },
      },
      'surface-session',
    )
    await waitUntil(
      () => run.run.view().phase === 'completed',
      'the end of the run',
    )
    // Assert
    assert.equal(run.run.view().result, 'complete')
    assert.equal(await run.readLeft('saved.txt'), '/links')
    assert.deepEqual(await leftOf(run), NOTHING_LEFT)
  },
)

// Value: protects=a server that ended by itself is as gone after the run as one that the run ended: what it had started goes with it, and the next run may take its port; fails_when=its own exit is taken for the end of all of it, so a child goes on, and the port reads as held by a run until the window is loaded again; seam=a real process that starts a child and exits; no_claim=a child that leaves the group of its server
test(
  'a server that ended by itself leaves no child of its own and no claim on its port',
  { timeout: PROCESS_TEST_TIMEOUT_MS },
  async (t) => {
    // Arrange
    const run = await runWithRealServer(t)
    await run.run.prepare()
    const pressing = run.run.click()
    await run.pressed
    // Act
    run.ask('/quit')
    await pressing
    await waitUntil(
      () => run.run.view().phase === 'completed',
      'the end of the run',
    )
    // Assert
    const child = Number(await run.readLeft('child.txt'))
    const { apiServer, stopsMissed } = run.run.view()
    assert.deepEqual(
      [apiServer?.state, apiServer?.exit],
      ['ended', { exitCode: 3, signal: null }],
    )
    assert.deepEqual(stopsMissed, [{ stop: 1, reason: 'server-ended' }])
    assert.equal(isProcessGone(child), true)
    assert.deepEqual(await leftOf(run), NOTHING_LEFT)
  },
)
