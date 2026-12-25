import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test, type TestContext } from 'node:test'

import { NODE_TEST_HISTORY_DIRECTORY, NODE_TEST_PROFILE } from '../constants'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import type { NodeNativeTestWindow } from '../nodeTestNativeConstants'
import { readResource } from '../resources'
import { judgeNodeNativePause } from '../utils/judgeNodeNativePause'
import { parseNodeNativeTestWindow } from '../utils/parseNodeNativeTestWindow'
import { projectNodeTestSection } from '../utils/projectNodeTestSection'
import { readJsonPage } from '../utils/readJsonPage'
import {
  readTestEntryDetail,
  readTestEventsPage,
} from '../utils/readTestHistoryEvents'

import { createHarness } from './helpers'
import {
  captureCdpWindowObservations,
  createMockedNodeNativeRun,
  createTempRepo,
  launchRealNodeNativeTest,
  NODE_CASE_TIMEOUT_MS,
  nodeNativeHistoryHeader,
  WORKSPACE_KEY,
  writeRepoFile,
} from './utils/nodeNativeTestHarness'
import { realProcessStart } from './utils/realProcessStart'

before(async () => {
  await realProcessStart(process.pid)
})

/** The library the fixture tests reach; its line 2 is the declared stop, and `origin` names the work that reached it. */
const LIBRARY_TEXT = [
  'export function touch(origin) {',
  '  const reachedBy = origin',
  '  return reachedBy',
  '}',
  '',
].join('\n')

/** What every fixture test file starts with: Node's test runner, a server and its client, and the library. */
const FIXTURE_HEAD = [
  "import { after, afterEach, before, beforeEach, describe, it } from 'node:test'",
  "import { once } from 'node:events'",
  "import { createServer } from 'node:http'",
  "import net from 'node:net'",
  "import { Transform } from 'node:stream'",
  "import { setTimeout as delay } from 'node:timers/promises'",
  "import { touch } from '../src/library.mjs'",
  'const open = async (server) => {',
  "  server.listen(0, '127.0.0.1')",
  "  await once(server, 'listening')",
  '  return server.address().port',
  '}',
  'const connect = async (port) => {',
  "  const socket = net.connect({ host: '127.0.0.1', port })",
  "  await once(socket, 'connect')",
  '  return socket',
  '}',
  '// The client connects before the server accepted it: a server that closes meanwhile never sees the socket.',
  'const connectAccepted = async (server) => {',
  '  const port = await open(server)',
  "  const [client] = await Promise.all([connect(port), once(server, 'connection')])",
  '  return client',
  '}',
]

/** The words a stop that counts by its timing carries to the chat and the learner. */
const TIMING_NOTE =
  'This code ran while the test was running; Codebook cannot tell what called it.'

/** The window of a pause in the close event of a connection to the cited test's own server. */
const EVENT_WINDOW: NodeNativeTestWindow = {
  phase: 'outside',
  titlePath: null,
  registrationsCount: 2,
  testsEntered: 1,
  untracked: false,
  runningTest: { titlePath: ['A', 'B'] },
}

/**
 * Runs one fixture test file under the real `node --test` command of a run, and judges each pause at the library's line as the run does.
 * @param context - The test, whose end removes the folder and the process.
 * @param bodyLines - The test file's lines after {@link FIXTURE_HEAD}; its cited test is `A › B`.
 * @param preloadText - A module that the project's own command loads with `--import`.
 * @returns What each origin's pause counts by, in order, with the doubt or the window's phase of one that does not count.
 */
async function judgedPauses(
  context: TestContext,
  bodyLines: readonly string[],
  preloadText?: string,
): Promise<Array<[origin: unknown, countsBy: string]>> {
  const root = await createTempRepo(context)
  const testText = [...FIXTURE_HEAD, ...bodyLines, ''].join('\n')
  await writeRepoFile(root, 'package.json', '{"name":"events"}\n')
  const libraryFile = await writeRepoFile(root, 'src/library.mjs', LIBRARY_TEXT)
  await writeRepoFile(root, 'scripts/events.test.mjs', testText)
  if (preloadText !== undefined)
    await writeRepoFile(root, 'preload.mjs', preloadText)
  const { launch, owned, bindCdpForDisconnect } =
    await launchRealNodeNativeTest(context, {
      root,
      testFile: 'scripts/events.test.mjs',
      testText,
      testTitles: ['A', 'B'],
      sourceFile: 'src/library.mjs',
      sourceText: LIBRARY_TEXT,
      line: 2,
      ...(preloadText === undefined
        ? {}
        : { nodeOptions: { imports: ['./preload.mjs'] } }),
    })
  const { observations } = await captureCdpWindowObservations(
    context,
    owned,
    launch,
    bindCdpForDisconnect,
    libraryFile,
    2,
    'origin',
  )
  return observations.map(({ window, frameValue }) => {
    const parsed = parseNodeNativeTestWindow(window)
    assert.ok(parsed, `an unreadable window at ${String(frameValue)}`)
    assert.equal(parsed.untracked, false, String(frameValue))
    const judgement = judgeNodeNativePause(parsed, ['A', 'B'])
    if (judgement.countsBy !== undefined)
      return [frameValue, judgement.countsBy]
    return [frameValue, `not counted: ${judgement.doubt ?? parsed.phase}`]
  })
}

