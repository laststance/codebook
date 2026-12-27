import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

import type { NodeHistoryRepository } from '../../nodeHistoryRepository'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { RustBinConfiguration } from '../../rustBinConfigSchemas'
import { startRustBinHistory } from '../../utils/startRustBinHistory'

import { scriptMaterialCiting } from './nodeScriptHistoryFixture'
import { RUST_BIN_FIXTURE_SOURCE } from './rustBinHarness'

const SOURCE_HASH = sha256(RUST_BIN_FIXTURE_SOURCE)

/** Saves a sealed run of a Rust binary with one line of output, two stops and the chat's explanation of both and of the end. Called by the window tests of a Rust binary's replay and of every kind of replay. @example await createSealedRustBinReplay(repositoryOf(harness), harness.directory) */
export async function createSealedRustBinReplay(
  repository: NodeHistoryRepository,
  workspace: string,
  exitCode = 0,
) {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const studyId = `${instanceId}_${runId}`
  const configuration: RustBinConfiguration = {
    version: 1,
    adapter: 'cargo-bin',
    book: { bookId: 'cli', revision: 1, nodeId: 'run-cli', anchorIndex: 0 },
    package: 'fallow-cli',
    bin: 'fallow',
    args: ['list', '--secret', 'never-on-disk'],
    cwd: '.',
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
  }
  const begun = await startRustBinHistory({
    repository,
    workspace,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 16, 2, 0, 0),
      question: 'How does fallow list run?',
      configuration,
      configurationHash: sha256(JSON.stringify(configuration)),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  begun.recorder.sink.target(0, {
    packageName: 'fallow-cli',
    binName: 'fallow',
    cwd: '.',
    toolchain: { cargoVersion: 'cargo 1.100.0 (abc 2026-11-05)' },
    prettyPrintersLoaded: true,
  })
  begun.recorder.sink.output(10, 'stdout', 'total=42\n')
  begun.recorder.sink.stop(
    20,
    1,
    {
      stopIndex: 0,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 3, column: 5 },
      frame: { name: 'fallow_cli::run_cli', line: 3, column: 5 },
      facts: [{ path: 'count', mode: 'value', display: '21', type: 'usize' }],
      unavailableFacts: [],
      capturedAtMs: 20,
    },
    {
      version: 1,
      frames: [
        {
          name: 'fallow_cli::run_cli',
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
      limitations: ['Values were recorded for the stopped function only.'],
    },
  )
  begun.recorder.sink.stop(
    30,
    2,
    {
      stopIndex: 1,
      source: { path: 'src/main.rs', hash: SOURCE_HASH, line: 8, column: 5 },
      frame: { name: 'fallow::main', line: 8, column: 5 },
      facts: [{ path: 'total', mode: 'value', display: '42', type: 'usize' }],
      unavailableFacts: [],
      capturedAtMs: 30,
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
      limitations: ['Values were recorded for the stopped function only.'],
    },
  )
  begun.recorder.sink.end(40, {
    kind: 'exited',
    exitCode,
    stopsReached: [0, 1],
    stopsNotReached: [],
  })
  await begun.recorder.seal(undefined, 10_000)
  const { entries } = await repository.rustBinHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')
  const output = entries.find((entry) => entry.type === 'output')!
  const end = entries.find((entry) => entry.type === 'end')!
  await repository.rustBinHistories.saveLearningMaterial(
    studyId,
    0,
    scriptMaterialCiting([
      { type: 'stop', sequence: stops[0]!.sequence, sourceHash: SOURCE_HASH },
      { type: 'stop', sequence: stops[1]!.sequence, sourceHash: SOURCE_HASH },
      { type: 'end', sequence: end.sequence },
    ]),
  )
  return { studyId, stops, output, end }
}
