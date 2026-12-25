import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { RUST_BIN_HISTORY_DIRECTORY } from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'
import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import { rustBinHistoryHeaderSchema } from '../rustBinHistorySchemas'
import { buildRustBinHistoryHeader } from '../utils/buildRustBinHistoryHeader'
import {
  describeRunEndHeadline,
  describeRunEndRegion,
} from '../utils/describeRunEnd'
import {
  describeRustBinEndHeadline,
  describeRustBinEndRegion,
} from '../utils/describeRustBinEnd'
import { describeRustBinReplayRow } from '../utils/describeRustBinReplay'
import { evaluateRustBinCapture } from '../utils/evaluateRustBinCapture'
import {
  acceptRustBinEntry,
  newNodeServerJournalProgress,
} from '../utils/nodeServerJournalRules'
import { publicRustBinConfigurationHash } from '../utils/prepareRustBinStudy'
import { startRustBinHistory } from '../utils/startRustBinHistory'

import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { RUST_BIN_FIXTURE_SOURCE } from './utils/rustBinHarness'

const SOURCE_HASH = sha256(RUST_BIN_FIXTURE_SOURCE)

function sampleConfiguration(
  overrides: Partial<RustBinConfiguration> = {},
): RustBinConfiguration {
  return {
    version: 1,
    adapter: 'cargo-bin',
    book: {
      bookId: 'cli',
      revision: 1,
      nodeId: 'run-cli',
      anchorIndex: 0,
    },
    package: 'fallow-cli',
    bin: 'fallow',
    args: ['list', '--token', 'secret-token-value-99', 'raw-positional-arg'],
    cwd: 'crates/cli',
    source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
    inspections: [{ path: 'count', mode: 'value', required: true }],
    additionalStops: [
      {
        path: 'src/main.rs',
        hash: SOURCE_HASH,
        line: 8,
        column: 5,
        anchorIndex: 0,
        inspections: [{ path: 'total', mode: 'value', required: true }],
      },
    ],
    ...overrides,
  }
}

test('rust-bin history header omits raw positional CLI arguments on disk and persists argCount and configurationHash', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const config = sampleConfiguration()
  const configurationHash = publicRustBinConfigurationHash(config)

  // Act
  const begun = await startRustBinHistory({
    repository,
    workspace: learningDirectory,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 16, 2, 0, 0),
      question: 'Explain fallow list CLI path',
      configuration: config,
      configurationHash,
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  const studyId = `${instanceId}_${runId}`
  begun.recorder.sink.target(0, {
    packageName: 'fallow-cli',
    binName: 'fallow',
    cwd: 'crates/cli',
    toolchain: {
      cargoVersion: 'cargo 1.100.0 (abc 2026-11-05)',
      rustcVersion: 'rustc 1.100.0 (def 2026-11-09)',
      lldbDapVersion: 'LLVM version 21.0.0',
    },
    prettyPrintersLoaded: true,
  })
  begun.recorder.sink.output(5, 'stdout', '{"files":[]}\n')
  begun.recorder.sink.stop(
    10,
    1,
    {
      stopIndex: 0,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
      frame: { name: 'fallow_cli::list::run_list', line: 3, column: 5 },
      facts: [{ path: 'count', mode: 'value', display: '21', type: 'usize' }],
      unavailableFacts: [],
      capturedAtMs: 10,
    },
    {
      version: 1,
      frames: [
        {
          name: 'fallow_cli::list::run_list',
          line: 3,
          column: 5,
          source: {
            name: 'src/main.rs',
            text: RUST_BIN_FIXTURE_SOURCE,
            hash: SOURCE_HASH,
            line: 3,
          },
          scopes: [{ name: 'Locals', variables: [0] }],
        },
      ],
      variables: [{ name: 'count', value: '21', type: 'usize', children: [] }],
      limitations: [],
    },
  )
  begun.recorder.sink.stop(
    15,
    2,
    {
      stopIndex: 1,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 8, column: 5 },
      frame: { name: 'fallow::main', line: 8, column: 5 },
      facts: [{ path: 'total', mode: 'value', display: '42', type: 'usize' }],
      unavailableFacts: [],
      capturedAtMs: 15,
    },
    {
      version: 1,
      frames: [
        {
          name: 'fallow::main',
          line: 8,
          column: 5,
          source: {
            name: 'src/main.rs',
            text: RUST_BIN_FIXTURE_SOURCE,
            hash: SOURCE_HASH,
            line: 8,
          },
          scopes: [{ name: 'Locals', variables: [0] }],
        },
      ],
      variables: [{ name: 'total', value: '42', type: 'usize', children: [] }],
      limitations: [],
    },
  )
  // Non-zero exit code 2 is an observed result of the binary and seals complete.
  begun.recorder.sink.end(20, {
    kind: 'exited',
    exitCode: 2,
    stopsReached: [0, 1],
    stopsNotReached: [],
  })
  await begun.recorder.seal(undefined, 10_000)

  const headerDisk = await readFile(
    join(learningDirectory, RUST_BIN_HISTORY_DIRECTORY, studyId, 'header.json'),
    'utf8',
  )
  const journalDisk = await readFile(
    join(
      learningDirectory,
      RUST_BIN_HISTORY_DIRECTORY,
      studyId,
      'events.jsonl',
    ),
    'utf8',
  )
  const summary = await repository.rustBinHistories.summarize(studyId)

  // Assert
  const parsedHeader = JSON.parse(headerDisk) as { configurationHash?: string }
  assert.equal(parsedHeader.configurationHash, configurationHash)
  assert.equal(headerDisk.includes('secret-token-value-99'), false)
  assert.equal(headerDisk.includes('raw-positional-arg'), false)
  assert.equal(headerDisk.includes('"args"'), false)
  assert.equal(journalDisk.includes('secret-token-value-99'), false)
  assert.equal(journalDisk.includes('raw-positional-arg'), false)
  assert.equal(summary?.profile, 'rust-bin')
  assert.equal(summary?.status, 'complete')
  assert.equal(summary?.captureComplete, true)
  assert.equal(summary?.argCount, 4)
  assert.equal(summary?.cwd, 'crates/cli')
  assert.equal(summary?.packageName, 'fallow-cli')
  assert.equal(summary?.binName, 'fallow')
  assert.equal(summary?.endKind, 'exited')
  assert.equal(summary?.exitCode, 2)
  assert.equal(summary?.reachedStopCount, 2)
  assert.equal(summary?.declaredStopCount, 2)
  assert.deepEqual(summary?.captureMissing, [])
})

