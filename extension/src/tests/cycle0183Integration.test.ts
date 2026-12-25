import assert from 'node:assert/strict'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { before, test } from 'node:test'

import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

import {
  API_VERSION,
  NODE_SCRIPT_HISTORY_DIRECTORY,
  NODE_SCRIPT_PROFILE,
  NODE_TEST_PROFILE,
} from '../constants'
import type * as EnvironmentModule from '../environment'
import { StudyError } from '../errors'
import {
  NODE_SCRIPT_ARGS_MINIMUM_API,
  NODE_SCRIPT_HISTORY_ARGS_FORMAT_VERSION,
} from '../nodeScriptArgsConstants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import {
  NODE_NATIVE_TEST_API,
  NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
} from '../nodeTestNativeConstants'
import { createOwnedNodeScriptRun } from '../ownedNodeScriptRun'
import type { NodeTestSourceStop } from '../ownedNodeTestRun'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { startServer } from '../server'
import type * as ServiceModule from '../service'
import { describeLibraryCorrespondence } from '../utils/describeLibraryCorrespondence'
import { describeNodeTestReplay } from '../utils/describeNodeTestReplay'
import {
  acceptNodeScriptEntry,
  newNodeServerJournalProgress,
} from '../utils/nodeServerJournalRules'

import { createHarness } from './helpers'
import { bunTestHistoryHeader } from './utils/bunTestHistoryFixture'
import { defer } from './utils/defer'
import { FakeNodeScriptRuntime } from './utils/fakeNodeScriptRuntime'
import { loadModule } from './utils/loadModule'
import {
  createScriptHarness,
  settle,
  type ScriptHarnessOptions,
} from './utils/nodeScriptRunHarness'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { WORKSPACE } from './utils/nodeServerRunHarness'
import { readBundledSkillFile } from './utils/readBundledSkillFile'
import { realProcessStart } from './utils/realProcessStart'
import { removeTestFolder } from './utils/removeTestFolder'
import { RUST_TEST_ENVIRONMENT_STUBS } from './utils/rustTestEnvironmentStubs'

before(async () => {
  await realProcessStart(process.pid)
})

const TEST_WORKSPACE_KEY = sha256('cycle-0183-integration-workspace')

const SCRIPT_HARNESS_BASE: ScriptHarnessOptions = {
  stopCount: 1,
  confirm: 'yes',
}

test('node-test header v4 (node-native) supports appendStopsUnattributed, markStopsUnattributed, partial seal verification, and Node test replay prefix', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-c183-node-native-'))
  context.after(() => removeTestFolder(directory))
  const store = new NodeTestHistoryStore(directory, TEST_WORKSPACE_KEY)
  const bunHeader = bunTestHistoryHeader(TEST_WORKSPACE_KEY)
  const nativeHeader = {
    ...bunHeader,
    configuration: {
      ...bunHeader.configuration,
      adapter: 'node-native' as const,
      testFile: 'scripts/rate.test.mts',
    },
  }
  const withdrawalReason =
    "Node's test runner had entered 2 tests of scripts/rate.test.mts when declared stop 1 paused, so no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."

  // Act
  const writer = await store.start(nativeHeader)
  await writer.appendStop({
    index: 0,
    runId: 'node-native-run',
    sessionId: 'node-native-session',
    threadId: 1,
    elapsedMs: 120,
    worker: { pid: 1, processGroup: 1, workspace: '/private/repo' },
    source: nativeHeader.configuration.source,
    frame: { id: 1, name: 'rateLimit', line: 2, column: 3 },
    variables: [],
    facts: [
      {
        path: 'count',
        mode: 'value' as const,
        display: '1',
        type: 'number',
      },
    ],
    debuggerSnapshot: {
      version: 1 as const,
      frames: [],
      variables: [],
      limitations: [],
    },
    unattributed: withdrawalReason,
  })
  await writer.appendStopsUnattributed(withdrawalReason, 125)
  writer.markStopsUnattributed(withdrawalReason)
  await writer.finish('partial', withdrawalReason)
  const verified = await store.read(nativeHeader.studyId)
  const replayLabel = describeNodeTestReplay({
    kind: 'application-test',
    test: {
      adapter: 'node-native',
      testFile: 'scripts/rate.test.mts',
      testTitles: ['rate', 'tracks window'],
    },
  })

  // Assert
  assert.equal(verified.status, 'partial')
  assert.equal(
    verified.header.version,
    NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
  )
  assert.equal(verified.header.version, 4)
  assert.equal(verified.seal?.unattributedStops?.reason, withdrawalReason)
  assert.equal(
    replayLabel,
    'Node test · scripts/rate.test.mts › rate › tracks window',
  )
})

