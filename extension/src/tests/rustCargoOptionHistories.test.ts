import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import type { RustBinConfiguration } from '../rustBinConfigSchemas'
import { rustBinHistoryHeaderSchema } from '../rustBinHistorySchemas'
import type { RustCargoOptions } from '../rustCargoOptionSchemas'
import { rustTestHistoryHeaderSchema } from '../rustTestHistorySchemas'
import { STUDY_STYLES } from '../ui/constants'
import { buildServerReplayModel } from '../utils/buildServerReplayModel'
import { describeRustBinReplayRow } from '../utils/describeRustBinReplay'
import { startRustBinHistory } from '../utils/startRustBinHistory'
import { startRustTestHistory } from '../utils/startRustTestHistory'
import { testOutputHtml } from '../utils/testOutputHtml'

import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { rustTestConfiguration } from './utils/rustTestHistoryFixture'
import { VERDICTS, viewAt } from './utils/serverReplayModelOf'

/** The start bound of a history on a busy machine. */
const START_BOUND_MS = 60_000

const BIN_CONFIGURATION: RustBinConfiguration = {
  version: 1,
  adapter: 'cargo-bin',
  book: { bookId: 'cli', revision: 1, nodeId: 'run-cli', anchorIndex: 0 },
  package: 'pantry_reader',
  args: [],
  cwd: '.',
  source: {
    path: 'crates/pantry_reader/examples/parser.rs',
    hash: 'a'.repeat(64),
    line: 3,
    column: 5,
  },
  inspections: [{ path: 'count', mode: 'value', required: true }],
}

/** The identity and the fixed answers both starts take. */
function startOf<Configuration>(
  learningDirectory: string,
  configuration: Configuration,
) {
  return {
    workspace: learningDirectory,
    run: {
      instanceId: randomUUID(),
      runId: randomUUID(),
      createdAtMs: Date.UTC(2026, 11, 25),
      question: 'What does this run do?',
      configuration,
      configurationHash: 'c'.repeat(64),
    },
    hideRoots: (text: string) => text,
    describeCause: (error: unknown) => String(error),
    startBoundMs: START_BOUND_MS,
  }
}

/** Reads the header a started history wrote. */
async function readHeader(directory: string, studyId: string) {
  return JSON.parse(
    await readFile(join(directory, studyId, 'header.json'), 'utf8'),
  ) as Record<string, unknown>
}

/** Records a Rust test with the given Cargo options and returns the header on disk. */
async function testHeaderWith(
  context: Parameters<typeof openServerRepository>[0],
  options: RustCargoOptions,
) {
  const { repository, learningDirectory } = await openServerRepository(context)
  const { features, ...rest } = options
  const start = startOf(learningDirectory, {
    ...rustTestConfiguration(1, 'src/near_misses.rs'),
    ...rest,
    ...(features ? { features: [...features] } : {}),
  })
  const begun = await startRustTestHistory({ repository, ...start })
  assert.ok('recorder' in begun)
  // Read before the seal, which removes a history that recorded nothing.
  const header = await readHeader(
    join(learningDirectory, 'rust-tests.v1'),
    `${start.run.instanceId}_${start.run.runId}`,
  )
  await begun.recorder.seal(undefined, START_BOUND_MS)
  return header
}

// protects=a history without the new fields is byte for byte what an earlier Codebook reads; fails_when=every history takes the new format, or an unused field is written
test('a Rust test history without Cargo options keeps format 1 and names none', async (context) => {
  // Act
  const header = await testHeaderWith(context, { allFeatures: false })

  // Assert
  assert.equal(header.formatVersion, 1)
  assert.deepEqual(
    ['cargoFolder', 'features', 'allFeatures', 'noDefaultFeatures'].filter(
      (field) => field in header,
    ),
    [],
  )
})

// protects=the replay of a run in a vendored workspace says how Cargo was called, and an earlier Codebook leaves the history alone instead of misreading it; fails_when=the options are lost or written under format 1
test('a Rust test history with Cargo options takes format 2 and names them', async (context) => {
  // Act
  const header = await testHeaderWith(context, {
    cargoFolder: 'vendor/clay',
    features: ['runtime'],
    noDefaultFeatures: true,
  })

  // Assert
  assert.equal(header.formatVersion, 2)
  assert.equal(header.cargoFolder, 'vendor/clay')
  assert.deepEqual(header.features, ['runtime'])
  assert.equal(header.noDefaultFeatures, true)
  assert.equal('allFeatures' in header, false)
  assert.equal(rustTestHistoryHeaderSchema.safeParse(header).success, true)
})