test('rustBinHistoryHeaderSchema rejects extra args property and invalid cwd traversal', () => {
  // Arrange
  const instanceId = randomUUID()
  const runId = randomUUID()
  const draft = buildRustBinHistoryHeader({
    workspaceKey: 'a'.repeat(64),
    instanceId,
    runId,
    createdAtMs: Date.UTC(2026, 11, 16),
    configuration: sampleConfiguration(),
    configurationHash: 'b'.repeat(64),
    repositoryRevision: { revision: 'unknown', dirty: false },
    hideRoots: (text) => text,
  })

  // Act / Assert
  assert.equal(
    rustBinHistoryHeaderSchema.safeParse({
      ...draft,
      formatVersion: 1,
      args: ['should-be-rejected'],
    }).success,
    false,
  )
  assert.equal(
    rustBinHistoryHeaderSchema.safeParse({
      ...draft,
      formatVersion: 1,
      cwd: '../outside',
    }).success,
    false,
  )
  assert.equal(
    rustBinHistoryHeaderSchema.safeParse({
      ...draft,
      formatVersion: 1,
    }).success,
    true,
  )
})

test('evaluateRustBinCapture reports structured partial reasons for stopped, failed, and unreached stops', () => {
  // Arrange
  const header = {
    declaredStops: [
      { path: 'src/main.rs', line: 3 },
      { path: 'src/main.rs', line: 8 },
    ],
  }

  // Act
  const stoppedReasons = evaluateRustBinCapture(header, [
    {
      type: 'end',
      sequence: 1,
      elapsedMs: 10,
      kind: 'stopped',
      stopsReached: [],
      stopsNotReached: [0, 1],
    },
  ])
  const failedReasons = evaluateRustBinCapture(header, [
    {
      type: 'end',
      sequence: 1,
      elapsedMs: 10,
      kind: 'failed',
      failure: { code: 'RUST_BIN_FAILED', reason: 'run-deadline' },
      stopsReached: [],
      stopsNotReached: [0, 1],
    },
  ])

  // Assert
  assert.deepEqual(
    stoppedReasons.map((reason) => reason.code),
    [
      'RUST_BIN_HISTORY_RUN_STOPPED',
      'RUST_BIN_HISTORY_STOP_NOT_REACHED',
      'RUST_BIN_HISTORY_STOP_NOT_REACHED',
    ],
  )
  assert.deepEqual(
    failedReasons.map((reason) => reason.code),
    [
      'RUST_BIN_HISTORY_RUN_FAILED',
      'RUST_BIN_HISTORY_STOP_NOT_REACHED',
      'RUST_BIN_HISTORY_STOP_NOT_REACHED',
    ],
  )
})