test('codebook://help/node-test exposes nodeNative help and Vitest explicit config/project/packageRoot guidance', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())

  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/node-test/all',
  )
  const help = JSON.parse('text' in resource ? resource.text : '{}')

  // Assert
  assert.equal(help.profile, NODE_TEST_PROFILE)
  assert.equal(typeof help.nodeNative?.declare, 'string')
  assert.match(help.nodeNative.declare, /adapter "node-native"/)
  assert.match(help.nodeNative.command, /--test-isolation=none/)
  assert.match(help.nodeNative.titlePattern, /t\.test\(\)/)
  assert.match(help.limits.vitest, /explicit config/)
  assert.match(help.limits.vitest, /test\.ts/)
  assert.equal(API_VERSION, '1.63')
  assert.equal(NODE_NATIVE_TEST_API, '1.55')
  assert.equal(NODE_SCRIPT_ARGS_MINIMUM_API, '1.55')
})

test('StudyService cancels node-script with args without creating node-scripts.v1 on disk, and confirmed runs write format 3 header with argCount and masked output while manifest omits raw args', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository, learningDirectory } = await openServerRepository(context)
  harness.service.nodeHistoryRepository = repository
  const sensitiveArg = 'cust-record-88412'
  const base = harness.configuration

  // Act 1: cancelled confirmation creates zero node-scripts.v1 directory on disk
  const cancelledHarness = createScriptHarness({
    ...SCRIPT_HARNESS_BASE,
    confirm: 'no',
  })
  harness.service.environment.createNodeScriptRun = async (
    configuration,
    record,
    citedSources,
    runId,
    serviceHistory,
    privateRoots,
    traceUri,
    onConfirmed,
  ) =>
    createOwnedNodeScriptRun({
      workspace: WORKSPACE,
      configuration,
      record,
      citedSources,
      runId,
      history: serviceHistory,
      onConfirmed,
      privateRoots,
      traceUri,
      dependencies: cancelledHarness.dependencies,
    })
  const cancelledReceipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: NODE_SCRIPT_PROFILE,
    key: 'first',
    configuration: {
      version: 1,
      adapter: 'node-script',
      book: base.book,
      entry: 'src/run.mjs',
      args: ['--check', sensitiveArg],
      source: base.source,
      inspections: base.inspections.slice(0, 1),
    },
  })
  const cancelledRecord = harness.service.record(cancelledReceipt)
  await cancelledRecord.preparation
  const cancelledDirExists = await access(
    join(learningDirectory, NODE_SCRIPT_HISTORY_DIRECTORY),
  ).then(
    () => true,
    () => false,
  )

  // Assert 1
  assert.equal(cancelledRecord.error?.code, 'SCRIPT_NOT_CONFIRMED')
  assert.equal(cancelledDirExists, false)

  // Act 2: confirmed run writes format 3 header with argCount, omits raw args from manifest & hash, and masks sensitive arg in persisted journal
  const confirmedHarness = createScriptHarness({
    ...SCRIPT_HARNESS_BASE,
    confirm: 'yes',
  })
  harness.service.environment.createNodeScriptRun = async (
    configuration,
    record,
    citedSources,
    runId,
    serviceHistory,
    privateRoots,
    traceUri,
    onConfirmed,
  ) =>
    createOwnedNodeScriptRun({
      workspace: WORKSPACE,
      configuration,
      record,
      citedSources,
      runId,
      history: serviceHistory,
      onConfirmed,
      privateRoots,
      traceUri,
      dependencies: confirmedHarness.dependencies,
    })
  const confirmedReceipt = harness.service.start({
    instanceId: harness.service.instanceId,
    profile: NODE_SCRIPT_PROFILE,
    key: 'second',
    configuration: {
      version: 1,
      adapter: 'node-script',
      book: base.book,
      entry: 'src/run.mjs',
      args: ['--check', sensitiveArg],
      source: base.source,
      inspections: base.inspections.slice(0, 1),
    },
  })
  const confirmedRecord = harness.service.record(confirmedReceipt)
  await confirmedRecord.preparation
  confirmedHarness.emitOutput(`running on ${sensitiveArg}\n`, 'stdout')
  confirmedHarness.exits({ exitCode: 0, signal: null })
  await settle()
  await harness.service.stop({
    instanceId: harness.service.instanceId,
    runId: confirmedRecord.id,
  })

  const manifestResource = await readResource(
    harness.service,
    harness.service.uri(confirmedRecord.id, 'manifest'),
  )
  const manifestText = 'text' in manifestResource ? manifestResource.text : '{}'
  const manifestEnvelope = JSON.parse(manifestText)
  const manifest = JSON.parse(manifestEnvelope.content)
  const studyFolder = join(
    learningDirectory,
    NODE_SCRIPT_HISTORY_DIRECTORY,
    `${harness.service.instanceId}_${confirmedRecord.id}`,
  )
  const headerText = await readFile(join(studyFolder, 'header.json'), 'utf8')
  const header = JSON.parse(headerText)
  const journalText = await readFile(join(studyFolder, 'events.jsonl'), 'utf8')

  // Assert 2
  assert.equal(manifestText.includes(sensitiveArg), false)
  assert.equal(manifest.configuration.args, undefined)
  assert.equal(manifest.configuration.argCount, 2)
  assert.equal(header.formatVersion, NODE_SCRIPT_HISTORY_ARGS_FORMAT_VERSION)
  assert.equal(header.formatVersion, 3)
  assert.equal(header.argCount, 2)
  assert.equal(headerText.includes(sensitiveArg), false)
  assert.equal(journalText.includes(sensitiveArg), false)
  assert.equal(journalText.includes('[masked]'), true)
})

