import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test, type TestContext } from 'node:test'

import {
  NODE_SCRIPT_HISTORY_DIRECTORY,
  PROCESS_OUTPUT_LIMIT_BYTES,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  REPLAY_DEBUG_TRUNCATION_MARKER,
} from '../constants'
import { ERROR_RECOVERY, StudyError } from '../errors'
import {
  nodeScriptConfigSchema,
  type NodeScriptConfiguration,
} from '../nodeScriptConfigSchemas'
import { nodeScriptHelp } from '../nodeScriptHelp'
import {
  nodeScriptHeaderSupportsLibrary,
  nodeScriptHistoryHeaderFormatOf,
  nodeScriptHistoryHeaderSchema,
} from '../nodeScriptHistorySchemas'
import { NodeScriptHistorySinkImpl } from '../nodeScriptHistorySink'
import { describeNodeScriptProfile } from '../nodeScriptProfile'
import { nodeScriptStorageDescriptor } from '../nodeScriptStorageDescriptor'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import { createOwnedNodeScriptRun } from '../ownedNodeScriptRun'
import {
  replayDebugSnapshotSchema,
  type ReplayDebugSnapshot,
} from '../replayDebugSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { buildNodeScriptHistoryHeader } from '../utils/buildNodeScriptHistoryHeader'
import { captureProcessOutput } from '../utils/captureProcessOutput'
import { captureReplayDebugSnapshot } from '../utils/captureReplayDebugSnapshot'
import {
  createNodeScriptRunAsker,
  RUN_SCRIPT_LABEL,
} from '../utils/createNodeScriptRunAsker'
import {
  formatCliArgsForModal,
  formatRustBinArgsForModal,
} from '../utils/formatRustBinArgsForModal'
import {
  createCliArgKnownValueMask,
  createCliArgSanitizer,
} from '../utils/maskRustBinArgValues'
import { startNodeScriptHistory } from '../utils/startNodeScriptHistory'

import { createManualClock } from './utils/createManualClock'
import { defer } from './utils/defer'
import { fakeLibraryPackage } from './utils/fakeLibraryPackage'
import { legacyNodeScriptHistoryHeaderSchema } from './utils/legacyNodeScriptHistoryHeaderSchema'
import {
  createScriptHarness,
  settle,
  until,
} from './utils/nodeScriptRunHarness'
import {
  HANDLER_SOURCE_TEXT,
  openServerRepository,
} from './utils/nodeServerHistoryFixture'
import {
  FakeNodeServerDebugger,
  WORKSPACE,
  fakeServer,
} from './utils/nodeServerRunHarness'

const SOURCE_HASH = sha256(HANDLER_SOURCE_TEXT)

/** Start bound for script history test runs so parallel suite load never trips the 2 s production start bound. */
const HISTORY_TEST_START_BOUND_MS = 60_000

/** Builds a `NodeScriptConfiguration` with optional `args`, `loader`, `entry`, and `sourcePath`. */
function scriptConfig(
  overrides: Partial<NodeScriptConfiguration> = {},
): NodeScriptConfiguration {
  return {
    version: 1,
    adapter: 'node-script',
    book: {
      bookId: 'args-book',
      revision: 1,
      nodeId: 'args-node',
      anchorIndex: 0,
    },
    packageRoot: '.',
    entry: 'scripts/check.mts',
    loader: 'node',
    source: {
      path: 'scripts/check.mts',
      hash: SOURCE_HASH,
      line: 3,
      column: 1,
    },
    inspections: [{ path: 'payload', mode: 'value', required: true }],
    ...overrides,
  }
}

/** Creates a `NodeHistoryStore` for `node-scripts.v1` using v1/v2/v3 header stamping (`nodeScriptHistoryHeaderFormatOf`). */
function openV3ScriptStore(learningDirectory: string, workspaceKey: string) {
  return new NodeHistoryStore(
    {
      ...nodeScriptStorageDescriptor,
      stampHeader: (input) => ({
        ...input,
        formatVersion: nodeScriptHistoryHeaderFormatOf(input),
      }),
    },
    learningDirectory,
    workspaceKey,
  )
}

/** Waits for stream listeners to settle one macrotask turn. */
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** Bounded wait for `view.end` on a harness or raw `OwnedNodeScriptRun`, always unsubscribing on both resolve and timeout. */
function waitForScriptEnd(
  target:
    Parameters<typeof until>[0] | ReturnType<typeof createOwnedNodeScriptRun>,
  description: string,
  timeoutMs = 5_000,
) {
  const harnessLike = (
    'run' in target ? target : { run: target }
  ) as Parameters<typeof until>[0]
  return until(
    harnessLike,
    (view) => view.end !== undefined,
    description,
    timeoutMs,
  )
}

test('createNodeScriptRunAsker displays formatted redacted args in Run once modal and omits clause when empty', async () => {
  // Arrange
  const shown: Array<{ message: string; detail: string; items: string[] }> = []
  const ask = createNodeScriptRunAsker(
    async (message, detail, ...items) => {
      shown.push({ message, detail, items })
      return RUN_SCRIPT_LABEL
    },
    () => undefined,
  )

  // Act
  const withArgs = await ask(
    {
      runId: 'abcdef1234567890',
      entry: 'scripts/verify.mts',
      packageRoot: '.',
      argsPreview:
        ', 5 arguments ["--inspect", "--preload", "evil.js", "", "a b"]',
    },
    new AbortController().signal,
  )
  const withoutArgs = await ask(
    {
      runId: 'abcdef1234567890',
      entry: 'scripts/verify.mts',
      packageRoot: '.',
    },
    new AbortController().signal,
  )

  // Assert
  assert.equal(withArgs, true)
  assert.equal(withoutArgs, true)
  assert.equal(shown[0]?.message, 'Run scripts/verify.mts once?')
  assert.ok(
    shown[0]?.detail.includes(
      '(package folder ., 5 arguments ["--inspect", "--preload", "evil.js", "", "a b"])',
    ),
  )
  assert.ok(shown[1]?.detail.includes('(package folder .) once,'))
})

test('cancelling confirmation modal ends with SCRIPT_NOT_CONFIRMED and creates zero node-scripts.v1 directory on disk', async (t) => {
  // Arrange
  const { learningDirectory, repository } = await openServerRepository(t)
  const base = createScriptHarness({ confirm: 'no' })
  let onConfirmedCalls = 0
  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({
      args: ['--fast', '--token', 'demo-arg-9910'],
    }),
    record: () => undefined,
    citedSources: [],
    runId: randomUUID(),
    onConfirmed: async () => {
      onConfirmedCalls += 1
      await repository.scriptHistories.start(
        buildNodeScriptHistoryHeader({
          workspaceKey: repository.scriptHistories.workspaceKey,
          instanceId: randomUUID(),
          runId: randomUUID(),
          createdAtMs: Date.now(),
          packageRoot: '.',
          entry: 'scripts/check.mts',
          loader: 'node',
          declaredStops: [{ path: 'scripts/check.mts', line: 3 }],
          sourceHashes: [{ path: 'scripts/check.mts', hash: SOURCE_HASH }],
          repositoryRevision: { revision: 'abc1234', dirty: false },
          argCount: 3,
        }),
      )
      return undefined
    },
    dependencies: base.dependencies,
  })

  // Act
  const failure = await run.prepare().catch((error: unknown) => error)
  const scriptHistoryDir = join(
    learningDirectory,
    NODE_SCRIPT_HISTORY_DIRECTORY,
  )
  const entries = existsSync(scriptHistoryDir)
    ? await readdir(scriptHistoryDir)
    : []

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'SCRIPT_NOT_CONFIRMED')
  assert.equal(failure.details?.sideEffects, 'none')
  assert.equal(onConfirmedCalls, 0)
  assert.deepEqual(entries, [])
  assert.equal(base.questions.length, 1)
  assert.equal(
    base.questions[0]?.argsPreview,
    ', 3 arguments ["--fast", "--token", [masked]]',
  )
})

test('oversized redacted args preview is refused as args-preview-too-long before modal or spawn', async () => {
  // Arrange
  const base = createScriptHarness({ confirm: 'yes' })
  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({
      args: ['a'.repeat(600), 'b'.repeat(600)],
    }),
    record: () => undefined,
    citedSources: [],
    runId: 'oversized-preview-run',
    dependencies: base.dependencies,
  })

  // Act
  const failure = await run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(failure.details?.reason, 'args-preview-too-long')
  assert.equal(failure.details?.sideEffects, 'none')
  assert.equal(base.questions.length, 0)
  assert.equal(base.order.includes('launch'), false)
})