test('describeRunEnd and describeRustBinReplayRow use Rust binary wording distinct from Rust test wording', () => {
  // Arrange
  const stoppedEnd = {
    type: 'end' as const,
    sequence: 3,
    elapsedMs: 25,
    kind: 'stopped' as const,
    stopsReached: [0],
    stopsNotReached: [1],
  }
  const exitedEnd = {
    type: 'end' as const,
    sequence: 4,
    elapsedMs: 40,
    kind: 'exited' as const,
    exitCode: 2,
    stopsReached: [0, 1],
    stopsNotReached: [],
  }

  // Act / Assert
  assert.equal(
    describeRustBinEndHeadline(stoppedEnd),
    'Stopped by Codebook before the binary exited',
  )
  assert.equal(
    describeRunEndHeadline(stoppedEnd, 'rust-bin'),
    'Stopped by Codebook before the binary exited',
  )
  assert.equal(
    describeRunEndHeadline(stoppedEnd, 'rust-test'),
    'Stopped by Codebook before the test ended',
  )
  assert.deepEqual(describeRustBinEndRegion(stoppedEnd), {
    state: 'Stopped by Codebook before the binary exited',
    note: 'Stops not reached: 2.',
  })
  assert.equal(
    describeRunEndHeadline(exitedEnd, 'rust-bin'),
    'Exited with code 2',
  )
  assert.deepEqual(describeRunEndRegion(exitedEnd, 'rust-bin'), {
    state: 'Exited with code 2',
  })
  assert.equal(
    describeRustBinReplayRow({
      studyId: 'a_b',
      createdAt: '2026-12-16T02:00:00.000Z',
      profile: 'rust-bin',
      status: 'complete',
      verification: 'verified',
      question: 'Explain fallow list',
      title: 'Fallow list command',
      packageName: 'fallow-cli',
      binName: 'fallow',
      cwd: '.',
      argCount: 2,
      endKind: 'exited',
      exitCode: 0,
      declaredStopCount: 2,
      reachedStopCount: 2,
      stopCount: 2,
      captureComplete: true,
      captureMissing: [],
      captureMissingCount: 0,
      learningCoverage: 'complete',
      learningMissing: [],
      learningMissingCount: 0,
      materialRevision: 1,
    }),
    'Fallow list command · Rust binary replay · fallow → exit code 0 · 2 of 2 stops · Saved',
  )
})