test('format 3 node-script history with both argCount and library accepts library journal rules and describes library correspondence', () => {
  // Arrange
  const header = {
    formatVersion: 3 as const,
    profile: 'node-script' as const,
    workspaceKey: TEST_WORKSPACE_KEY,
    studyId:
      '11111111-1111-4111-8111-111111111111_22222222-2222-4222-8222-222222222222',
    instanceId: '11111111-1111-4111-8111-111111111111',
    runId: '22222222-2222-4222-8222-222222222222',
    createdAt: '2026-12-17T00:00:00.000Z',
    question: 'Check script with args and library',
    packageRoot: 'examples/node',
    entry: 'run.mts',
    loader: 'node' as const,
    argCount: 1,
    library: { package: '@demo/lib', packageRoot: 'packages/lib' },
    declaredStops: [{ path: 'examples/node/run.mts', line: 5 }],
    repositoryRevision: {
      revision: 'a'.repeat(40),
      dirty: false,
    },
    sourceHashes: [{ path: 'examples/node/run.mts', hash: sha256('run') }],
  }
  const entries = [
    {
      type: 'library.prepared' as const,
      sequence: 1,
      elapsedMs: 10,
      package: '@demo/lib',
      version: '1.0.0',
      packageRoot: 'packages/lib',
      revision: 'abcdef1',
      dirty: false,
      packageManager: 'pnpm' as const,
      buildMs: 100,
      packMs: 50,
      tarballSha256: sha256('tar'),
      installedVersion: '0.9.0',
    },
    {
      type: 'library.observed' as const,
      sequence: 2,
      elapsedMs: 30,
      loaded: true,
      loadCount: 1,
      otherCopyLoaded: false,
      observation: 'complete' as const,
    },
  ]
  const progress = newNodeServerJournalProgress()

  // Act
  for (const entry of entries) acceptNodeScriptEntry(progress, entry, header)
  const correspondence = describeLibraryCorrespondence(header, entries)

  // Assert
  assert.equal(progress.hasLibraryPrepared, true)
  assert.equal(progress.hasLibraryObserved, true)
  assert.equal(
    correspondence,
    'Ran on the checked-out @demo/lib 1.0.0 built from abcdef1 (packed by pnpm)',
  )
})

test('extension README and bundled skill reference document API 1.55 node-native, Vitest config/project, and node-script native TS and args', async () => {
  // Arrange
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )
  const reference = await readBundledSkillFile(
    'references/test-extension-script-runs.md',
  )

  // Act
  const missingReadme = [
    'with **MCP API 1.63** (`codebook_status` reports the installed build). API 1.63 moves one member:',
    "#### Tests on Node's built-in test runner (MCP API 1.55)",
    'Explicit Vitest `config`, `project`, and `packageRoot`, and `test.ts` filenames (MCP API 1.55)',
    'including Node 24 native TypeScript and bounded CLI `args`, MCP API 1.55',
    'SCRIPT_NOT_CONFIRMED',
    'header version 4',
    'history header format 3',
  ].filter((phrase) => !readme.includes(phrase))
  const missingReference = [
    'adapter: "node-native"',
    'API 1.55',
    'vitest.unit.config.ts',
    'test-ssr.ts',
    'loader: "node"',
    'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX',
    'SCRIPT_NOT_CONFIRMED',
    'process.argv',
  ].filter((phrase) => !reference.includes(phrase))

  // Assert
  assert.deepEqual(missingReadme, [])
  assert.deepEqual(missingReference, [])
})