// Protects from: library code that a disconnecting client runs through the test's own server is resumed and never shown, as for Remix's node-fetch-server.
test(
  "library code reached by the cited test's own requests, connection events, streams and timers counts, and only work without the test's context counts by its timing",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const testBody = [
      "describe('A', () => {",
      "  it('B', async () => {",
      '    await null',
      "    touch('await of the test')",
      '    const closed = Promise.withResolvers()',
      '    const reading = Promise.withResolvers()',
      '    const http = createServer((request, response) => {',
      "      touch('request handler')",
      "      request.once('data', () => { touch('request stream data'); reading.resolve() })",
      "      request.on('error', () => undefined)",
      "      response.on('close', () => {",
      "        touch('response close')",
      "        setTimeout(() => { touch('timer of the close handler'); closed.resolve() }, 5)",
      '      })',
      '    })',
      '    const client = await connect(await open(http))',
      "    client.write('POST / HTTP/1.1\\r\\nHost: a\\r\\nContent-Length: 1000\\r\\n\\r\\npart')",
      '    await reading.promise',
      '    client.destroy()',
      '    await closed.promise',
      '    http.close()',
      '    const plainClosed = Promise.withResolvers()',
      '    const plain = net.createServer((socket) => {',
      "      socket.once('data', () => touch('socket data'))",
      "      socket.once('close', () => { touch('socket close'); plainClosed.resolve() })",
      '    })',
      '    const plainClient = await connect(await open(plain))',
      "    plainClient.end('hello')",
      '    plainClient.resume()',
      '    await plainClosed.promise',
      '    plain.close()',
      '    const stream = new Transform({',
      "      transform(chunk, _encoding, done) { touch('stream callback'); done(null, chunk) },",
      '    })',
      "    stream.write('x')",
      "    await new Promise((resolve) => setTimeout(() => { touch('timer of the test'); resolve() }, 5))",
      '  })',
      '})',
    ]

    // Act
    const pauses = await judgedPauses(context, testBody)

    // Assert
    assert.deepEqual(pauses, [
      ['await of the test', 'test'],
      ['request handler', 'test'],
      ['request stream data', 'test'],
      ['response close', 'timing'],
      ['timer of the close handler', 'timing'],
      ['socket data', 'timing'],
      ['socket close', 'timing'],
      ['stream callback', 'test'],
      ['timer of the test', 'test'],
    ])
  },
)

// Protects from: a timer of the loading file, a hook's work, a test the title pattern leaves out, or work after the test's end is explained as the cited test's.
test(
  "a load-time timer, a hook's timer, a left-out test and events after the test ended never count as the cited test's",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const testBody = [
      'let ticks = 0',
      "const loadTimer = setInterval(() => { if (ticks++ === 0) touch('timer of the loading file') }, 5)",
      'await null',
      "setTimeout(() => touch('timer after a top-level await'), 20)",
      'let client',
      "describe('A', () => {",
      "  beforeEach(() => { setTimeout(() => touch('timer of beforeEach'), 40) })",
      "  it('left out', () => { touch('test left out') })",
      "  it('B', async () => {",
      "    const server = net.createServer((socket) => socket.once('close', () => touch('socket close after the end')))",
      '    client = await connectAccepted(server)',
      '    server.close()',
      '    await delay(80)',
      "    setTimeout(() => touch('timer after the end'), 5)",
      '  })',
      '  after(async () => {',
      '    clearInterval(loadTimer)',
      '    client.destroy()',
      '    await delay(40)',
      '  })',
      '})',
    ]

    // Act
    const pauses = await judgedPauses(context, testBody)

    // Assert
    assert.deepEqual(Object.fromEntries(pauses), {
      'timer of the loading file': 'not counted: outside',
      'timer after a top-level await': 'not counted: outside',
      'timer of beforeEach': 'not counted: outside',
      'socket close after the end': 'not counted: outside',
      'timer after the end': 'not counted: outside',
    })
  },
)

