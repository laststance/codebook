import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import {
  ONE_TIME_RUN_HISTORY_START_BOUND_MS,
  RUST_TEST_PROFILE,
} from '../../constants'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { StudyService } from '../../service'
import { createHarness } from '../helpers'

import { FakeRustTestRuntime } from './fakeRustTestRuntime'
import { openServerRepository } from './nodeServerHistoryFixture'

const executeFile = promisify(execFile)

/** The crate file the article cites: `closest_match` on lines 1 to 4 and its unit test on lines 6 to 12. */
export const RUST_FIXTURE_SOURCE = [
  'pub fn closest_match(input: &str) -> usize {',
  '    let distance = input.len();',
  '    distance',
  '}',
  '',
  '#[cfg(test)]',
  'mod tests {',
  '    #[test]',
  '    fn closest_match_finds_typo() {',
  '        assert_eq!(super::closest_match("abc"), 3);',
  '    }',
  '}',
  '',
].join('\n')

/**
 * Tracks `src/lib.rs` in a harness's repository and publishes the book `crate` whose node `closest-match` cites the whole file, so a rust-test declaration over it pins as a real start does.
 * @param harness - A service harness ({@link createHarness}, or a reader harness built on it).
 * @returns A rust-test declaration that passes `rustTestConfigSchema`: stops on lines 3 and 10, one required value each.
 * @example const configuration = await publishRustArticle(harness)
 */
export async function publishRustArticle(harness: {
  directory: string
  service: StudyService
}) {
  await mkdir(join(harness.directory, 'src'), { recursive: true })
  await writeFile(join(harness.directory, 'src/lib.rs'), RUST_FIXTURE_SOURCE)
  await executeFile('git', ['add', '--', 'src/lib.rs'], {
    cwd: harness.directory,
  })
  const hash = sha256(RUST_FIXTURE_SOURCE)
  await harness.service.repository!.publish({
    bookId: 'crate',
    expectedRevision: 0,
    key: 'crate-article',
    document: {
      title: 'Crate',
      summary: 'How closest_match measures a typo.',
      nodes: [
        {
          id: 'closest-match',
          title: 'Closest match',
          sections: [
            { title: 'Closest match', text: 'Source-derived explanation.' },
          ],
          anchors: [{ path: 'src/lib.rs', hash, startLine: 1, endLine: 12 }],
          observations: [],
        },
      ],
      edges: [],
    },
  })
  return {
    version: 1,
    adapter: 'cargo-test',
    book: {
      bookId: 'crate',
      revision: 1,
      nodeId: 'closest-match',
      anchorIndex: 0,
    },
    testFile: 'src/lib.rs',
    testHash: hash,
    testName: 'tests::closest_match_finds_typo',
    source: { path: 'src/lib.rs', hash, line: 3, column: 5 },
    inspections: [{ path: 'distance', mode: 'value', required: true }],
    additionalStops: [
      {
        path: 'src/lib.rs',
        hash,
        line: 10,
        column: 9,
        anchorIndex: 0,
        inspections: [{ path: 'input', mode: 'value', required: true }],
      },
    ],
  }
}

/**
 * Creates the service harness with the published Rust article of {@link publishRustArticle}.
 * @param options - What {@link createHarness} takes (a test clock).
 * @returns The harness with `configuration`, the rust-test declaration over that article.
 * @example const harness = await createRustTestHarness()
 */
export async function createRustTestHarness(
  options: Parameters<typeof createHarness>[0] = {},
) {
  const harness = await createHarness(options)
  return { ...harness, configuration: await publishRustArticle(harness) }
}

/**
 * Starts a rust-test run on a service whose environment creates the given {@link FakeRustTestRuntime}, and waits for its preparation.
 * @param harness - The service and the declaration {@link publishRustArticle} gave.
 * @param options - The start key, the run to hand out (a new one by default) and whether to wait for the preparation (by default).
 * @returns The service, the run's record, the fake run and the start's receipt.
 * @example const { record, run } = await startFakeRustTestRun(harness)
 */
export async function startFakeRustTestRun(
  harness: {
    service: StudyService
    configuration: Awaited<ReturnType<typeof publishRustArticle>>
  },
  options: { key?: string; run?: FakeRustTestRuntime; awaits?: boolean } = {},
) {
  const { service } = harness
  const run = options.run ?? new FakeRustTestRuntime()
  // The run keeps the history sink the service hands it (the sixth argument), as the real run does; absent when no history started.
  service.environment.createRustTestRun = async (...creation) => {
    run.history = creation[5]
    return run
  }
  const receipt = service.start({
    instanceId: service.instanceId,
    profile: RUST_TEST_PROFILE,
    key: options.key ?? 'first',
    configuration: harness.configuration,
  })
  const record = service.record(receipt)
  if (options.awaits !== false) await record.preparation
  return { service, record, run, receipt }
}

/** The history start bound of a service test that needs its history: far above any load stall, so only a start that never answers runs unrecorded. */
const HISTORY_TEST_START_BOUND_MS = 60_000

/**
 * Gives a Rust test harness's service real learning storage, so a rust-test run it starts records its history in `rust-tests.v1/` of a fresh learning directory, and returns a fake run whose stops carry the article's real `src/lib.rs` text and hash.
 * Called by the service tests of the Rust history before {@link startFakeRustTestRun}.
 * @param harness - A harness from {@link createRustTestHarness}.
 * @param context - The test whose end removes the learning directory.
 * @returns The repository the service writes to, its learning directory and the fake run to start.
 * @example
 * const { repository, run } = await recordRustTestHistories(harness, context)
 * const { record } = await startFakeRustTestRun(harness, { run })
 */
export async function recordRustTestHistories(
  harness: { service: StudyService },
  context: Parameters<typeof openServerRepository>[0],
) {
  const { repository, learningDirectory } = await openServerRepository(context)
  // The production start bound (8 s) is wall-clock: storage under CPU load can stretch a start past it, and the run would read no history.
  if (
    harness.service.oneTimeRunHistoryStartBoundMs ===
    ONE_TIME_RUN_HISTORY_START_BOUND_MS
  )
    harness.service.oneTimeRunHistoryStartBoundMs = HISTORY_TEST_START_BOUND_MS
  harness.service.nodeHistoryRepository = repository
  harness.service.nodeHistoryStore = repository.testHistories
  const run = new FakeRustTestRuntime()
  run.sourceText = RUST_FIXTURE_SOURCE
  return { repository, learningDirectory, run }
}