test('stopping a library node-script run while readLibraryPackageName is in flight creates no node-scripts.v1 directory on disk', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { repository, learningDirectory } = await openServerRepository(context)
  const readStarted = defer<void>()
  const readRelease = defer<void>()
  const loadedService = await loadModule<typeof ServiceModule>(
    resolve(__dirname, '../service.js'),
    {
      './utils/readLibraryPackageName': {
        readLibraryPackageName: async () => {
          readStarted.resolve()
          await readRelease.promise
          return '@demo/widgets'
        },
      },
    },
  )
  const service = new loadedService.StudyService(
    harness.service.environment,
    harness.directory,
  )
  service.repository = harness.service.repository
  service.nodeHistoryRepository = repository
  context.after(() => service.shutdown())

  const libraryHarness = createScriptHarness({
    ...SCRIPT_HARNESS_BASE,
    library: { packageRoot: 'packages/widgets' },
    describeLibrary: async () => ({
      package: '@demo/widgets',
      packageManager: 'pnpm',
    }),
  })
  service.environment.createNodeScriptRun = async (
    configuration,
    record,
    citedSources,
    runId,
    serviceHistory,
    privateRoots,
    traceUri,
    onConfirmed,
  ) =>
    createOwnedNodeScriptRun({
      workspace: WORKSPACE,
      configuration,
      record,
      citedSources,
      runId,
      history: serviceHistory,
      onConfirmed,
      privateRoots,
      traceUri,
      dependencies: libraryHarness.dependencies,
    })
  const base = harness.configuration

  // Act
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: NODE_SCRIPT_PROFILE,
    key: 'first',
    configuration: {
      version: 1,
      adapter: 'node-script',
      book: base.book,
      entry: 'src/run.mjs',
      library: { packageRoot: 'packages/widgets' },
      source: base.source,
      inspections: base.inspections.slice(0, 1),
    },
  })
  const record = service.record(receipt)
  await readStarted.promise
  const stopPromise = service.stop({
    instanceId: service.instanceId,
    runId: record.id,
  })
  readRelease.resolve()
  await stopPromise
  await record.preparation
  const scriptHistoryDirectoryExists = await access(
    join(learningDirectory, NODE_SCRIPT_HISTORY_DIRECTORY),
  ).then(
    () => true,
    () => false,
  )

  // Assert
  assert.equal(record.stopped, true)
  assert.equal(record.nodeScript?.history, undefined)
  assert.equal(scriptHistoryDirectoryExists, false)
})