// Protects from: an event of a before() hook's server, which has no async context either, is explained as the cited test's.
test(
  "events of a server that a before hook opened never count, and make the events of the test's own server doubtful",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const testBody = [
      'let hookServer',
      'let hookSocketClosed = Promise.withResolvers()',
      'before(async () => {',
      '  hookServer = net.createServer((socket) => {',
      "    touch('connection to the hook server')",
      "    socket.once('data', () => touch('data on the hook server'))",
      "    socket.once('close', () => { touch('close on the hook server'); hookSocketClosed.resolve() })",
      '  })',
      '  await open(hookServer)',
      '})',
      'after(() => hookServer.close())',
      "describe('A', () => {",
      "  it('B', async () => {",
      '    const ownClosed = Promise.withResolvers()',
      '    const own = net.createServer((socket) => {',
      "      socket.once('close', () => { touch('close on the own server'); ownClosed.resolve() })",
      '      socket.resume()',
      '    })',
      '    const port = await open(own)',
      '    ;(await connect(port)).destroy()',
      '    await ownClosed.promise',
      '    const client = await connect(hookServer.address().port)',
      "    client.end('hello')",
      '    client.resume()',
      '    await hookSocketClosed.promise',
      '    const again = Promise.withResolvers()',
      "    own.once('connection', (socket) => socket.once('close', again.resolve))",
      '    ;(await connect(port)).destroy()',
      '    await again.promise',
      '    own.close()',
      '  })',
      '})',
    ]

    // Act
    const pauses = await judgedPauses(context, testBody)

    // Assert
    assert.deepEqual(pauses, [
      ['close on the own server', 'timing'],
      ['connection to the hook server', 'not counted: outside'],
      ['data on the hook server', 'not counted: other-server'],
      ['close on the hook server', 'not counted: other-server'],
      ['close on the own server', 'not counted: other-server'],
    ])
  },
)

// Protects from: an event is counted for a test that Node already gave up, while its body never settled.
test(
  'an event after Node gave the cited test up does not count',
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const testBody = [
      'let client',
      "describe('A', () => {",
      '  afterEach(async () => { client.destroy(); await delay(30) })',
      '  const abort = new AbortController()',
      "  it('B', { signal: abort.signal }, async () => {",
      "    const server = net.createServer((socket) => socket.once('close', () => touch('close after the abort')))",
      '    client = await connectAccepted(server)',
      '    server.close()',
      '    abort.abort()',
      '    await new Promise(() => undefined)',
      '  })',
      '})',
    ]

    // Act
    const pauses = await judgedPauses(context, testBody)

    // Assert
    assert.deepEqual(pauses, [
      ['close after the abort', 'not counted: outside'],
    ])
  },
)

// Protects from: what a test that Node gave up still runs while its hooks go on is explained as the cited test's.
test(
  "the test's own work after Node gave it up does not count while the hooks after it run",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const testBody = [
      '// A DOM library puts its own class in the place of the global one.',
      'globalThis.AbortSignal = class AbortSignal {}',
      "describe('A', () => {",
      '  afterEach(async () => { await delay(400) })',
      '  const abort = new AbortController()',
      "  it('B', { signal: abort.signal }, async () => {",
      "    touch('before the abort')",
      '    abort.abort()',
      '    await delay(100)',
      "    touch('after the abort')",
      '  })',
      '})',
    ]

    // Act
    const pauses = await judgedPauses(context, testBody)

    // Assert
    assert.deepEqual(pauses, [
      ['before the abort', 'test'],
      ['after the abort', 'not counted: outside'],
    ])
  },
)