// protects=no credential-shaped name of a folder or a feature is stored, as in every other recorded path; fails_when=the options are copied into the header as they were declared, before anything has validated them
test('a credential in a Cargo folder or feature is masked in the header', async (context) => {
  // Arrange
  const token = `ghp_${'a1B2'.repeat(9)}`

  // Act
  const header = await testHeaderWith(context, {
    cargoFolder: `${token}/engine`,
    features: [token, 'runtime'],
  })

  // Assert
  assert.equal(header.cargoFolder, '[masked]/engine')
  assert.deepEqual(header.features, ['[masked]', 'runtime'])
  assert.equal(rustTestHistoryHeaderSchema.safeParse(header).success, true)
})

// protects=a header whose format and fields disagree is no header this version wrote; fails_when=either is accepted with the other's format
test('a Rust header whose format does not fit its options is refused', async (context) => {
  // Arrange
  const plain = await testHeaderWith(context, {})
  const withFolder = { ...plain, cargoFolder: 'vendor/clay' }

  // Act
  const accepted = [
    plain,
    { ...plain, formatVersion: 2 },
    withFolder,
    { ...withFolder, formatVersion: 2 },
  ].map((header) => rustTestHistoryHeaderSchema.safeParse(header).success)

  // Assert
  assert.deepEqual(accepted, [true, false, false, true])
})

// protects=a saved run of an example, and the folder and features it was built with, are told from other runs in the Learning Library and in the reopened replay; fails_when=the header loses them, the row or the pane names a binary, the pane hides how it was built, or a long list pushes the result out of view
test('a run of an example is recorded, listed and reopened as one with its Cargo options', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(context)
  const start = startOf(learningDirectory, {
    ...BIN_CONFIGURATION,
    example: 'parser',
    cargoFolder: 'crates/tools',
    features: ['serialize'],
  })

  // Act
  const begun = await startRustBinHistory({ repository, ...start })
  assert.ok('recorder' in begun)
  begun.recorder.sink.target(0, {
    packageName: 'pantry_reader',
    binName: 'parser',
    cwd: '.',
    toolchain: {},
    prettyPrintersLoaded: true,
  })
  begun.recorder.sink.end(20, {
    kind: 'exited',
    exitCode: 0,
    stopsReached: [],
    stopsNotReached: [0],
  })
  await begun.recorder.seal(undefined, START_BOUND_MS)
  const header = await readHeader(
    join(learningDirectory, 'rust-bins.v1'),
    `${start.run.instanceId}_${start.run.runId}`,
  )
  const [summary] = (await repository.listByProfile()).rustBins
  // The replay as it opens after a restart: from the files alone.
  const model = buildServerReplayModel(
    await repository.rustBinHistories.read(header.studyId as string),
    VERDICTS,
  )
  const view = viewAt(model, model.events.at(-1)?.sequence ?? 0)
  const pane = testOutputHtml(view, 'nonce', 'study')

  // Assert
  assert.equal(header.formatVersion, 2)
  assert.equal(header.declaredExample, 'parser')
  assert.equal('declaredBin' in header, false)
  assert.equal(rustBinHistoryHeaderSchema.safeParse(header).success, true)
  assert.ok(summary)
  assert.match(
    describeRustBinReplayRow(summary),
    / · Rust binary replay · example parser → exit code 0 · /,
  )
  assert.equal(view.name, 'Rust binary replay · example parser')
  assert.deepEqual(view.request, {
    line: 'example parser',
    claim: 'Built in Cargo folder crates/tools with features serialize',
  })
  assert.match(
    pane,
    /<section id="test-output-request" class="server-region"><p [^>]*>example parser<\/p><p [^>]*>Built in Cargo folder crates\/tools with features serialize<\/p>/,
  )
  // 32 long feature names filled the whole pane (792 of 663 px in Chrome): they scroll in a box of their own, which is a tab stop while it does.
  assert.match(
    STUDY_STYLES,
    /#test-output-request-claim\{max-height:20vh;overflow:auto;/,
  )
  assert.equal(pane.includes("('test-output-request-claim');"), true)
})