test('node-test.stop-outside-test forwards validated node-native phase on run events and omits unknown or absent phase', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const { service } = harness
  service.nodeHistoryStore = new NodeTestHistoryStore(
    join(harness.directory, '.learning'),
    TEST_WORKSPACE_KEY,
  )
  service.environment.build.sourceHash = 'f'.repeat(64)
  const base = harness.configuration
  const firstStop: NodeTestSourceStop = {
    index: 0,
    runId: 'node-native-run',
    sessionId: 'owned-session',
    threadId: 7,
    elapsedMs: 25,
    worker: { pid: 1, processGroup: 1, workspace: harness.directory },
    source: base.source,
    frame: { id: 10, name: 'selectTheme', line: 1, column: 1 },
    variables: [{ name: 'nextTheme', value: "'dark'", variablesReference: 0 }],
    facts: [
      { path: 'nextTheme', mode: 'value', display: "'dark'", type: 'string' },
    ],
    debuggerSnapshot: {
      version: 1,
      frames: [
        {
          name: 'selectTheme',
          line: 1,
          column: 1,
          source: {
            name: base.source.path,
            text: 'const nextTheme = "dark";\n',
            hash: base.source.hash,
            line: 1,
          },
          scopes: [{ name: 'Local', variables: [0] }],
        },
      ],
      variables: [{ name: 'nextTheme', value: "'dark'", children: [] }],
      limitations: [],
    },
  }
  service.environment.createNodeTestRun = async (_configuration, record) => ({
    id: 'node-native-run',
    async prepare() {
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 0,
        resumed: true,
        phase: 'outside',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 0,
        resumed: true,
        phase: 'beforeEach',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 1,
        resumed: false,
        phase: 'hook',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 1,
        resumed: true,
        phase: 'afterEach',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 2,
        resumed: true,
        phase: 'test',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 0,
        resumed: true,
        phase: 'unexpected',
      })
      await record('node-test.stop-outside-test', {
        index: 0,
        testsEntered: 0,
        resumed: true,
      })
      return firstStop
    },
    hasNextStop: () => false,
    advance: async () => {
      throw new Error('no second stop')
    },
    complete: async () => ({
      exitCode: 0,
      signal: null,
      output: 'ok',
      elapsedMs: 40,
    }),
    stop: async (): Promise<void> => {},
  })

  // Act
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: NODE_TEST_PROFILE,
    key: 'first',
    configuration: {
      version: 1,
      adapter: 'node-native',
      book: base.book,
      testFile: 'src/theme.test.mts',
      testTitles: ['theme', 'switches to dark'],
      testHash: 'a'.repeat(64),
      source: base.source,
      inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
    },
  })
  const record = service.record(receipt)
  await record.preparation
  const eventsResource = await readResource(
    service,
    service.uri(record.id, 'events/0'),
  )
  assert.ok('text' in eventsResource)
  const parsedEvents = z
    .object({
      events: z.array(
        z.object({
          type: z.string(),
          detail: z.record(z.string(), z.unknown()),
        }),
      ),
    })
    .parse(JSON.parse(eventsResource.text))
  const outsideDetails = parsedEvents.events
    .filter((entry) => entry.type === 'node-test.stop-outside-test')
    .map((entry) => entry.detail)

  // Assert
  assert.deepEqual(outsideDetails, [
    { index: 0, testsEntered: 0, resumed: true, phase: 'outside' },
    { index: 0, testsEntered: 0, resumed: true, phase: 'beforeEach' },
    { index: 0, testsEntered: 1, resumed: false, phase: 'hook' },
    { index: 0, testsEntered: 1, resumed: true, phase: 'afterEach' },
    { index: 0, testsEntered: 2, resumed: true, phase: 'test' },
    { index: 0, testsEntered: 0, resumed: true },
    { index: 0, testsEntered: 0, resumed: true },
  ])
})

test('McpServer instructions reflect API 1.55 node-script bounded CLI args and explicit loader "node" on TypeScript entries', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const endpoint = await startServer(harness.service)
  const transport = new StreamableHTTPClientTransport(
    new URL(endpoint.descriptor.url),
    {
      requestInit: {
        headers: { Authorization: `Bearer ${endpoint.descriptor.token}` },
      },
    },
  )
  const client = new Client({ name: 'codebook-c183-test', version: '1.0' })
  context.after(async () => {
    await transport.terminateSession().catch(() => undefined)
    await client.close()
    await endpoint.close()
  })

  // Act
  await client.connect(transport)
  const instructions = client.getInstructions() ?? ''

  // Assert
  assert.equal(
    instructions.includes(
      // pregate-literal: API_VERSION=1.56 asserts the historical Bun loader API 1.56 introduction sentence in MCP instructions
      'with no port, request or environment (optional bounded CLI args and explicit loader "node" on .ts/.mts/.cts since API 1.55; the Node options of its own command as nodeOptions since API 1.63, never with library; explicit loader "bun" on Bun 1.5.0+ since API 1.56, incompatible with library)',
    ),
    true,
  )
  assert.equal(
    instructions.includes(
      'with no port, request, environment, option or argument',
    ),
    false,
  )
})