// Protects from: a timer or a server of a module that the project's own --import loads reads as work without a context, and so as the cited test's.
test(
  "work of a module that the project's own --import loaded never counts as the cited test's",
  { timeout: NODE_CASE_TIMEOUT_MS },
  async (context) => {
    // Arrange
    const testBody = [
      "describe('A', () => {",
      "  it('B', async () => {",
      '    const client = await connect(await globalThis.preloadedPort)',
      "    client.end('hello')",
      '    client.resume()',
      "    await once(client, 'close')",
      '    globalThis.isTestRunning = true',
      '    await delay(60)',
      '    clearInterval(globalThis.preloadedTimer)',
      '    globalThis.preloadedServer.close()',
      '  })',
      '})',
    ]
    const preload = [
      "import { once } from 'node:events'",
      "import net from 'node:net'",
      "import { touch } from './src/library.mjs'",
      "globalThis.preloadedTimer = setInterval(() => { if (globalThis.isTestRunning) { globalThis.isTestRunning = false; touch('timer of the preload') } }, 5)",
      "globalThis.preloadedServer = net.createServer((socket) => socket.once('data', () => touch('data on the preloaded server')))",
      "globalThis.preloadedServer.listen(0, '127.0.0.1')",
      "globalThis.preloadedPort = once(globalThis.preloadedServer, 'listening').then(() => globalThis.preloadedServer.address().port)",
      '',
    ].join('\n')

    // Act
    const pauses = await judgedPauses(context, testBody, preload)

    // Assert
    assert.deepEqual(Object.fromEntries(pauses), {
      'data on the preloaded server': 'not counted: other-server',
      'timer of the preload': 'not counted: outside',
    })
  },
)

// Protects from: a stop that an event reached is recorded like one the test called, or is resumed as outside the test.
test("the run captures an event's pause while only the cited test runs and records that it counts by its timing", async (context) => {
  // Arrange
  const { run, events } = await createMockedNodeNativeRun(context, [
    EVENT_WINDOW,
  ])

  // Act
  const stop = await run.prepare()
  await run.complete()
  await run.stop()

  // Assert
  assert.equal(stop.attribution, 'timing')
  assert.equal(stop.unattributed, undefined)
  const recorded = events.flatMap(({ type, detail }) =>
    type === 'node-test.source-stopped' ||
    type === 'node-test.stop-outside-test' ||
    type === 'node-test.stops-unattributed'
      ? [[type, Reflect.get(Object(detail), 'attribution')]]
      : [],
  )
  assert.deepEqual(recorded, [['node-test.source-stopped', 'timing']])
})

// Protects from: a pause of the test's own work gains a field, so its history no longer reads as an older Codebook writes it.
test("the run records a pause in the test's own work without an attribution", async (context) => {
  // Arrange
  const { run, events } = await createMockedNodeNativeRun(context, [
    {
      phase: 'test',
      titlePath: ['A', 'B'],
      registrationsCount: 2,
      testsEntered: 1,
      untracked: false,
    },
  ])

  // Act
  const stop = await run.prepare()
  await run.complete()
  await run.stop()

  // Assert
  assert.equal('attribution' in stop, false)
  const stopped = events.find(({ type }) => type === 'node-test.source-stopped')
  assert.equal('attribution' in Object(stopped?.detail), false)
})

// Protects from: Codebook drops an event's pause it cannot place without saying why, or counts it for another test than the cited one.
test("the run resumes an event's pause it cannot place, says why, and counts none beside a second test", async (context) => {
  // Arrange
  const ownPause = {
    phase: 'test',
    titlePath: ['A', 'B'],
    registrationsCount: 2,
    testsEntered: 1,
    untracked: false,
  }
  const doubtful = await createMockedNodeNativeRun(context, [
    {
      ...EVENT_WINDOW,
      runningTest: { titlePath: ['A', 'B'], doubt: 'other-server' },
    },
    ownPause,
  ])
  const anotherTest = await createMockedNodeNativeRun(context, [
    { ...EVENT_WINDOW, runningTest: { titlePath: ['A', 'other'] } },
    ownPause,
  ])
  const secondTest = await createMockedNodeNativeRun(context, [
    { ...EVENT_WINDOW, testsEntered: 2 },
    ownPause,
  ])

  // Act
  const stops = []
  for (const { run } of [doubtful, anotherTest, secondTest]) {
    stops.push(await run.prepare())
    await run.complete()
    await run.stop()
  }

  // Assert
  assert.deepEqual(
    stops.map((stop) => stop.attribution),
    [undefined, undefined, undefined],
  )
  const outsidePauses = [doubtful, anotherTest, secondTest].map(({ events }) =>
    events
      .filter(({ type }) => type === 'node-test.stop-outside-test')
      .map(({ detail }) => detail),
  )
  assert.deepEqual(outsidePauses, [
    [
      {
        index: 0,
        testsEntered: 1,
        resumed: true,
        phase: 'outside',
        reason:
          'An event without an async context of its own ran the line while the cited test ran, but a server opened outside the test (by a hook or while the file loaded) had accepted a connection too, so Codebook cannot tell whose event it was.',
      },
    ],
    [{ index: 0, testsEntered: 1, resumed: true, phase: 'outside' }],
    [{ index: 0, testsEntered: 2, resumed: true, phase: 'outside' }],
  ])
  assert.match(stops[2]?.unattributed ?? '', /had entered 2 tests/)
})

