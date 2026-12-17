import assert from 'node:assert/strict'
import { access, mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { before, test } from 'node:test'

import {
  API_VERSION,
  NODE_SCRIPT_HISTORY_DIRECTORY,
  NODE_SCRIPT_PROFILE,
  NODE_TEST_PROFILE,
} from '../constants'
import {
  NODE_SCRIPT_ARGS_MINIMUM_API,
  NODE_SCRIPT_HISTORY_ARGS_FORMAT_VERSION,
} from '../nodeScriptArgsConstants'
import { NodeTestHistoryStore } from '../nodeTestHistoryStore'
import {
  NODE_NATIVE_TEST_API,
  NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION,
} from '../nodeTestNativeConstants'
import { createOwnedNodeScriptRun } from '../ownedNodeScriptRun'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { describeLibraryCorrespondence } from '../utils/describeLibraryCorrespondence'
import { describeNodeTestReplay } from '../utils/describeNodeTestReplay'
import {
  acceptNodeScriptEntry,
  newNodeServerJournalProgress,
} from '../utils/nodeServerJournalRules'

import { createHarness } from './helpers'
import { bunTestHistoryHeader } from './utils/bunTestHistoryFixture'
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
    'codebook://help/node-test',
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
  assert.equal(API_VERSION, '1.55')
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
    'with **MCP API 1.55** (`codebook_status` reports the installed build). API 1.55 is additive:',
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
