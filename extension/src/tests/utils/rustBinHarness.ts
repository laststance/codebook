import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { RUST_BIN_PROFILE } from '../../constants'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { StudyService } from '../../service'
import { createHarness } from '../helpers'

import { FakeRustBinRuntime } from './fakeRustBinRuntime'
import { openServerRepository } from './nodeServerHistoryFixture'

const executeFile = promisify(execFile)

/** Fixture binary source cited by the test article: stops on lines 3 and 8. */
export const RUST_BIN_FIXTURE_SOURCE = [
  'fn run_cli(count: usize) -> usize {',
  '    let doubled = count * 2;',
  '    doubled',
  '}',
  '',
  'fn main() {',
  '    let total = run_cli(21);',
  '    println!("total={total}");',
  '}',
  '',
].join('\n')

/** Tracks `src/main.rs` and publishes an immutable article citing lines 1..9 for `rust-bin` service tests. */
export async function publishRustBinArticle(harness: {
  directory: string
  service: StudyService
}) {
  await mkdir(join(harness.directory, 'src'), { recursive: true })
  await writeFile(
    join(harness.directory, 'src/main.rs'),
    RUST_BIN_FIXTURE_SOURCE,
  )
  await executeFile('git', ['add', '--', 'src/main.rs'], {
    cwd: harness.directory,
  })
  const hash = sha256(RUST_BIN_FIXTURE_SOURCE)
  await harness.service.repository!.publish({
    bookId: 'cli',
    expectedRevision: 0,
    key: 'cli-article',
    document: {
      title: 'CLI Binary',
      summary: 'How fixture-bin doubles its input count.',
      nodes: [
        {
          id: 'run-cli',
          title: 'Run CLI',
          sections: [
            { title: 'Run CLI', text: 'Source-derived binary overview.' },
          ],
          anchors: [{ path: 'src/main.rs', hash, startLine: 1, endLine: 9 }],
          observations: [],
        },
      ],
      edges: [],
    },
  })
  return {
    version: 1,
    adapter: 'cargo-bin',
    book: {
      bookId: 'cli',
      revision: 1,
      nodeId: 'run-cli',
      anchorIndex: 0,
    },
    package: 'fixture-cli',
    bin: 'fixture-bin',
    args: ['list', '--token', 'super-secret-value-42', 'positional-secret-xyz'],
    cwd: '.',
    source: { path: 'src/main.rs', hash, line: 3, column: 5 },
    inspections: [{ path: 'count', mode: 'value', required: true }],
    additionalStops: [
      {
        path: 'src/main.rs',
        hash,
        line: 8,
        column: 5,
        anchorIndex: 0,
        inspections: [{ path: 'total', mode: 'value', required: true }],
      },
    ],
  }
}

export async function createRustBinHarness(
  options: Parameters<typeof createHarness>[0] = {},
) {
  const harness = await createHarness(options)
  return { ...harness, configuration: await publishRustBinArticle(harness) }
}

export async function startFakeRustBinRun(
  harness: {
    service: StudyService
    configuration: Awaited<ReturnType<typeof publishRustBinArticle>>
  },
  options: { key?: string; run?: FakeRustBinRuntime; awaits?: boolean } = {},
) {
  const { service } = harness
  const run =
    options.run ??
    new FakeRustBinRuntime({
      cwd: harness.configuration.cwd,
      argCount: harness.configuration.args.length,
    })
  service.environment.createRustBinRun = async (...creation) => {
    run.onConfirmed = creation[5]
    return run
  }
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: RUST_BIN_PROFILE,
    key: options.key ?? 'first-bin',
    configuration: harness.configuration,
  })
  const record = service.record(receipt)
  if (options.awaits !== false) await record.preparation
  return { service, record, run, receipt }
}

const HISTORY_TEST_START_BOUND_MS = 60_000

export async function recordRustBinHistories(
  harness: { service: StudyService },
  context: Parameters<typeof openServerRepository>[0],
  options: { startBoundMs?: number; argCount?: number } = {},
) {
  const { repository, learningDirectory } = await openServerRepository(context)
  harness.service.nodeServerHistoryStartBoundMs =
    options.startBoundMs ?? HISTORY_TEST_START_BOUND_MS
  harness.service.nodeHistoryRepository = repository
  harness.service.nodeHistoryStore = repository.testHistories
  const run = new FakeRustBinRuntime({ argCount: options.argCount ?? 4 })
  run.sourceText = RUST_BIN_FIXTURE_SOURCE
  return { repository, learningDirectory, run }
}