// Protects from: a saved stop that an event reached reads as called by the test, or an older Codebook shows its history as damaged instead of skipping it.
test('a saved history names the stop that counts by its timing and takes header 6 with it, and only then', async (context) => {
  // Arrange
  const directory = await createTempRepo(context)
  const store = new NodeTestHistoryStore(directory, WORKSPACE_KEY)
  const { version: _version, ...input } = nodeNativeHistoryHeader()
  const source = input.configuration.source
  const header = {
    ...input,
    configuration: {
      ...input.configuration,
      additionalStops: [
        {
          ...source,
          inspections: input.configuration.inspections,
          anchorIndex: 0,
        },
      ],
    },
  }
  const stopAt = (index: number, elapsedMs: number) => ({
    index,
    runId: 'run',
    sessionId: 'session',
    threadId: 1,
    elapsedMs,
    worker: { pid: 1, processGroup: 1, workspace: '/private/repo' },
    source,
    frame: { id: 1, name: 'abort', line: 1, column: 1 },
    variables: [],
    facts: [],
    debuggerSnapshot: {
      version: 1 as const,
      frames: [],
      variables: [],
      limitations: [],
    },
  })
  const folder = join(directory, NODE_TEST_HISTORY_DIRECTORY, header.studyId)
  const headerVersion = async (): Promise<unknown> =>
    JSON.parse(await readFile(join(folder, 'header.json'), 'utf8')).version

  // Act
  const writer = await store.start(header)
  const versionAtStart = await headerVersion()
  await writer.appendStop(stopAt(0, 10))
  const versionAfterOwnStop = await headerVersion()
  await writer.appendStop({ ...stopAt(1, 20), attribution: 'timing' })
  await writer.appendResult(
    { exitCode: 0, signal: null, output: 'ok 1 - B\n' },
    30,
  )
  await writer.finish('complete')
  const history = await store.read(header.studyId)
  const [summary] = await store.list()

  // Assert
  assert.deepEqual([versionAtStart, versionAfterOwnStop], [4, 4])
  assert.equal(await headerVersion(), 6)
  assert.equal(history.status, 'complete')
  assert.equal(summary?.verification, 'verified')
  const lines = (await readFile(join(folder, 'events.jsonl'), 'utf8')).split(
    '\n',
  )
  // The first stop's line is the one Codebook wrote before this field existed.
  assert.equal(
    lines[0],
    `{"type":"stop","sequence":1,"elapsedMs":10,"index":0,"source":{"path":"src/theme.ts","hash":"${source.hash}","line":1,"column":1},"frame":{"name":"abort","line":1,"column":1},"facts":[],"debuggerSnapshot":{"version":1,"frames":[],"variables":[],"limitations":[]}}`,
  )
  const page = readTestEventsPage(
    'codebook://node-history/a_b',
    history.entries,
    undefined,
    readJsonPage,
  )
  const events: Array<Record<string, unknown>> = JSON.parse(
    JSON.parse('text' in page ? page.text : '{}').content,
  )
  assert.deepEqual(
    events.map((event) => [
      event.type,
      event.attribution,
      event.attributionNote,
    ]),
    [
      ['stop', undefined, undefined],
      ['stop', 'timing', TIMING_NOTE],
      ['result', undefined, undefined],
    ],
  )
  const detail = readTestEntryDetail(
    'codebook://node-history/a_b',
    history,
    2,
    false,
    undefined,
    readJsonPage,
  )
  assert.ok('text' in detail && detail.text.includes(TIMING_NOTE))
})