// protects=the replay of `nub run gret` shows the word the learner asked about, in the stop's value, the call stack and the output, and never the value of a secret flag; fails_when=either is read by the other's rule
test('rust-bin history keeps an ordinary argument readable and masks a secret one across chunked stdout/stderr and captured locals on disk and after reload', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const configuration = sampleConfiguration({
    args: ['list', '--format', 'json', '--token', 'demo-tok-val', 'gret'],
  })
  const begun = await startRustBinHistory({
    repository,
    workspace: learningDirectory,
    run: {
      instanceId,
      runId,
      createdAtMs: 1_700_000_000_000,
      question: 'Inspect lookup for gret with demo-tok-val',
      configuration,
      configurationHash: sha256('cfg-mask-opaque'),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  const { recorder } = begun

  // Act — send the secret split across two coalesced chunks on stdout and stderr, plus inside stop facts and locals snapshot
  recorder.sink.target(5, {
    packageName: 'fallow-cli',
    binName: 'fallow',
    cwd: 'crates/cli',
    toolchain: { cargoVersion: 'cargo 1.100.0' },
    prettyPrintersLoaded: true,
  })
  recorder.sink.output(10, 'stdout', 'list json gret tok=demo-')
  recorder.sink.output(12, 'stdout', 'tok-val\n')
  recorder.sink.output(14, 'stderr', 'warn demo-tok')
  recorder.sink.output(15, 'stderr', '-val\n')
  recorder.sink.stop(
    20,
    1,
    {
      stopIndex: 0,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
      frame: { name: 'lookup_customer', line: 3, column: 5 },
      facts: [
        {
          path: 'customer_id',
          mode: 'value',
          display: '"gret demo-tok-val"',
          type: 'String',
        },
      ],
      unavailableFacts: [],
      capturedAtMs: 20,
    },
    {
      version: 1,
      frames: [
        {
          name: 'lookup(gret)',
          line: 3,
          column: 5,
          source: {
            name: 'src/main.rs',
            text: RUST_BIN_FIXTURE_SOURCE,
            hash: SOURCE_HASH,
            line: 3,
          },
          scopes: [{ name: 'Locals', variables: [0] }],
        },
      ],
      variables: [
        {
          name: 'customer_id',
          value: '"gret demo-tok-val"',
          type: 'String',
          children: [],
        },
      ],
      limitations: [],
    },
  )
  recorder.sink.end(30, {
    kind: 'exited',
    exitCode: 0,
    stopsReached: [0],
    stopsNotReached: [1],
  })
  await recorder.seal(undefined, 5_000)

  // Assert — inspect durable files on disk and reopened history
  const folder = join(learningDirectory, RUST_BIN_HISTORY_DIRECTORY, studyId)
  const headerRaw = await readFile(join(folder, 'header.json'), 'utf8')
  const eventsRaw = await readFile(join(folder, 'events.jsonl'), 'utf8')
  const reopened = await repository.rustBinHistories.read(studyId)
  const serializedReopened = JSON.stringify(reopened)
  assert.equal(headerRaw.includes('demo-tok-val'), false)
  assert.equal(headerRaw.includes('"args"'), false)
  assert.equal(eventsRaw.includes('demo-tok-val'), false)
  assert.equal(serializedReopened.includes('demo-tok-val'), false)
  assert.equal(eventsRaw.includes('list json gret tok=[masked]'), true)
  assert.equal(eventsRaw.includes('warn [masked]'), true)
  const reloadedStop = reopened.entries.find((entry) => entry.type === 'stop')
  assert.ok(reloadedStop && reloadedStop.type === 'stop')
  const customerLocal = reloadedStop.debuggerSnapshot.variables.find(
    (variable) => variable.name === 'customer_id',
  )
  assert.equal(customerLocal?.value, '"gret [masked]"')
  assert.equal(reloadedStop.debuggerSnapshot.frames[0]?.name, 'lookup(gret)')
})

test('rust-bin journal rules reject out-of-range, overlapping, duplicate, or hit-contradicting end stop lists while allowing repeated hits and uncaptured runtime hits', () => {
  const header = {
    declaredStops: [
      { path: 'src/main.rs', line: 3 },
      { path: 'src/main.rs', line: 8 },
    ],
  }
  const sourceEntry = {
    type: 'source' as const,
    sequence: 1,
    elapsedMs: 1,
    path: 'src/main.rs',
    hash: SOURCE_HASH,
    text: RUST_BIN_FIXTURE_SOURCE,
  }
  const stopEntry = (sequence: number, hit: number) => ({
    type: 'stop' as const,
    sequence,
    elapsedMs: 5 + sequence,
    declaredStopIndex: 0,
    hit,
    generation: sequence,
    source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
    frame: { name: 'main' },
    facts: {},
    unavailable: [],
    debuggerSnapshot: {
      version: 1 as const,
      frames: [],
      variables: [],
      limitations: [],
    },
  })

  // Out-of-declaration stop index rejected
  const p1 = newNodeServerJournalProgress()
  assert.throws(
    () =>
      acceptRustBinEntry(
        p1,
        {
          type: 'end',
          sequence: 1,
          elapsedMs: 10,
          kind: 'exited',
          exitCode: 0,
          stopsReached: [2],
          stopsNotReached: [],
        },
        header,
      ),
    /undeclared reached stop/,
  )

  // Overlap between stopsReached and stopsNotReached rejected
  const p2 = newNodeServerJournalProgress()
  assert.throws(
    () =>
      acceptRustBinEntry(
        p2,
        {
          type: 'end',
          sequence: 1,
          elapsedMs: 10,
          kind: 'exited',
          exitCode: 0,
          stopsReached: [0],
          stopsNotReached: [0, 1],
        },
        header,
      ),
    /both reached and not reached/,
  )

  // Claiming stop 0 not reached after recording a stop 0 hit rejected
  const p3 = newNodeServerJournalProgress()
  acceptRustBinEntry(p3, sourceEntry, header)
  acceptRustBinEntry(p3, stopEntry(2, 1), header)
  assert.throws(
    () =>
      acceptRustBinEntry(
        p3,
        {
          type: 'end',
          sequence: 3,
          elapsedMs: 10,
          kind: 'exited',
          exitCode: 0,
          stopsReached: [],
          stopsNotReached: [0, 1],
        },
        header,
      ),
    /recorded hits as not reached/,
  )

  // Repeated hits on stop 0 AND a runtime-reached stop 1 lacking durable capture are both accepted
  const p4 = newNodeServerJournalProgress()
  acceptRustBinEntry(p4, sourceEntry, header)
  acceptRustBinEntry(p4, stopEntry(2, 1), header)
  acceptRustBinEntry(p4, stopEntry(3, 2), header)
  acceptRustBinEntry(
    p4,
    {
      type: 'end',
      sequence: 4,
      elapsedMs: 20,
      kind: 'exited',
      exitCode: 0,
      stopsReached: [0, 1],
      stopsNotReached: [],
    },
    header,
  )
  assert.equal(p4.hasEnd, true)
})

test('publicRustBinConfigurationHash is independent of raw CLI args and 1-char CLI args never expand or desync verified .rs source paths', async (context) => {
  // Arrange — Part 1: two configs differing only in raw args (same argCount) produce the exact same public configurationHash
  const configA = sampleConfiguration({ args: ['--token', 'alpha-secret'] })
  const configB = sampleConfiguration({ args: ['--token', 'beta-secret'] })
  const configDifferentCount = sampleConfiguration({ args: ['list'] })

  // Act
  const hashA = publicRustBinConfigurationHash(configA)
  const hashB = publicRustBinConfigurationHash(configB)
  const hashDiffCount = publicRustBinConfigurationHash(configDifferentCount)
  const rawHashA = sha256(JSON.stringify(configA))

  // Assert
  assert.equal(hashA, hashB)
  assert.notEqual(hashA, hashDiffCount)
  assert.notEqual(hashA, rawHashA)

  // Arrange — Part 2: 1-char opaque arg `'x'` with 77-char `.rs` path (`src/xxx...xxx.rs`)
  const { repository, learningDirectory } = await openServerRepository(context)
  const longPath = `src/${'x'.repeat(70)}.rs`
  const longConfig = sampleConfiguration({
    args: ['--token', 'x'],
    source: { path: longPath, hash: SOURCE_HASH, line: 3, column: 5 },
    additionalStops: [],
  })
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`

  // Act — start, record stop/output, seal, and read back
  const begun = await startRustBinHistory({
    repository,
    workspace: learningDirectory,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 16),
      question: 'Trace x path',
      configuration: longConfig,
      configurationHash: publicRustBinConfigurationHash(longConfig),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  begun.recorder.sink.target(1, {
    packageName: 'fallow-cli',
    binName: 'fallow',
    cwd: 'crates/cli',
    toolchain: { cargoVersion: 'cargo 1.100.0' },
    prettyPrintersLoaded: true,
  })
  begun.recorder.sink.output(5, 'stdout', 'val=x\n')
  begun.recorder.sink.stop(
    10,
    1,
    {
      stopIndex: 0,
      source: { path: longPath, hash: SOURCE_HASH, line: 3, column: 5 },
      frame: { name: 'main', line: 3, column: 5 },
      facts: [{ path: 'v', mode: 'value', display: '"x"', type: '&str' }],
      unavailableFacts: [],
      capturedAtMs: 10,
    },
    {
      version: 1,
      frames: [
        {
          name: 'main',
          line: 3,
          column: 5,
          source: {
            name: longPath,
            text: RUST_BIN_FIXTURE_SOURCE,
            hash: SOURCE_HASH,
            line: 3,
          },
          scopes: [{ name: 'Locals', variables: [0] }],
        },
      ],
      variables: [{ name: 'v', value: '"x"', type: '&str', children: [] }],
      limitations: [],
    },
  )
  begun.recorder.sink.end(20, {
    kind: 'exited',
    exitCode: 0,
    stopsReached: [0],
    stopsNotReached: [],
  })
  await begun.recorder.seal(undefined, 10_000)

  // Assert — header, stop, source, and top-frame snapshot all keep exact 77-char path while output/locals mask `'x'`
  const loaded = await repository.rustBinHistories.read(studyId)
  assert.equal(loaded.header.declaredStops[0]?.path, longPath)
  assert.equal(loaded.header.sourceHashes[0]?.path, longPath)
  const stop = loaded.entries.find((entry) => entry.type === 'stop')
  const source = loaded.entries.find((entry) => entry.type === 'source')
  const out = loaded.entries.find((entry) => entry.type === 'output')
  assert.ok(stop && stop.type === 'stop')
  assert.ok(source && source.type === 'source')
  assert.ok(out && out.type === 'output')
  assert.equal(stop.source.path, longPath)
  assert.equal(source.path, longPath)
  assert.equal(stop.debuggerSnapshot.frames[0]?.source?.name, longPath)
  assert.equal(out.text, 'val=[masked]\n')
  assert.equal(stop.debuggerSnapshot.variables[0]?.value, '"[masked]"')
})