test('node-native preparation end reports a node-native test-run recovery instead of browser-click wording', async (context) => {
  // Arrange
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-c183-env-node-native-')),
  )
  context.after(() => removeTestFolder(root))
  const sourceText = 'export const limit = 5\n'
  const testText = 'test("enforces limit", () => {})\n'
  await writeFile(
    join(root, 'product.json'),
    JSON.stringify({ version: '1.140.0', commit: 'fixture' }),
  )
  await mkdir(join(root, 'dist'))
  await writeFile(
    join(root, 'dist/build.json'),
    JSON.stringify({
      revision: 'fixture',
      dirty: false,
      sourceHash: 'fixture',
    }),
  )
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src', 'rate.ts'), sourceText)
  await writeFile(join(root, 'src', 'rate.test.mts'), testText)
  const chromeExecutable = join(root, 'chrome')
  await writeFile(chromeExecutable, '#!/bin/sh\n', { mode: 0o755 })
  const disposable = { dispose(): void {} }
  const boundary = await loadModule<typeof EnvironmentModule>(
    resolve(__dirname, '../environment.js'),
    {
      './configuredBrowserRun': {},
      ...RUST_TEST_ENVIRONMENT_STUBS,
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => '/external/node',
      },
      vscode: {
        workspace: {
          isTrusted: true,
          workspaceFolders: [{ uri: { scheme: 'file', fsPath: root } }],
          textDocuments: [],
          getConfiguration: () => ({
            get: (key: string, fallback: string) =>
              key === 'chromeExecutable' ? chromeExecutable : fallback,
          }),
        },
        env: { appRoot: root, appName: 'Visual Studio Code', remoteName: '' },
        version: '1.140.0',
        extensions: { getExtension: () => ({}) },
        debug: {
          registerDebugAdapterTrackerFactory: () => disposable,
          onDidTerminateDebugSession: () => disposable,
          onDidChangeActiveDebugSession: () => disposable,
        },
      },
    },
  )
  const environment = await boundary.createEnvironment({ extensionPath: root })
  context.after(() => environment.dispose())
  const configuration: NodeTestConfiguration = {
    version: 1,
    adapter: 'node-native',
    book: { bookId: 'rate', revision: 1, nodeId: 'limit', anchorIndex: 0 },
    testFile: 'src/rate.test.mts',
    testHash: sha256(testText),
    testTitles: ['enforces limit'],
    source: {
      path: 'src/rate.ts',
      hash: sha256(sourceText),
      line: 1,
      column: 1,
    },
    inspections: [{ path: 'limit', mode: 'value', required: true }],
  }
  const citedSources = [
    {
      path: 'src/rate.ts',
      hash: sha256(sourceText),
      text: sourceText,
      lineCount: 1,
    },
  ]
  const stoppedController = new AbortController()
  stoppedController.abort()
  const describedSchema = z.object({
    code: z.string(),
    message: z.string(),
    cause: z.string(),
    recovery: z.string(),
    docs: z.string(),
  })

  // Act
  const expiredError = await environment
    .checkNodeTestFiles?.(configuration, citedSources, {
      signal: new AbortController().signal,
      deadlineAt: Date.now() - 1,
      now: Date.now,
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  const stoppedError = await environment
    .checkNodeTestFiles?.(configuration, citedSources, {
      signal: stoppedController.signal,
      deadlineAt: Date.now() + 60_000,
      now: Date.now,
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    )
  const expiredDescribed = describedSchema.parse(
    expiredError instanceof StudyError ? expiredError.describe() : undefined,
  )
  const stoppedDescribed = describedSchema.parse(
    stoppedError instanceof StudyError ? stoppedError.describe() : undefined,
  )

  // Assert
  assert.equal(expiredDescribed.code, 'RUNTIME_FAILED')
  assert.equal(stoppedDescribed.code, 'RUNTIME_FAILED')
  assert.match(expiredDescribed.recovery, /Node's built-in test runner/)
  assert.match(expiredDescribed.recovery, /no test ran/)
  assert.doesNotMatch(expiredDescribed.recovery, /click/i)
  assert.equal(stoppedDescribed.recovery, expiredDescribed.recovery)
})

test('FakeNodeScriptRuntime.prepare stays stopped and throws RUNTIME_FAILED if stopped while onConfirmed is in flight', async () => {
  // Arrange
  const fakeRuntime = new FakeNodeScriptRuntime()
  const onConfirmedEntered = defer<void>()
  const onConfirmedRelease = defer<void>()
  fakeRuntime.onConfirmed = async (): Promise<void> => {
    onConfirmedEntered.resolve()
    await onConfirmedRelease.promise
  }

  // Act
  const preparation = fakeRuntime.prepare()
  await onConfirmedEntered.promise
  await fakeRuntime.stop()
  onConfirmedRelease.resolve()
  const failure = await preparation.then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.equal(failure instanceof StudyError, true)
  if (failure instanceof StudyError) {
    assert.equal(failure.code, 'RUNTIME_FAILED')
    assert.equal(failure.message, 'Stopped during preparation.')
  }
  assert.equal(fakeRuntime.view().state, 'stopped')
})