test('pre-spawn CLI arg mask hides sentinels across stdout/stderr chunk boundaries, truncation, drain, root-hidden paths, and escaped encodings', async () => {
  // Arrange
  const workspace = '/private/learner/demo-repo'
  const privateRoots = { workspace, home: '/private/learner', storage: [] }
  const hideRoots = (text: string): string =>
    text
      .replaceAll(workspace, '<workspace>')
      .replaceAll('/private/learner', '~')
  const sentinel = 'opaque-arg-88412'
  const pathArg = `${workspace}/secret-input-99`
  const escapedArg = 'quote"and&space val'
  const mask = createCliArgKnownValueMask(
    hideRoots,
    ['--token', sentinel, '--api-key', pathArg, '--password', escapedArg],
    () => undefined,
  )
  assert.ok(mask)

  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const emitted: Array<{ channel: 'stdout' | 'stderr'; text: string }> = []
  const scheduled: Array<() => void> = []
  const capture = captureProcessOutput(
    { stdout, stderr },
    {
      startedAt: process.hrtime.bigint(),
      onOutput: (event) => {
        emitted.push({ channel: event.channel, text: event.text })
      },
      pendingLimitBytes: 1_048_576,
      overflowMessage: 'overflow',
      failurePrefix: 'failed',
      privateRoots,
      knownValues: mask.knownValues,
      scheduleRootRelease: (callback) => {
        scheduled.push(callback)
        return () => undefined
      },
    },
  )

  // Act — split sentinel across stdout chunks, trigger timed release mid-sentinel on stderr, overflow beyond PROCESS_OUTPUT_LIMIT_BYTES, and test escaped encodings + partial tail at EOF drain.
  stdout.write('chunk1 opaque-arg-')
  stdout.write('88412 json=')
  stdout.write(JSON.stringify(escapedArg) + '\n')
  stdout.write(`url=${encodeURIComponent(escapedArg)} path=${pathArg}\n`)
  // Overflow tail beyond PROCESS_OUTPUT_LIMIT_BYTES with sentinel near truncation boundary.
  stdout.write('z'.repeat(PROCESS_OUTPUT_LIMIT_BYTES) + ` tail-${sentinel}\n`)
  // Partial prefix right at EOF drain.
  stdout.write('eof opaque-arg')
  stdout.end()

  stderr.write('err opaque-a')
  // Fire timed release while sentinel is split across chunks.
  for (const runTimer of scheduled.splice(0)) runTimer()
  stderr.write('rg-88412 done\n')
  stderr.end()

  await nextTurn()
  await capture.settled()

  const combinedStdout = emitted
    .filter((event) => event.channel === 'stdout')
    .map((event) => event.text)
    .join('')
  const combinedStderr = emitted
    .filter((event) => event.channel === 'stderr')
    .map((event) => event.text)
    .join('')
  const tail = capture.tail()

  // Assert
  for (const leaked of [
    sentinel,
    'opaque-arg',
    'secret-input-99',
    escapedArg,
    encodeURIComponent(escapedArg),
  ]) {
    assert.equal(
      combinedStdout.includes(leaked),
      false,
      `stdout leaked ${leaked}`,
    )
    assert.equal(
      combinedStderr.includes(leaked),
      false,
      `stderr leaked ${leaked}`,
    )
    assert.equal(tail.includes(leaked), false, `tail leaked ${leaked}`)
  }
  assert.ok(combinedStdout.includes('chunk1 [masked]'))
  // Timed release masks the partial prefix (`opaque-a`) and `continueSecretForms` masks the arriving suffix (`rg-88412`) without leaking any character.
  assert.ok(combinedStderr.includes('err [masked][masked] done'))
  assert.ok(tail.includes('tail-[masked]'))
})

// protects=a secret argument reads `[masked]` wherever Codebook shows or keeps the run, and an ordinary one, often what the learner asks about, reads plainly in the same values, output and replay; fails_when=the value of a secret flag leaks into one of them, or a plain word is hidden
test('OwnedNodeScriptRun masks a secret argument in nested debugger locals, facts, view, events, errors, and saved v3 history, and keeps an ordinary one readable', async (t) => {
  // Arrange — Part 1: full run with sentinel arg in nested debugger variables, stdout, heldPause, events, and saved v3 history.
  const { learningDirectory, repository } = await openServerRepository(t)
  const store = openV3ScriptStore(
    learningDirectory,
    repository.scriptHistories.workspaceKey,
  )
  const sentinel = 'nested-sentinel-77401'
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const configuration = scriptConfig({
    args: ['--token', sentinel, 'gret'],
  })
  const order: string[] = []
  const events: Array<{ type: string; detail: unknown }> = []
  const clock = createManualClock()
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = {
    output: '',
  }
  const baseServer = fakeServer(order, {}, state)
  const exitEvent = defer<{
    exitCode: number | null
    signal: NodeJS.Signals | null
  }>()
  const fakeProcess = Object.assign(baseServer, {
    exitedEvent: () => state.exit,
    whenExitEvent: () => exitEvent.promise,
  })
  let emitOutput: (text: string) => void = () => undefined
  let debugInstance: FakeNodeServerDebugger | undefined
  let writer: Awaited<ReturnType<typeof store.start>> | undefined
  let sink: NodeScriptHistorySinkImpl | undefined

  const snapshotWithNestedLocals: ReplayDebugSnapshot = {
    version: 1,
    frames: [
      {
        name: `handle(${sentinel})`,
        line: 3,
        column: 1,
        source: {
          name: 'scripts/check.mts',
          text: HANDLER_SOURCE_TEXT,
          hash: SOURCE_HASH,
          line: 3,
        },
        scopes: [{ name: 'Local', variables: [0] }],
      },
    ],
    variables: [
      {
        name: 'cfg',
        value: `{ token: "${sentinel}" }`,
        type: 'Object',
        children: [1],
      },
      {
        name: 'nested',
        value: `inner:${sentinel}:gret`,
        type: 'string',
        children: [],
      },
    ],
    limitations: [`note:${sentinel}`],
  }

  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration,
    record: (type, detail) => events.push({ type, detail }),
    citedSources: [],
    runId,
    onConfirmed: async () => {
      writer = await store.start(
        buildNodeScriptHistoryHeader({
          workspaceKey: repository.scriptHistories.workspaceKey,
          instanceId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 17, 15, 0, 0),
          packageRoot: '.',
          entry: configuration.entry,
          loader: configuration.loader,
          declaredStops: [{ path: 'scripts/check.mts', line: 3 }],
          sourceHashes: [{ path: 'scripts/check.mts', hash: SOURCE_HASH }],
          repositoryRevision: { revision: 'abc1234', dirty: false },
          argCount: configuration.args?.length,
        }),
      )
      sink = new NodeScriptHistorySinkImpl({
        writer,
        sanitize: createCliArgSanitizer(
          (text) => text,
          configuration.args ?? [],
        ),
        hidePathRoots: (text) => text,
      })
      return sink
    },
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        const created = new FakeNodeServerDebugger(input, order, {
          capture: () => ({
            path: 'scripts/check.mts',
            line: 3,
            sourceHash: SOURCE_HASH,
            frameName: `handle(${sentinel})`,
            facts: [
              { path: 'payload', mode: 'value', display: `got ${sentinel}` },
            ],
            unavailable: [],
            snapshot: snapshotWithNestedLocals,
          }),
        })
        debugInstance = created
        return created
      },
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${WORKSPACE}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [{ path: 'payload', mode: 'value', required: true }],
        },
      ],
      confirmRun: async () => true,
      launch: async (launchRequest, _record, onOutput) => {
        // Confirm pre-spawn knownValues was attached before launch.
        assert.ok(launchRequest.knownValues)
        assert.deepEqual(launchRequest.scriptArgs, configuration.args)
        emitOutput = (text): void => {
          state.output += text
          void onOutput?.({
            sequence: 1,
            elapsedMs: 5,
            channel: 'stdout',
            text,
          })
        }
        return fakeProcess
      },
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act
  await run.prepare()
  emitOutput(`echo ${sentinel} and gret\n`)
  debugInstance!.hit(0)
  await settle()
  const pausedView = run.view()
  assert.ok(pausedView.pause)
  await run.continue(pausedView.pause)
  state.exit = { exitCode: 0, signal: null }
  exitEvent.resolve(state.exit)
  baseServer.exitNow(state.exit)
  const endedView = await waitForScriptEnd(
    run,
    'script run view.end after natural exit',
  )
  sink!.flush()
  await writer!.seal()

  const folder = join(learningDirectory, NODE_SCRIPT_HISTORY_DIRECTORY, studyId)
  const headerDisk = await readFile(join(folder, 'header.json'), 'utf8')
  const eventsDisk = await readFile(join(folder, 'events.jsonl'), 'utf8')
  const reopened = await store.read(studyId)
  const serializedReopened = JSON.stringify(reopened)
  const serializedView = JSON.stringify({ pausedView, endedView })
  const serializedEvents = JSON.stringify(events)

  // Assert — zero sentinel anywhere across view, events, header, events.jsonl, or reopened history.
  for (const secret of [sentinel]) {
    assert.equal(
      serializedView.includes(secret),
      false,
      `view leaked ${secret}`,
    )
    assert.equal(
      serializedEvents.includes(secret),
      false,
      `events leaked ${secret}`,
    )
    assert.equal(headerDisk.includes(secret), false, `header leaked ${secret}`)
    assert.equal(
      eventsDisk.includes(secret),
      false,
      `events.jsonl leaked ${secret}`,
    )
    assert.equal(
      serializedReopened.includes(secret),
      false,
      `reopened history leaked ${secret}`,
    )
  }
  const parsedHeader = JSON.parse(headerDisk) as {
    formatVersion: number
    argCount?: number
  }
  assert.equal(parsedHeader.formatVersion, 3)
  assert.equal(parsedHeader.argCount, 3)
  assert.equal(headerDisk.includes('"args"'), false)
  assert.equal(
    pausedView.captures[0]?.snapshot?.variables[1]?.value,
    'inner:[masked]:gret',
  )
  assert.equal(pausedView.captures[0]?.facts['value:payload'], 'got [masked]')
  assert.equal(
    endedView.end?.output.tail.includes('echo [masked] and gret'),
    true,
  )
  assert.equal(serializedReopened.includes('inner:[masked]:gret'), true)
  assert.equal(serializedReopened.includes('echo [masked] and gret'), true)

  // Assert — legacy v1 reader neither lists nor deletes the v3 history.
  const olderStore = new NodeHistoryStore(
    {
      ...nodeScriptStorageDescriptor,
      parseHeader: (value) => legacyNodeScriptHistoryHeaderSchema.parse(value),
    },
    learningDirectory,
    repository.scriptHistories.workspaceKey,
  )
  assert.deepEqual(await olderStore.list(), [])
  assert.equal(existsSync(folder), true)
})