// Protects from: the chat reads a stop that an event reached, or why one was not counted, without the words that say so.
test('the run answers the chat that a stop counts by its timing, why another pause did not count, and what became of the timeout', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    WORKSPACE_KEY,
  )
  service.environment.build.sourceHash = 'f'.repeat(64)
  const { book, source } = harness.configuration
  service.environment.createNodeTestRun = async (_configuration, record) => ({
    id: 'run',
    async prepare() {
      await record('node-test.own-timeouts-count-pauses', {
        reason: 'This version of the test runner is unknown.',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 1,
        resumed: true,
        phase: 'outside',
        reason: 'Codebook cannot tell whose event it was.',
      })
      await record('node-test.source-stopped', {
        index: 0,
        path: source.path,
        line: 1,
        column: 1,
        variableNames: [],
        attribution: 'timing',
      })
      return {
        index: 0,
        runId: 'run',
        sessionId: 'session',
        threadId: 1,
        elapsedMs: 25,
        worker: { pid: 1, processGroup: 1, workspace: harness.directory },
        source,
        frame: { id: 1, name: 'abort', line: 1, column: 1 },
        variables: [],
        facts: [],
        debuggerSnapshot: {
          version: 1,
          frames: [],
          variables: [],
          limitations: [],
        },
        attribution: 'timing',
        ownTimeout: { countsPauses: true },
      }
    },
    hasNextStop: () => false,
    advance: () => Promise.reject(new Error('no second stop')),
    complete: () => Promise.reject(new Error('not continued')),
    stop: (): Promise<void> => Promise.resolve(),
  })

  // Act
  const record = service.record(
    service.start({
      instanceId: service.instanceId,
      profile: NODE_TEST_PROFILE,
      key: 'timing',
      configuration: {
        version: 1,
        adapter: 'node-native',
        book,
        testFile: 'src/theme.test.mts',
        testTitles: ['A', 'B'],
        testHash: 'a'.repeat(64),
        source,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    }),
  )
  await record.preparation
  const answered = async (suffix: string): Promise<string> => {
    const resource = await readResource(service, service.uri(record.id, suffix))
    return 'text' in resource ? resource.text : ''
  }
  const events: Array<{ type: string; detail: unknown }> = JSON.parse(
    await answered('events/0'),
  ).events

  // Assert
  const [stop] = service.state(record).nodeTest?.stops ?? []
  assert.deepEqual(
    [stop?.attribution, stop?.attributionNote, stop?.timeoutNote],
    [
      'timing',
      TIMING_NOTE,
      "Pauses count towards this test's own timeout in this run.",
    ],
  )
  const stopAnswer = await answered('node-stops/0')
  assert.ok(stopAnswer.includes(TIMING_NOTE))
  assert.ok(
    stopAnswer.includes(
      "Pauses count towards this test's own timeout in this run.",
    ),
  )
  assert.deepEqual(
    events
      .filter(
        ({ type }) =>
          type === 'node-test.own-timeouts-count-pauses' ||
          type === 'node-test.stop-outside-test' ||
          type === 'node-test.source-stopped',
      )
      .map(({ detail }) => detail),
    [
      { reason: 'This version of the test runner is unknown.' },
      {
        index: 0,
        testsEntered: 1,
        resumed: true,
        phase: 'outside',
        reason: 'Codebook cannot tell whose event it was.',
      },
      {
        index: 0,
        path: source.path,
        line: 1,
        column: 1,
        variableNames: [],
        attribution: 'timing',
        attributionNote: TIMING_NOTE,
      },
    ],
  )
})

// Protects from: the replay shows a stop that an event reached with nothing that tells it from a stop the test called.
test('the test replay says under a stop that counts by its timing that Codebook cannot tell what called it', () => {
  // Arrange
  const stop = {
    type: 'stop' as const,
    sequence: 1,
    elapsedMs: 420,
    index: 0,
    source: { path: 'src/abort.ts', hash: 'a'.repeat(64), line: 1, column: 1 },
    frame: { name: 'abort', line: 1, column: 1 },
    facts: [],
    debuggerSnapshot: {
      version: 1 as const,
      frames: [],
      variables: [],
      limitations: [],
    },
  }
  const sectionOf = (
    selected: typeof stop & { attribution?: 'timing' },
    pending: boolean,
  ) =>
    projectNodeTestSection({
      history: { entries: [selected], status: 'complete' },
      selected,
      selectedStopVerified: true,
      applicationClosed: false,
      pending,
    })

  // Act
  const lines = [
    sectionOf({ ...stop, attribution: 'timing' }, false).attribution,
    sectionOf({ ...stop, attribution: 'timing' }, true).attribution,
    sectionOf(stop, false).attribution,
  ]

  // Assert
  assert.deepEqual(lines, [TIMING_NOTE, undefined, undefined])
})