test('1-char CLI arg masks runtime values without corrupting verified source path or sealed source text', async () => {
  // Arrange
  const longPath = `scripts/${'x'.repeat(60)}.mts`
  const order: string[] = []
  const clock = createManualClock()
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = {
    output: '',
  }
  const baseServer = fakeServer(order, {}, state)
  let debugInstance: FakeNodeServerDebugger | undefined
  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({
      entry: longPath,
      args: ['--token', 'x'],
      source: { path: longPath, hash: SOURCE_HASH, line: 3, column: 1 },
    }),
    record: () => undefined,
    citedSources: [],
    runId: 'one-char-arg-run',
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        const created = new FakeNodeServerDebugger(input, order, {
          capture: () => ({
            path: longPath,
            line: 3,
            sourceHash: SOURCE_HASH,
            facts: [{ path: 'payload', mode: 'value', display: '"x"' }],
            unavailable: [],
            snapshot: {
              version: 1,
              frames: [
                {
                  name: 'main',
                  line: 3,
                  column: 1,
                  source: {
                    name: longPath,
                    text: HANDLER_SOURCE_TEXT,
                    hash: SOURCE_HASH,
                    line: 3,
                  },
                  scopes: [{ name: 'Local', variables: [0] }],
                },
              ],
              variables: [
                { name: 'arg', value: '"x"', type: 'string', children: [] },
              ],
              limitations: [],
            },
          }),
        })
        debugInstance = created
        return created
      },
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/${longPath}`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: longPath,
          file: `${WORKSPACE}/${longPath}`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [{ path: 'payload', mode: 'value', required: true }],
        },
      ],
      confirmRun: async () => true,
      launch: async () => baseServer,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act
  await run.prepare()
  debugInstance!.hit(0)
  await settle()
  const capture = run.view().captures[0]

  // Assert
  assert.equal(capture?.path, longPath)
  assert.equal(capture?.snapshot?.frames[0]?.source?.name, longPath)
  assert.equal(capture?.snapshot?.frames[0]?.source?.text, HANDLER_SOURCE_TEXT)
  assert.equal(capture?.facts['value:payload'], '"[masked]"')
  assert.equal(capture?.snapshot?.variables[0]?.value, '"[masked]"')

  // Cleanup
  await run.stop()
})

test('pre-release crash error masks sentinel CLI arguments in prepare rejection and view runFailure', async () => {
  // Arrange
  const sentinel = 'crash-arg-66102'
  const order: string[] = []
  const clock = createManualClock()
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = {
    output: `Error: invalid input ${sentinel}\n`,
  }
  const inspectorEntered = defer<void>()
  const baseServer = fakeServer(
    order,
    {
      inspectorEndpoint: (signal) => {
        inspectorEntered.resolve()
        if (signal?.aborted)
          return Promise.reject(new Error('inspector aborted'))
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new Error('inspector aborted')),
            { once: true },
          )
        })
      },
    },
    state,
  )
  const exitEvent = defer<{
    exitCode: number | null
    signal: NodeJS.Signals | null
  }>()
  const fakeProcess = Object.assign(baseServer, {
    exitedEvent: () => state.exit,
    whenExitEvent: () => exitEvent.promise,
  })
  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({ args: ['--token', sentinel] }),
    record: () => undefined,
    citedSources: [],
    runId: 'crash-mask-run',
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => new FakeNodeServerDebugger(input, order, {}),
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${WORKSPACE}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [],
        },
      ],
      confirmRun: async () => true,
      launch: async () => fakeProcess,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act
  const preparing = run.prepare().catch((error: unknown) => error)
  await inspectorEntered.promise
  state.exit = { exitCode: 1, signal: null }
  exitEvent.resolve(state.exit)
  baseServer.exitNow(state.exit)
  const failure = await preparing

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.message.includes(sentinel), false)
  assert.equal(failure.message.includes('[masked]'), true)
  assert.equal(run.view().runFailure?.message.includes(sentinel), false)
})

test('confirmEverySignalAfterNaturalExit and killFirstUnlessReleased hold across immediate exit, cancel during attach, cwd drift, and surviving helper', async () => {
  // Arrange 1: immediate exit with replaced PGID (cwd drift / new process took the leader pid) -> must withhold signal and report groupNotSignalled: 'replaced'.
  const replacedSignals: Array<[number, string]> = []
  const replaced = createScriptHarness({ groupGone: false, processGone: false })
  replaced.dependencies.signalGroup = (group, signal): void => {
    replacedSignals.push([group, signal])
  }
  let startReads = 0
  replaced.dependencies.readProcessStart = async () =>
    startReads++ === 0 ? 'start-original' : 'start-other-process'
  replaced.dependencies.readProcessCwd = async () => '/some/other/cwd'
  const baseClose = replaced.process.close.bind(replaced.process)
  let confirmVerdict: string | undefined
  replaced.process.close = async (detach, closeOptions = {}) => {
    // Mirror `launchNodeServer`'s retried close: confirm group identity before signalling.
    if (closeOptions.retried)
      confirmVerdict = await closeOptions.confirmGroup?.()
    return baseClose(detach, closeOptions)
  }
  await replaced.run.prepare()

  // Act 1
  replaced.exits({ exitCode: 0, signal: null }, true)
  const replacedEnd = await waitForScriptEnd(
    replaced,
    'replaced-group script run view.end',
  )

  // Assert 1
  assert.deepEqual(replacedSignals, [])
  assert.equal(replaced.process.closeOptions[0]?.retried, true)
  assert.equal(confirmVerdict, 'gone')
  assert.equal(replacedEnd.end?.groupNotSignalled, 'replaced')
  assert.ok(
    replaced.events.some(
      (event) =>
        event.type === 'node-server.group-not-signalled' &&
        Reflect.get(event.detail as object, 'reason') === 'replaced',
    ),
  )

  // Arrange 2: cancel/stop during attach/arm (before release) -> killFirstUnlessReleased sends SIGKILL before detach.
  const duringAttach = createScriptHarness({ armHangsUntilAborted: true })
  const preparing = duringAttach.run.prepare().catch(() => undefined)
  await settle()

  // Act 2
  await duringAttach.run.stop()
  await preparing

  // Assert 2
  assert.equal(
    duringAttach.signals.some(([, signal]) => signal === 'SIGKILL'),
    true,
  )
  const killIndex = duringAttach.order.indexOf('signal:SIGKILL')
  const releaseIndex = duringAttach.order.indexOf('debugger.release')
  assert.ok(killIndex >= 0 && releaseIndex >= 0 && killIndex < releaseIndex)

  // Arrange 3: surviving helper holds pipes open after leader exits -> exit event settles at settle bound and confirms group before signalling.
  let helperStartReads = 0
  const helper = createScriptHarness({ groupGone: false, processGone: true })
  helper.dependencies.readProcessStart = async () =>
    helperStartReads++ === 0 ? 'start-leader' : undefined
  helper.dependencies.readProcessCwd = async () => undefined
  await helper.run.prepare()

  // Act 3 — let exit notification register the exit-settle timer while pipes stay open, then advance the settle deadline and assert view.end settles BEFORE closePipes().
  helper.exits({ exitCode: 0, signal: null }, false)
  await settle()
  helper.clock.advance(2_000)
  await settle()
  const helperEnd = await waitForScriptEnd(
    helper,
    'helper-open-pipes script run view.end before closePipes',
  )
  helper.closePipes({ exitCode: 0, signal: null })

  // Assert 3
  assert.equal(helperEnd.state, 'ended')
  assert.equal(helperEnd.end?.kind, 'exited')
  assert.equal(helperEnd.end?.exitCode, 0)
})

test('nodeScriptHistoryHeaderFormatOf and nodeScriptHeaderSupportsLibrary handle v1, v2, v3, and v3+library', () => {
  // Arrange
  const library = { package: '@acme/pkg', packageRoot: 'packages/pkg' }
  const draftBase = buildNodeScriptHistoryHeader({
    workspaceKey: 'a'.repeat(64),
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.UTC(2026, 11, 17),
    packageRoot: '.',
    entry: 'scripts/run.mts',
    loader: 'node',
    declaredStops: [{ path: 'scripts/run.mts', line: 3 }],
    sourceHashes: [{ path: 'scripts/run.mts', hash: SOURCE_HASH }],
    repositoryRevision: { revision: 'abc1234', dirty: false },
  })

  const draftZeroArgs = buildNodeScriptHistoryHeader({
    workspaceKey: 'a'.repeat(64),
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAtMs: Date.UTC(2026, 11, 17),
    packageRoot: '.',
    entry: 'scripts/run.mts',
    loader: 'node',
    declaredStops: [{ path: 'scripts/run.mts', line: 3 }],
    sourceHashes: [{ path: 'scripts/run.mts', hash: SOURCE_HASH }],
    repositoryRevision: { revision: 'abc1234', dirty: false },
    argCount: 0,
  })

  // Act / Assert
  assert.equal('argCount' in draftZeroArgs, false)
  assert.equal(nodeScriptHistoryHeaderFormatOf(draftBase), 1)
  assert.equal(nodeScriptHistoryHeaderFormatOf(draftZeroArgs), 1)
  assert.equal(
    nodeScriptHistoryHeaderFormatOf({ ...draftBase, argCount: 0 }),
    1,
  )
  assert.equal(
    nodeScriptHistoryHeaderFormatOf({ ...draftBase, argCount: 0, library }),
    2,
  )
  assert.equal(nodeScriptHistoryHeaderFormatOf({ ...draftBase, library }), 2)
  assert.equal(
    nodeScriptHistoryHeaderFormatOf({ ...draftBase, argCount: 2 }),
    3,
  )
  assert.equal(
    nodeScriptHistoryHeaderFormatOf({ ...draftBase, argCount: 2, library }),
    3,
  )
  assert.equal(nodeScriptHeaderSupportsLibrary({ formatVersion: 1 }), false)
  assert.equal(nodeScriptHeaderSupportsLibrary({ formatVersion: 2 }), true)
  assert.equal(nodeScriptHeaderSupportsLibrary({ formatVersion: 3 }), false)
  assert.equal(
    nodeScriptHeaderSupportsLibrary({ formatVersion: 3, library }),
    true,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...draftBase,
      formatVersion: 3,
      argCount: 0,
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...draftBase,
      formatVersion: 3,
      argCount: -1,
    }).success,
    false,
  )
  assert.equal(
    nodeScriptHistoryHeaderSchema.safeParse({
      ...draftBase,
      formatVersion: 3,
      argCount: 33,
    }).success,
    false,
  )
})

test('1-char CLI args preserve pre-spawn refusal text, post-spawn StudyError protocol details, continue/stop masking, and structured journal event fields', async () => {
  // Arrange 1: a secret argument `n` + modal Cancel -> pre-spawn `SCRIPT_NOT_CONFIRMED` stays completely unmangled.
  const declinedBase = createScriptHarness({ confirm: 'no' })
  const declinedRun = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({ args: ['--token', 'n'] }),
    record: () => undefined,
    citedSources: [],
    runId: 'one-char-cancel-run',
    traceUri: 'codebook://runs/one-char-cancel-run/events',
    dependencies: declinedBase.dependencies,
  })

  // Act 1
  const cancelFailure = await declinedRun
    .prepare()
    .catch((error: unknown) => error)

  // Assert 1
  assert.ok(cancelFailure instanceof StudyError)
  assert.equal(cancelFailure.code, 'SCRIPT_NOT_CONFIRMED')
  assert.equal(
    cancelFailure.message,
    'The learner did not confirm running the script, so nothing was run.',
  )
  assert.deepEqual(cancelFailure.details, {
    sideEffects: 'none',
    confirmation: 'declined',
  })

  // Arrange 2: a secret argument `n` + post-spawn crash -> protocol keys (`sideEffects`, `trace`) stay intact even though they contain `"n"`.
  const crashClock = createManualClock()
  const crashOrder: string[] = []
  const crashState: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = {
    output: 'crash with n',
  }
  const crashBase = fakeServer(
    crashOrder,
    { armHangsUntilAborted: true },
    crashState,
  )
  const crashExitEvent = defer<{
    exitCode: number | null
    signal: NodeJS.Signals | null
  }>()
  const crashProcess = Object.assign(crashBase, {
    exitedEvent: () => crashState.exit,
    whenExitEvent: () => crashExitEvent.promise,
  })
  const crashRun = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({ args: ['--token', 'n'] }),
    record: () => undefined,
    citedSources: [],
    runId: 'one-char-crash-run',
    traceUri: 'codebook://runs/one-char-crash-run/events',
    dependencies: {
      clock: {
        now: () => crashClock.now(),
        set: (callback, delayMs) => {
          const id = crashClock.setTimeout(callback, delayMs)
          return (): void => crashClock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) =>
        new FakeNodeServerDebugger(input, crashOrder, {
          armHangsUntilAborted: true,
        }),
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${WORKSPACE}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [],
        },
      ],
      confirmRun: async () => true,
      launch: async () => crashProcess,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act 2
  const crashPreparing = crashRun.prepare().catch((error: unknown) => error)
  await settle()
  crashState.exit = { exitCode: 1, signal: null }
  crashExitEvent.resolve(crashState.exit)
  crashBase.exitNow(crashState.exit)
  const crashFailure = await crashPreparing

  // Assert 2
  assert.ok(crashFailure instanceof StudyError)
  assert.equal(crashFailure.details?.sideEffects, 'unknown')
  assert.equal(
    crashFailure.details?.trace,
    'codebook://runs/one-char-crash-run/events',
  )
  assert.equal(crashRun.view().runFailure?.details?.sideEffects, 'unknown')
  assert.equal(
    crashRun.view().runFailure?.details?.trace,
    'codebook://runs/one-char-crash-run/events',
  )

  // Arrange 3: secret arguments `o` and `sentinel-stop-44109` -> `node-server.started` & `node-server.output` & `node-server.learner-paused` keep structured protocol fields intact, while free-text `text` / `reason` / `cause` and post-spawn `continue()` / `stop()` `StudyError`s mask the sentinel.
  const sentinel = 'sentinel-stop-44109'
  const eventLog: Array<{ type: string; detail: unknown }> = []
  const clock3 = createManualClock()
  const order3: string[] = []
  const state3: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = {
    output: '',
  }
  const server3 = fakeServer(order3, {}, state3)
  let debug3: FakeNodeServerDebugger | undefined
  let emitOut3: (text: string, channel: 'stdout' | 'stderr') => void = () =>
    undefined
  const run3 = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration: scriptConfig({
      args: ['--token', 'o', '--password', sentinel],
    }),
    record: (type, detail) => eventLog.push({ type, detail }),
    citedSources: [],
    runId: 'one-char-events-run',
    dependencies: {
      clock: {
        now: () => clock3.now(),
        set: (callback, delayMs) => {
          const id = clock3.setTimeout(callback, delayMs)
          return (): void => clock3.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        debug3 = new FakeNodeServerDebugger(input, order3, {
          resumeFails: new Error(`continue leaked ${sentinel}`),
        })
        return debug3
      },
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${WORKSPACE}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [],
        },
      ],
      confirmRun: async () => true,
      launch: async (_req, record, onOutput) => {
        record('node-server.started', {
          pid: 4242,
          cwd: '<workspace>',
          loader: 'node',
          args: ['<entry>'],
          nodeVersion: '24.23.0',
          scriptArgCount: 4,
        })
        emitOut3 = (text, channel) =>
          void onOutput?.({ sequence: 1, elapsedMs: 5, channel, text })
        return Object.assign(server3, {
          close: async () => {
            throw new Error(`stop leaked ${sentinel}`)
          },
        })
      },
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act 3
  await run3.prepare()
  emitOut3(`payload ${sentinel}\n`, 'stdout')
  debug3!.hit(0)
  await settle()
  const pause = run3.view().pause
  assert.ok(pause)
  const continueFailure = await run3
    .continue(pause)
    .catch((error: unknown) => error)
  debug3!.learnerPause(`pause reason ${sentinel}`)
  await settle()
  const stopFailure = await run3.stop().catch((error: unknown) => error)

  const startedEvent = eventLog.find(
    (entry) => entry.type === 'node-server.started',
  )
  const outputEvent = eventLog.find(
    (entry) => entry.type === 'node-server.output',
  )
  const learnerPauseEvent = eventLog.find(
    (entry) => entry.type === 'node-server.learner-paused',
  )

  // Assert 3 — structured protocol fields stay verbatim despite 1-char arg `"o"`.
  assert.equal(Reflect.get(startedEvent?.detail as object, 'loader'), 'node')
  assert.equal(
    Reflect.get(startedEvent?.detail as object, 'cwd'),
    '<workspace>',
  )
  assert.equal(Reflect.get(outputEvent?.detail as object, 'channel'), 'stdout')
  assert.equal(
    String(Reflect.get(outputEvent?.detail as object, 'text')).includes(
      sentinel,
    ),
    false,
  )
  assert.equal(
    Reflect.get(learnerPauseEvent?.detail as object, 'kind'),
    'learner',
  )
  assert.equal(
    Reflect.get(learnerPauseEvent?.detail as object, 'path'),
    'src/other.ts',
  )
  assert.equal(
    String(Reflect.get(learnerPauseEvent?.detail as object, 'reason')).includes(
      sentinel,
    ),
    false,
  )
  // Post-spawn `continue()` and `stop()` `StudyError`s mask sentinel arg values.
  assert.ok(continueFailure instanceof StudyError)
  assert.equal(continueFailure.message.includes(sentinel), false)
  assert.equal(continueFailure.message.includes('[masked]'), true)
  assert.ok(stopFailure instanceof StudyError)
  assert.equal(stopFailure.message.includes(sentinel), false)
  assert.equal(stopFailure.message.includes('[masked]'), true)
})

test('nodeScriptProfile and nodeScriptHelp document native Node 24 TS, bounded args, non-erasable syntax, and live process.argv honestly', () => {
  // Arrange / Act
  const profile = describeNodeScriptProfile({ ready: true, missing: [] })
  const helpText = JSON.stringify(nodeScriptHelp())

  // Assert
  assert.deepEqual(profile.limits.args, {
    maxCount: 32,
    maxArgChars: 1_024,
    maxTotalBytes: 8_192,
  })
  assert.ok(profile.prerequisites.repositoryChecks.includes('loader: "node"'))
  for (const phrase of [
    'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
    'extensionless ESM',
    'args-preview-too-long',
    'process.argv',
    'header format version 3',
    'argCount',
    'shell: false',
  ])
    assert.ok(helpText.includes(phrase), `missing help phrase: ${phrase}`)
})

test('startNodeScriptHistory passes hidePathRoots and preserves frame.source.name, library metadata, and fact/unavailable keys under short CLI args', async (t) => {
  // Arrange
  const { repository } = await openServerRepository(t)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const begun = await startNodeScriptHistory({
    repository,
    workspace: WORKSPACE,
    args: ['--token', 's', '--token', '1', '--token', 'v'],
    hideRoots: (text) => text.replaceAll('/private/root', '<workspace>'),
    describeCause: String,
    startBoundMs: HISTORY_TEST_START_BOUND_MS,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 17, 16, 0, 0),
      packageRoot: '.',
      entry: 'scripts/verify.mts',
      loader: 'node',
      declaredStops: [{ path: 'scripts/verify.mts', line: 3 }],
      sourceHashes: [{ path: 'scripts/verify.mts', hash: SOURCE_HASH }],
      library: { package: '@acme/lib-1', packageRoot: 'packages/lib' },
      argCount: 6,
    },
  })
  assert.ok('recorder' in begun)

  // Act
  begun.recorder.sink.libraryPrepared(5, {
    package: '@acme/lib-1',
    version: '1.2.3',
    packageRoot: '/private/root/packages/lib',
    revision: 'abc1234567890',
    dirty: false,
    packageManager: 'pnpm',
    buildMs: 100,
    packMs: 50,
    tarballSha256: sha256('tarball'),
    installedVersion: '1.0.0',
  })
  begun.recorder.sink.stop(10, { declaredStopIndex: 0 }, 1, {
    path: 'scripts/verify.mts',
    line: 3,
    sourceHash: SOURCE_HASH,
    frameName: 'verify',
    facts: [{ path: 'status', mode: 'value', display: 's=1 v' }],
    unavailable: ['value:result'],
    snapshot: {
      version: 1,
      frames: [
        {
          name: 'verify',
          line: 3,
          column: 1,
          source: {
            name: 'scripts/verify.mts',
            text: HANDLER_SOURCE_TEXT,
            hash: SOURCE_HASH,
            line: 3,
          },
          scopes: [{ name: 'Local', variables: [] }],
        },
      ],
      variables: [],
      limitations: [],
    },
  })
  begun.recorder.sink.libraryObserved(15, {
    loaded: true,
    loadCount: 1,
    otherCopyLoaded: true,
    otherCopyPath: '/private/root/node_modules/lib-1/index.js',
    observation: 'complete',
  })
  begun.recorder.sink.end(20, {
    kind: 'exited',
    exitCode: 0,
    stopsReached: [0],
    stopsNeverReached: [],
  })
  await begun.recorder.seal(undefined, 10_000)

  const history = await repository.scriptHistories.read(studyId)
  const prepared = history.entries.find(
    (entry) => entry.type === 'library.prepared',
  )
  const observed = history.entries.find(
    (entry) => entry.type === 'library.observed',
  )
  const stop = history.entries.find((entry) => entry.type === 'stop')

  // Assert
  assert.ok(prepared && prepared.type === 'library.prepared')
  assert.equal(prepared.package, '@acme/lib-1')
  assert.equal(prepared.version, '1.2.3')
  assert.equal(prepared.packageRoot, '<workspace>/packages/lib')
  assert.equal(prepared.revision, 'abc1234567890')
  assert.equal(prepared.installedVersion, '1.0.0')

  assert.ok(observed && observed.type === 'library.observed')
  assert.equal(
    observed.otherCopyPath,
    '<work[masked]pace>/node_module[masked]/lib-[masked]/index.j[masked]',
  )

  assert.ok(stop && stop.type === 'stop')
  assert.equal(
    stop.debuggerSnapshot.frames[0]?.source?.name,
    'scripts/verify.mts',
  )
  assert.deepEqual(stop.facts, { 'value:status': '[masked]=[masked] [masked]' })
  assert.deepEqual(stop.unavailable, [
    {
      path: 'value:result',
      reason: 'The debugger could not read this required value at the stop.',
    },
  ])
})

test('short CLI args matching truncation marker keep every replay snapshot field within 4096 chars without re-introducing secrets in view or events.jsonl', async (t) => {
  // Arrange
  const { repository } = await openServerRepository(t)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const truncatedOf = (fill: string): string =>
    fill.repeat(
      REPLAY_DEBUG_TEXT_LIMIT_CHARS - REPLAY_DEBUG_TRUNCATION_MARKER.length,
    ) + REPLAY_DEBUG_TRUNCATION_MARKER
  // 4,096 chars without 'a'/'t'/'cat', carrying `{ cookie: 'x' }` at the start so `maskSavedDebugSnapshot` expands `'x'` -> `[masked]` past 4,096 and re-cuts with `'… [truncated]'`.
  const expandableCredentialValue = `{ cookie: 'x', msg: '${'z'.repeat(4_072)}' }`
  assert.equal(expandableCredentialValue.length, REPLAY_DEBUG_TEXT_LIMIT_CHARS)

  const longSnapshot: ReplayDebugSnapshot = {
    version: 1,
    frames: [
      {
        name: truncatedOf('x'),
        line: 3,
        column: 1,
        source: {
          name: 'scripts/check.mts',
          text: HANDLER_SOURCE_TEXT,
          hash: SOURCE_HASH,
          line: 3,
        },
        sourceUnavailable: truncatedOf('u'),
        recordedLocation: {
          name: truncatedOf('r'),
          path: truncatedOf('p'),
        },
        unavailable: truncatedOf('f'),
        scopes: [
          {
            name: truncatedOf('n'),
            unavailable: truncatedOf('s'),
            variables: [0, 1],
          },
        ],
      },
    ],
    variables: [
      {
        name: truncatedOf('k'),
        value: expandableCredentialValue,
        type: truncatedOf('b'),
        unavailable: truncatedOf('w'),
        children: [],
      },
      {
        name: 'plain',
        value: truncatedOf('q'),
        type: 'string',
        children: [],
      },
    ],
    limitations: [truncatedOf('l')],
  }

  const configuration = scriptConfig({
    args: ['--token', 'a', '--token', 't', '--token', 'cat'],
  })
  const order: string[] = []
  const clock = createManualClock()
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = { output: '' }
  const baseServer = fakeServer(order, {}, state)
  const exitEvent = defer<{
    exitCode: number | null
    signal: NodeJS.Signals | null
  }>()
  const fakeProcess = Object.assign(baseServer, {
    exitedEvent: () => state.exit,
    whenExitEvent: () => exitEvent.promise,
  })
  let debugInstance: FakeNodeServerDebugger | undefined
  let onFaultCalls = 0
  let onAppendFailedCalls = 0
  let recorder:
    | Extract<
        Awaited<ReturnType<typeof startNodeScriptHistory>>,
        { recorder: unknown }
      >['recorder']
    | undefined

  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration,
    record: () => undefined,
    citedSources: [],
    runId,
    onConfirmed: async () => {
      const begun = await startNodeScriptHistory({
        repository,
        workspace: WORKSPACE,
        args: configuration.args,
        hideRoots: (text) => text,
        describeCause: String,
        startBoundMs: HISTORY_TEST_START_BOUND_MS,
        onFault: () => {
          onFaultCalls += 1
        },
        onAppendFailed: () => {
          onAppendFailedCalls += 1
        },
        run: {
          instanceId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 17, 16, 10, 0),
          packageRoot: '.',
          entry: configuration.entry,
          loader: configuration.loader,
          declaredStops: [{ path: 'scripts/check.mts', line: 3 }],
          sourceHashes: [{ path: 'scripts/check.mts', hash: SOURCE_HASH }],
          argCount: configuration.args?.length,
        },
      })
      assert.ok('recorder' in begun)
      recorder = begun.recorder
      return begun.recorder.sink
    },
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        debugInstance = new FakeNodeServerDebugger(input, order, {
          capture: () => ({
            path: 'scripts/check.mts',
            line: 3,
            sourceHash: SOURCE_HASH,
            facts: [{ path: 'payload', mode: 'value', display: 'cat' }],
            unavailable: [],
            snapshot: longSnapshot,
          }),
        })
        return debugInstance
      },
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${WORKSPACE}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [{ path: 'payload', mode: 'value', required: true }],
        },
      ],
      confirmRun: async () => true,
      launch: async () => fakeProcess,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act
  await run.prepare()
  debugInstance!.hit(0)
  await settle()
  const liveSnapshot = run.view().captures[0]?.snapshot
  assert.ok(liveSnapshot)
  await run.continue(run.view().pause!)
  state.exit = { exitCode: 0, signal: null }
  exitEvent.resolve(state.exit)
  baseServer.exitNow(state.exit)
  await waitForScriptEnd(run, 'script run view.end before sealing history')
  assert.ok(recorder)
  await recorder.seal(undefined, 10_000)

  const history = await repository.scriptHistories.read(studyId)
  const summary = await repository.scriptHistories.summarize(studyId)
  const persistedStop = history.entries.find((entry) => entry.type === 'stop')

  // Assert — history sealed cleanly without ZodError writer failure, and every snapshot text field is bounded and free of re-introduced secrets.
  assert.equal(onFaultCalls, 0)
  assert.equal(onAppendFailedCalls, 0)
  assert.ok(summary)
  assert.equal(summary.verification, 'verified')
  assert.equal(
    summary.captureMissing.some(
      (reason) => reason.code === 'SCRIPT_HISTORY_APPEND_FAILED',
    ),
    false,
  )
  assert.ok(persistedStop && persistedStop.type === 'stop')
  assert.equal(
    persistedStop.debuggerSnapshot.variables[0]?.value.startsWith(
      '{ cookie: [masked], msg: ',
    ),
    true,
  )
  assert.equal(
    persistedStop.debuggerSnapshot.variables[0]?.value.endsWith('…'),
    true,
  )
  for (const [label, snapshot] of [
    ['live view snapshot', liveSnapshot],
    ['persisted events.jsonl snapshot', persistedStop.debuggerSnapshot],
  ] as const) {
    assert.doesNotThrow(
      () => replayDebugSnapshotSchema.parse(snapshot),
      `${label} failed replayDebugSnapshotSchema`,
    )
    const frame = snapshot.frames[0]!
    const scope = frame.scopes[0]!
    const textFields = [
      frame.name,
      frame.sourceUnavailable ?? '',
      frame.recordedLocation?.name ?? '',
      frame.recordedLocation?.path ?? '',
      frame.unavailable ?? '',
      scope.name,
      scope.unavailable ?? '',
      ...snapshot.variables.flatMap((variable) => [
        variable.name,
        variable.value,
        variable.type ?? '',
        variable.unavailable ?? '',
      ]),
      ...snapshot.limitations,
    ]
    for (const field of textFields) {
      assert.ok(
        field.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS,
        `${label} field overflowed 4096 chars: ${field.length}`,
      )
      assert.equal(
        field.includes(REPLAY_DEBUG_TRUNCATION_MARKER),
        false,
        `${label} re-introduced truncation marker`,
      )
      assert.equal(
        field.includes('cat'),
        false,
        `${label} leaked short arg "cat"`,
      )
      const withoutMaskTokens = field.replaceAll('[masked]', '')
      assert.equal(
        withoutMaskTokens.includes('a') || withoutMaskTokens.includes('t'),
        false,
        `${label} leaked short arg "a" or "t"`,
      )
    }
  }
})

test('macOS /private/tmp symlink aliases of sensitive path CLI args are masked in events, StudyErrors, and heldPause', async () => {
  // Arrange — arg uses `/private/tmp/...` (stored as `/private/tmp/...` and `<workspace>/...`), while runtime errors and events report the macOS `/tmp/...` alias.
  const canonicalWorkspace = '/private/tmp/codebook-alias-repo'
  const canonicalArgPath = '/private/tmp/codebook-alias-repo/secret-tenant.json'
  const aliasEcho = '/tmp/codebook-alias-repo/secret-tenant.json'
  const events: Array<{ type: string; detail: unknown }> = []
  const clock = createManualClock()
  const order: string[] = []
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = { output: '' }
  const server = fakeServer(order, {}, state)
  let debugInstance: FakeNodeServerDebugger | undefined

  const run = createOwnedNodeScriptRun({
    workspace: canonicalWorkspace,
    privateRoots: {
      storage: [],
      workspace: canonicalWorkspace,
      home: '/private/tmp/codebook-home',
    },
    configuration: scriptConfig({ args: ['--api-key', canonicalArgPath] }),
    record: (type, detail) => events.push({ type, detail }),
    citedSources: [],
    runId: 'alias-mask-run',
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        debugInstance = new FakeNodeServerDebugger(input, order, {
          resumeFails: new StudyError(
            'RUNTIME_FAILED',
            `cannot resume ${aliasEcho}`,
            `cause at ${aliasEcho}`,
            undefined,
            undefined,
            { nested: { file: aliasEcho }, sideEffects: 'unknown' },
          ),
        })
        return debugInstance
      },
      resolveLaunch: async () => ({
        packageRoot: canonicalWorkspace,
        entry: `${canonicalWorkspace}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${canonicalWorkspace}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [],
        },
      ],
      confirmRun: async () => true,
      launch: async () => server,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act
  await run.prepare()
  debugInstance!.hit(0)
  await settle()
  const pause = run.view().pause
  assert.ok(pause)
  const continueError = await run
    .continue(pause)
    .catch((error: unknown) => error)
  debugInstance!.learnerPause(`paused near ${aliasEcho}`)
  await settle()
  const heldReason = run.view().heldPause?.reason ?? ''
  await run.stop()

  // Assert
  assert.ok(continueError instanceof StudyError)
  const serializedEvents = JSON.stringify(events)
  const serializedError = JSON.stringify({
    message: continueError.message,
    causeDetail: continueError.causeDetail,
    details: continueError.details,
  })
  for (const surface of [serializedEvents, serializedError, heldReason]) {
    assert.equal(surface.includes('secret-tenant.json'), false, surface)
    assert.equal(surface.includes('/tmp/codebook-alias-repo'), false, surface)
    assert.equal(surface.includes('[masked]'), true, surface)
  }
  assert.equal(continueError.details?.sideEffects, 'unknown')
})

test('formatCliArgsForModal and formatRustBinArgsForModal escape C1 and Unicode bidi controls as \\uXXXX while preserving normal Unicode', () => {
  // Arrange
  const bidiAndC1Args = [
    `safe\u{202E}evil`,
    `--name=pre\u{061C}\u{200E}\u{200F}\u{202A}\u{2066}\u{2069}post`,
    '--',
    `c1\u{0080}\u{0085}\u{009B}\u{009F}日本語`,
  ]
  const rawControlPattern =
    /[\u{80}-\u{9F}\u{61C}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u

  // Act
  const scriptPreview = formatCliArgsForModal(bidiAndC1Args, (text) => text, {
    errorCode: 'NODE_SCRIPT_SOURCE_REFUSED',
  })
  const rustPreview = formatRustBinArgsForModal(bidiAndC1Args, (text) => text)

  // Assert
  for (const preview of [scriptPreview, rustPreview]) {
    assert.equal(rawControlPattern.test(preview), false, preview)
    for (const escape of [
      '\\u202e',
      '\\u061c',
      '\\u200e',
      '\\u200f',
      '\\u202a',
      '\\u2066',
      '\\u2069',
      '\\u0080',
      '\\u0085',
      '\\u009b',
      '\\u009f',
    ])
      assert.ok(preview.includes(escape), `missing ${escape} in ${preview}`)
    assert.ok(preview.includes('日本語'))
  }
})

test('ERROR_RECOVERY.NODE_SCRIPT_SOURCE_REFUSED and nodeScriptHelp align on loader "node" for erasable TS and args-preview-too-long', () => {
  // Arrange / Act
  const help = nodeScriptHelp()
  const refused = ERROR_RECOVERY.NODE_SCRIPT_SOURCE_REFUSED

  // Assert
  assert.equal(help.codes[0]?.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(help.codes[0]?.recovery, refused)
  assert.ok(refused.includes('args-preview-too-long'))
  assert.ok(refused.includes('loader "node"'))
  assert.equal(
    refused.includes(
      "a TypeScript entry runs only through the repository's own tsx",
    ),
    false,
  )
  assert.equal(
    refused.includes(
      'A TypeScript entry declared with loader node is refused earlier as INVALID_CONFIGURATION',
    ),
    false,
  )
  assert.ok(help.walkthrough[0]?.includes('loader "node"'))
  assert.equal(Object.keys(help.samples).length, 5)
})

test('unavailable inspection metadata stays unmasked in live view and events.jsonl under 1-char CLI args', async (t) => {
  // Arrange
  const { repository } = await openServerRepository(t)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const configuration = scriptConfig({ args: ['--token', 'v', '--token', 'e'] })

  const order: string[] = []
  const clock = createManualClock()
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = { output: '' }
  const baseServer = fakeServer(order, {}, state)
  const exitEvent = defer<{
    exitCode: number | null
    signal: NodeJS.Signals | null
  }>()
  const fakeProcess = Object.assign(baseServer, {
    exitedEvent: () => state.exit,
    whenExitEvent: () => exitEvent.promise,
  })
  let debugInstance: FakeNodeServerDebugger | undefined
  let onFaultCalls = 0
  let onAppendFailedCalls = 0
  let recorder:
    | Extract<
        Awaited<ReturnType<typeof startNodeScriptHistory>>,
        { recorder: unknown }
      >['recorder']
    | undefined

  const run = createOwnedNodeScriptRun({
    workspace: WORKSPACE,
    configuration,
    record: () => undefined,
    citedSources: [],
    runId,
    onConfirmed: async () => {
      const begun = await startNodeScriptHistory({
        repository,
        workspace: WORKSPACE,
        args: configuration.args,
        hideRoots: (text) => text,
        describeCause: String,
        startBoundMs: HISTORY_TEST_START_BOUND_MS,
        onFault: () => {
          onFaultCalls += 1
        },
        onAppendFailed: () => {
          onAppendFailedCalls += 1
        },
        run: {
          instanceId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 17, 16, 20, 0),
          packageRoot: '.',
          entry: configuration.entry,
          loader: configuration.loader,
          declaredStops: [{ path: 'scripts/check.mts', line: 3 }],
          sourceHashes: [{ path: 'scripts/check.mts', hash: SOURCE_HASH }],
          argCount: configuration.args?.length,
        },
      })
      assert.ok('recorder' in begun)
      recorder = begun.recorder
      return begun.recorder.sink
    },
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        debugInstance = new FakeNodeServerDebugger(input, order, {
          capture: () => ({
            path: 'scripts/check.mts',
            line: 3,
            sourceHash: SOURCE_HASH,
            facts: [],
            unavailable: ['value:result'],
            snapshot: {
              version: 1,
              frames: [
                {
                  name: 'main',
                  line: 3,
                  column: 1,
                  source: {
                    name: 'scripts/check.mts',
                    text: HANDLER_SOURCE_TEXT,
                    hash: SOURCE_HASH,
                    line: 3,
                  },
                  scopes: [{ name: 'Local', variables: [] }],
                },
              ],
              variables: [],
              limitations: [],
            },
          }),
        })
        return debugInstance
      },
      resolveLaunch: async () => ({
        packageRoot: WORKSPACE,
        entry: `${WORKSPACE}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${WORKSPACE}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [{ path: 'result', mode: 'value', required: true }],
        },
      ],
      confirmRun: async () => true,
      launch: async () => fakeProcess,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  // Act
  await run.prepare()
  debugInstance!.hit(0)
  await settle()
  const liveUnavailable = run.view().captures[0]?.unavailable
  await run.continue(run.view().pause!)
  state.exit = { exitCode: 0, signal: null }
  exitEvent.resolve(state.exit)
  baseServer.exitNow(state.exit)
  await waitForScriptEnd(run, 'script run view.end before sealing history')
  assert.ok(recorder)
  await recorder.seal(undefined, 10_000)

  const history = await repository.scriptHistories.read(studyId)
  const persistedStop = history.entries.find((entry) => entry.type === 'stop')

  // Assert — zero sink faults and declared unavailable inspection metadata stays intact.
  assert.equal(onFaultCalls, 0)
  assert.equal(onAppendFailedCalls, 0)
  const expectedUnavailable = [
    {
      path: 'value:result',
      reason: 'The debugger could not read this required value at the stop.',
    },
  ]
  assert.deepEqual(liveUnavailable, expectedUnavailable)
  assert.ok(persistedStop && persistedStop.type === 'stop')
  assert.deepEqual(persistedStop.unavailable, expectedUnavailable)
})

/** Runs one confirmed node-script stop through {@link createOwnedNodeScriptRun} and durable `events.jsonl`, returning both live and persisted snapshots. */
async function runScriptStopAndReadHistory(options: {
  testContext: TestContext
  args: string[]
  workspace?: string
  privateRoots?: {
    storage: readonly string[]
    workspace: string
    home: string
  }
  hideRoots?: (text: string) => string
  buildSnapshot: (
    maskKnownText: ((text: string) => string) | undefined,
  ) => Promise<ReplayDebugSnapshot>
}): Promise<{
  liveSnapshot: ReplayDebugSnapshot
  persistedSnapshot: ReplayDebugSnapshot
  onFaultCalls: number
  onAppendFailedCalls: number
}> {
  const { repository } = await openServerRepository(options.testContext)
  const workspace = options.workspace ?? WORKSPACE
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const configuration = scriptConfig({ args: options.args })
  const order: string[] = []
  const clock = createManualClock()
  const state: {
    exit?: { exitCode: number | null; signal: NodeJS.Signals | null }
    output: string
  } = { output: '' }
  const baseServer = fakeServer(order, {}, state)
  const exitEvent = defer<{
    exitCode: number | null
    signal: NodeJS.Signals | null
  }>()
  const fakeProcess = Object.assign(baseServer, {
    exitedEvent: () => state.exit,
    whenExitEvent: () => exitEvent.promise,
  })
  let debugInstance: FakeNodeServerDebugger | undefined
  let onFaultCalls = 0
  let onAppendFailedCalls = 0
  let recorder:
    | Extract<
        Awaited<ReturnType<typeof startNodeScriptHistory>>,
        { recorder: unknown }
      >['recorder']
    | undefined

  const run = createOwnedNodeScriptRun({
    workspace,
    ...(options.privateRoots ? { privateRoots: options.privateRoots } : {}),
    configuration,
    record: () => undefined,
    citedSources: [],
    runId,
    onConfirmed: async () => {
      const begun = await startNodeScriptHistory({
        repository,
        workspace,
        ...(options.privateRoots ? { roots: options.privateRoots } : {}),
        args: configuration.args,
        hideRoots: options.hideRoots ?? ((text) => text),
        describeCause: String,
        startBoundMs: HISTORY_TEST_START_BOUND_MS,
        onFault: () => {
          onFaultCalls += 1
        },
        onAppendFailed: () => {
          onAppendFailedCalls += 1
        },
        run: {
          instanceId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 17, 16, 30, 0),
          packageRoot: '.',
          entry: configuration.entry,
          loader: configuration.loader,
          declaredStops: [{ path: 'scripts/check.mts', line: 3 }],
          sourceHashes: [{ path: 'scripts/check.mts', hash: SOURCE_HASH }],
          argCount: configuration.args?.length,
        },
      })
      assert.ok('recorder' in begun)
      recorder = begun.recorder
      return begun.recorder.sink
    },
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/bin/node', version: '24.23.0' },
      createDebugger: (input) => {
        const fakeDebugger = new FakeNodeServerDebugger(input, order, {})
        fakeDebugger.capture = async () => ({
          path: 'scripts/check.mts',
          line: 3,
          sourceHash: SOURCE_HASH,
          facts: [],
          unavailable: [],
          snapshot: await options.buildSnapshot(input.maskKnownText),
        })
        debugInstance = fakeDebugger
        return fakeDebugger
      },
      resolveLaunch: async () => ({
        packageRoot: workspace,
        entry: `${workspace}/scripts/check.mts`,
        loader: { kind: 'node' },
      }),
      resolveStops: async () => [
        {
          declaredStopIndex: 0,
          path: 'scripts/check.mts',
          file: `${workspace}/scripts/check.mts`,
          line: 3,
          column: 1,
          hash: SOURCE_HASH,
          inspections: [],
        },
      ],
      confirmRun: async () => true,
      launch: async () => fakeProcess,
      signalGroup: () => undefined,
      isGroupGone: () => true,
      isProcessGone: () => true,
      readProcessStart: async () => 'start-1',
      readProcessCwd: async () => undefined,
      readListeningPorts: async () => [],
      rememberProcess: async () => undefined,
      forgetProcess: async () => undefined,
    },
  })

  await run.prepare()
  debugInstance!.hit(0)
  await settle()
  const liveSnapshot = run.view().captures[0]?.snapshot
  assert.ok(liveSnapshot)
  await run.continue(run.view().pause!)
  state.exit = { exitCode: 0, signal: null }
  exitEvent.resolve(state.exit)
  baseServer.exitNow(state.exit)
  await waitForScriptEnd(run, 'script run view.end before sealing history')
  assert.ok(recorder)
  await recorder.seal(undefined, 10_000)

  const history = await repository.scriptHistories.read(studyId)
  const persistedStop = history.entries.find((entry) => entry.type === 'stop')
  assert.ok(persistedStop && persistedStop.type === 'stop')
  return {
    liveSnapshot,
    persistedSnapshot: persistedStop.debuggerSnapshot,
    onFaultCalls,
    onAppendFailedCalls,
  }
}

test('short CLI args (_, A, E, tok) do not bypass process.env alias collapse or secret-name masking in captureReplayDebugSnapshot, live view, or events.jsonl', async (testContext) => {
  // Arrange — each short arg collides with SCREAMING_SNAKE_CASE env keys or `accessToken` / `access_token` names.
  const leakedEnvSecrets = [
    'AWS_ACCOUNT_ID',
    'acct-demo-42',
    'SSH_AUTH_SOCK',
    'com.apple.launchd.123',
    'learner-demo',
    'DATABASE_HOST',
    'db.example.test',
    'INTERNAL_WEBHOOK_URL',
    'hooks.example.test',
    'secret-access-token-9988',
    'secret-snake-token-7766',
  ]
  const envAliasChildren = [
    {
      name: 'AWS_ACCOUNT_ID',
      value: "'acct-demo-42'",
      type: 'string',
      variablesReference: 0,
    },
    {
      name: 'SSH_AUTH_SOCK',
      value: "'/private/tmp/com.apple.launchd.123/Listeners'",
      type: 'string',
      variablesReference: 0,
    },
    {
      name: 'HOME',
      value: "'/Users/learner-demo'",
      type: 'string',
      variablesReference: 0,
    },
    {
      name: 'USER',
      value: "'learner-demo'",
      type: 'string',
      variablesReference: 0,
    },
    {
      name: 'DATABASE_HOST',
      value: "'db.example.test'",
      type: 'string',
      variablesReference: 0,
    },
    {
      name: 'INTERNAL_WEBHOOK_URL',
      value: "'https://hooks.example.test/notify'",
      type: 'string',
      variablesReference: 0,
    },
  ]

  for (const args of [['_'], ['A'], ['E'], ['tok']]) {
    // Act
    const {
      liveSnapshot,
      persistedSnapshot,
      onFaultCalls,
      onAppendFailedCalls,
    } = await runScriptStopAndReadHistory({
      testContext,
      args,
      buildSnapshot: (maskKnownText) =>
        captureReplayDebugSnapshot({
          stack: {
            stackFrames: [{ id: 1, name: 'main', line: 3, column: 1 }],
            totalFrames: 1,
          },
          verifiedSource: {
            name: 'scripts/check.mts',
            text: HANDLER_SOURCE_TEXT,
            hash: SOURCE_HASH,
            line: 3,
          },
          workspaceRoot: WORKSPACE,
          maskKnownText,
          assertCurrent: () => undefined,
          request: async (command, arguments_) => {
            if (command === 'scopes') {
              return {
                scopes: [
                  {
                    name: 'Local',
                    presentationHint: 'locals',
                    variablesReference: 1,
                  },
                ],
              }
            }
            if (arguments_.variablesReference === 1) {
              return {
                variables: [
                  {
                    name: 'env',
                    value: 'Object',
                    type: 'Object',
                    variablesReference: 10,
                  },
                  {
                    name: 'accessToken',
                    value: "'secret-access-token-9988'",
                    type: 'string',
                    variablesReference: 0,
                  },
                  {
                    name: 'access_token',
                    value: "'secret-snake-token-7766'",
                    type: 'string',
                    variablesReference: 0,
                  },
                  {
                    name: 'count',
                    value: '42',
                    type: 'number',
                    variablesReference: 0,
                  },
                ],
              }
            }
            if (arguments_.variablesReference === 10) {
              return { variables: envAliasChildren }
            }
            return { variables: [] }
          },
        }),
    })

    // Assert
    assert.equal(onFaultCalls, 0)
    assert.equal(onAppendFailedCalls, 0)
    for (const [label, snapshot] of [
      [`live (${args.join(',')})`, liveSnapshot],
      [`persisted (${args.join(',')})`, persistedSnapshot],
    ] as const) {
      assert.doesNotThrow(
        () => replayDebugSnapshotSchema.parse(snapshot),
        `${label} failed schema`,
      )
      const envVariable = snapshot.variables.find(
        (variable) => variable.name === 'env',
      )
      assert.ok(envVariable, `${label} missing env variable`)
      assert.equal(envVariable.value, 'Object', `${label} env value`)
      assert.deepEqual(envVariable.children, [], `${label} env children`)
      const accessTokenVariable = snapshot.variables.find(
        (variable) => variable.name === 'accessToken',
      )
      assert.ok(accessTokenVariable, `${label} missing accessToken`)
      assert.equal(
        accessTokenVariable.value,
        '[masked]',
        `${label} accessToken value`,
      )
      const snakeTokenVariable = snapshot.variables.find(
        (variable) =>
          variable.name === 'access_token' ||
          variable.name === 'access[masked]token' ||
          variable.name === 'access_[masked]en',
      )
      assert.ok(snakeTokenVariable, `${label} missing access_token`)
      assert.equal(
        snakeTokenVariable.value,
        '[masked]',
        `${label} access_token value`,
      )
      const countVariable = snapshot.variables.find(
        (variable) => variable.name === 'count',
      )
      assert.equal(countVariable?.value, '42', `${label} count value`)
      const serialized = JSON.stringify(snapshot)
      for (const secret of leakedEnvSecrets) {
        assert.equal(
          serialized.includes(secret),
          false,
          `${label} leaked ${secret}`,
        )
      }
    }
  }
})

test('OwnedNodeScriptRun classifies unmasked secret variable names and process.env aliases before CLI-arg masking in live view and events.jsonl', async (testContext) => {
  // Arrange — raw snapshot entering OwnedNodeScriptRun directly (not pre-withheld) with CLI args that would corrupt variable names if arg-masking ran first.
  const unmaskedSnapshot: ReplayDebugSnapshot = {
    version: 1,
    frames: [
      {
        name: 'main',
        line: 3,
        column: 1,
        source: {
          name: 'scripts/check.mts',
          text: HANDLER_SOURCE_TEXT,
          hash: SOURCE_HASH,
          line: 3,
        },
        scopes: [{ name: 'Local', variables: [0, 7, 8] }],
      },
    ],
    variables: [
      {
        name: 'env',
        value: 'Object',
        type: 'Object',
        children: [1, 2, 3, 4, 5, 6],
      },
      {
        name: 'AWS_ACCOUNT_ID',
        value: "'acct-demo-42'",
        type: 'string',
        children: [],
      },
      {
        name: 'SSH_AUTH_SOCK',
        value: "'/private/tmp/ssh-agent.sock'",
        type: 'string',
        children: [],
      },
      {
        name: 'HOME',
        value: "'/Users/learner-demo'",
        type: 'string',
        children: [],
      },
      {
        name: 'USER',
        value: "'learner-demo'",
        type: 'string',
        children: [],
      },
      {
        name: 'DATABASE_HOST',
        value: "'db.example.test'",
        type: 'string',
        children: [],
      },
      {
        name: 'INTERNAL_WEBHOOK_URL',
        value: "'https://hooks.example.test/notify'",
        type: 'string',
        children: [],
      },
      {
        name: 'accessToken',
        value: "'plaintext-access-secret'",
        type: 'string',
        children: [],
      },
      {
        name: 'access_token',
        value: "'plaintext-snake-secret'",
        type: 'string',
        children: [],
      },
    ],
    limitations: [],
  }

  // Act
  const { liveSnapshot, persistedSnapshot, onFaultCalls, onAppendFailedCalls } =
    await runScriptStopAndReadHistory({
      testContext,
      args: ['_', 'A', 'Tok', 'tok'].flatMap((value) => ['--token', value]),
      buildSnapshot: async () => unmaskedSnapshot,
    })

  // Assert
  assert.equal(onFaultCalls, 0)
  assert.equal(onAppendFailedCalls, 0)
  for (const [label, snapshot] of [
    ['live view', liveSnapshot],
    ['events.jsonl', persistedSnapshot],
  ] as const) {
    assert.doesNotThrow(
      () => replayDebugSnapshotSchema.parse(snapshot),
      `${label} failed schema`,
    )
    assert.equal(snapshot.variables.length, 3, `${label} dropped env children`)
    assert.equal(snapshot.variables[0]?.name, 'env')
    assert.equal(snapshot.variables[0]?.value, 'Object')
    assert.deepEqual(snapshot.variables[0]?.children, [])
    assert.equal(snapshot.variables[1]?.value, '[masked]')
    assert.equal(snapshot.variables[2]?.value, '[masked]')
    const serialized = JSON.stringify(snapshot)
    for (const secret of [
      'acct-demo-42',
      'ssh-agent.sock',
      'learner-demo',
      'db.example.test',
      'hooks.example.test',
      'plaintext-access-secret',
      'plaintext-snake-secret',
    ]) {
      assert.equal(
        serialized.includes(secret),
        false,
        `${label} leaked ${secret}`,
      )
    }
  }
})

test('symlink-aliased path CLI arg straddling 4096-char truncation boundary leaks zero path tail fragments through OwnedNodeScriptRun maskKnownText', async (testContext) => {
  // Arrange — CLI arg uses canonical `/private/tmp/...`, while captured variable text echoes macOS `/tmp/...` alias straddling the 4,096-char snapshot cut.
  const canonicalWorkspace = '/private/tmp/codebook-alias-repo'
  const canonicalArgPath =
    '/private/tmp/codebook-alias-repo/secret-tenant-token.json'
  const aliasEchoPath = '/tmp/codebook-alias-repo/secret-tenant-token.json'
  // `'` (1) + 4,048 + ` ` (1) + `/tmp/codebook-alias-repo/` (25) = 4,075, placing `secret-tenant-token.json` directly across the 4,083-char truncation boundary.
  const boundaryEchoValue = `'${'x'.repeat(4_048)} ${aliasEchoPath}${'y'.repeat(60)}'`
  const privateRoots = {
    storage: [],
    workspace: canonicalWorkspace,
    home: '/private/tmp/codebook-home',
  }

  // Act
  const { liveSnapshot, persistedSnapshot, onFaultCalls, onAppendFailedCalls } =
    await runScriptStopAndReadHistory({
      testContext,
      args: ['--api-key', canonicalArgPath],
      workspace: canonicalWorkspace,
      privateRoots,
      hideRoots: (text) =>
        text
          .replaceAll(canonicalWorkspace, '<workspace>')
          .replaceAll('/tmp/codebook-alias-repo', '<workspace>'),
      buildSnapshot: (maskKnownText) =>
        captureReplayDebugSnapshot({
          stack: {
            stackFrames: [{ id: 1, name: 'main', line: 3, column: 1 }],
            totalFrames: 1,
          },
          verifiedSource: {
            name: 'scripts/check.mts',
            text: HANDLER_SOURCE_TEXT,
            hash: SOURCE_HASH,
            line: 3,
          },
          workspaceRoot: canonicalWorkspace,
          maskKnownText,
          assertCurrent: () => undefined,
          request: async (command) =>
            command === 'scopes'
              ? {
                  scopes: [
                    {
                      name: 'Local',
                      presentationHint: 'locals',
                      variablesReference: 1,
                    },
                  ],
                }
              : {
                  variables: [
                    {
                      name: 'logLine',
                      value: boundaryEchoValue,
                      type: 'string',
                      variablesReference: 0,
                    },
                  ],
                },
        }),
    })

  // Assert — symlink alias was normalized before the 4,096-char cut, leaving [masked] and zero path tail fragments.
  assert.equal(onFaultCalls, 0)
  assert.equal(onAppendFailedCalls, 0)
  for (const [label, snapshot] of [
    ['live view', liveSnapshot],
    ['events.jsonl', persistedSnapshot],
  ] as const) {
    assert.doesNotThrow(
      () => replayDebugSnapshotSchema.parse(snapshot),
      `${label} failed schema`,
    )
    const savedValue = snapshot.variables[0]?.value ?? ''
    assert.ok(savedValue.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS, label)
    assert.equal(savedValue.includes('[masked]'), true, `${label} masked arg`)
    for (const fragment of [
      '/tmp/codebook-alias-repo',
      '/private/tmp/codebook-alias-repo',
      'secret-tenant-token.json',
      'secret-tenant',
      'secret-t',
    ]) {
      assert.equal(
        savedValue.includes(fragment),
        false,
        `${label} leaked ${fragment}`,
      )
    }
  }
})

test('formatCliArgsForModal and formatRustBinArgsForModal mask inline secret-flag assignments after -- while keeping positional semantics for standalone flags', () => {
  // Arrange
  const args = ['--', '--token=opaque-73912', '--token', 'positional-keep']

  // Act
  const scriptPreview = formatCliArgsForModal(args, (text) => text, {
    errorCode: 'NODE_SCRIPT_SOURCE_REFUSED',
    nothingDoneMessage: 'Nothing was run.',
  })
  const rustPreview = formatRustBinArgsForModal(args, (text) => text)

  // Assert
  const expected =
    ', 4 arguments ["--", "--token=[masked]", "--token", "positional-keep"]'
  assert.equal(scriptPreview, expected)
  assert.equal(rustPreview, expected)
  assert.equal(scriptPreview.includes('opaque-73912'), false)
})

test('nodeScriptConfigSchema rejects unpaired UTF-16 surrogates in CLI args while accepting valid surrogate pairs', () => {
  // Arrange
  const base = scriptConfig()

  // Act / Assert — unpaired high, unpaired low, and reversed surrogates are rejected
  for (const badArg of [
    'item\uD800tail',
    'item\uDC00tail',
    '\uD800',
    '\uDC00',
    '\uDC00\uD800',
  ]) {
    const parsed = nodeScriptConfigSchema.safeParse({ ...base, args: [badArg] })
    assert.equal(
      parsed.success,
      false,
      `expected rejection for ${JSON.stringify(badArg)}`,
    )
    assert.match(parsed.error.message, /unpaired UTF-16 surrogates/)
  }

  // Act / Assert — valid surrogate pair (emoji) is accepted verbatim
  const valid = nodeScriptConfigSchema.safeParse({
    ...base,
    args: ['deploy-🚀-ok'],
  })
  assert.equal(valid.success, true)
  assert.deepEqual(valid.data.args, ['deploy-🚀-ok'])
})

test('library.observed otherCopyPath masks CLI-arg-derived path tails in both events.jsonl and view().library while preserving verified libraryPrepared metadata', async (t) => {
  // Arrange
  const { repository } = await openServerRepository(t)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const secretSegment = 'secret-tenant-73912'
  const secretPath = `/private/root/${secretSegment}/pkg/index.js`
  const begun = await startNodeScriptHistory({
    repository,
    workspace: WORKSPACE,
    args: ['--api-key', secretPath],
    hideRoots: (text) => text.replaceAll('/private/root', '<workspace>'),
    describeCause: String,
    startBoundMs: HISTORY_TEST_START_BOUND_MS,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 18, 16, 0, 0),
      packageRoot: '.',
      entry: 'scripts/verify.mts',
      loader: 'node',
      declaredStops: [{ path: 'scripts/verify.mts', line: 3 }],
      sourceHashes: [{ path: 'scripts/verify.mts', hash: SOURCE_HASH }],
      library: { package: '@acme/lib', packageRoot: 'packages/lib' },
      argCount: 2,
    },
  })
  assert.ok('recorder' in begun)

  // Act — 1) Durable events.jsonl sink
  begun.recorder.sink.libraryPrepared(5, {
    package: '@acme/lib',
    version: '1.2.3',
    packageRoot: '/private/root/packages/lib',
    revision: 'abc1234567890',
    dirty: false,
    packageManager: 'pnpm',
    buildMs: 50,
    packMs: 25,
    tarballSha256: sha256('tarball'),
    installedVersion: '1.0.0',
  })
  begun.recorder.sink.libraryObserved(10, {
    loaded: false,
    loadCount: 0,
    otherCopyLoaded: true,
    otherCopyPath: secretPath,
    observation: 'complete',
  })
  begun.recorder.sink.end(15, {
    kind: 'exited',
    exitCode: 0,
    stopsReached: [],
    stopsNeverReached: [0],
  })
  await begun.recorder.seal(undefined, 10_000)

  const history = await repository.scriptHistories.read(studyId)
  const prepared = history.entries.find(
    (entry) => entry.type === 'library.prepared',
  )
  const observed = history.entries.find(
    (entry) => entry.type === 'library.observed',
  )

  // Assert — 1)
  assert.ok(prepared && prepared.type === 'library.prepared')
  assert.equal(prepared.package, '@acme/lib')
  assert.equal(prepared.packageRoot, '<workspace>/packages/lib')
  assert.ok(observed && observed.type === 'library.observed')
  assert.equal(observed.otherCopyPath?.includes(secretSegment), false)
  assert.match(observed.otherCopyPath ?? '', /\[masked\]/)

  // Arrange — 2) Live view().library.publishedCopyPath on OwnedNodeScriptRun
  const order: string[] = []
  const harness = createScriptHarness({
    order,
    library: { packageRoot: 'packages/lib' },
    prepareLibrary: async () =>
      fakeLibraryPackage(order, {
        observation: {
          loaded: false,
          loadCount: 0,
          otherCopyLoaded: true,
          otherCopyPath: secretPath,
          observation: 'complete',
        },
      }),
  })
  const run = createOwnedNodeScriptRun({
    runId: randomUUID(),
    workspace: '/private/root',
    configuration: scriptConfig({
      args: ['--api-key', secretPath],
      library: { packageRoot: 'packages/lib' },
    }),
    citedSources: [],
    record: () => undefined,
    dependencies: harness.dependencies,
  })

  // Act — 2)
  await run.prepare()
  harness.exits({ exitCode: 0, signal: null }, true)
  const ended = await waitForScriptEnd(
    run,
    'library otherCopyPath masking test view.end',
  )

  // Assert — 2)
  assert.equal(ended.library?.publishedCopyLoaded, true)
  assert.equal(ended.library?.publishedCopyPath?.includes(secretSegment), false)
  assert.match(ended.library?.publishedCopyPath ?? '', /\[masked\]/)
})
