import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'

import { PHP_TEST_PROFILE } from '../../constants'
import type { NodeHistoryRepository } from '../../nodeHistoryRepository'
import {
  type PhpTestConfiguration,
  phpTestConfigSchema,
} from '../../phpTestConfigSchemas'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { startPhpTestHistory } from '../../utils/startPhpTestHistory'
import { createHarness } from '../helpers'

import {
  FakePhpTestRuntime,
  PHP_CART_HASH,
  PHP_CART_SOURCE,
  PHP_CART_TEST_SOURCE,
  phpMaskOf,
} from './fakePhpTestRuntime'
import { openServerRepository } from './nodeServerHistoryFixture'
import { phpTestDeclaration } from './phpTestFixture'

const executeFile = promisify(execFile)

/** A declaration of `CartTest::testTotal` with stops on lines 12 and 14 of `src/Cart.php`, cited by the article {@link createPhpTestHarness} publishes. */
export function phpCartDeclaration(
  changes: Record<string, unknown> = {},
): PhpTestConfiguration {
  return phpTestConfigSchema.parse(
    phpTestDeclaration({
      source: {
        path: 'src/Cart.php',
        hash: PHP_CART_HASH,
        line: 12,
        column: 9,
      },
      inspections: [{ path: '$price', mode: 'value', required: true }],
      additionalStops: [
        {
          path: 'src/Cart.php',
          hash: PHP_CART_HASH,
          line: 14,
          column: 9,
          anchorIndex: 0,
          inspections: [
            { path: '$this->total', mode: 'value', required: true },
          ],
        },
      ],
      ...changes,
    }),
  )
}

/**
 * Records one `php-test` run without PHP and seals its history, in the way the service does.
 * Called by the history and replay tests.
 * @param repository - Where the history goes.
 * @param folder - The project's folder, which the mask hides.
 * @param options - The secrets the run's mask knows, what the declaration and the question say, and what the run does before it is sealed.
 * @returns The study's id.
 * @example await recordPhpTestRun(repository, folder, { drive: (run) => { run.pauseAt(0); run.exit(0) } })
 */
export async function recordPhpTestRun(
  repository: NodeHistoryRepository,
  folder: string,
  options: {
    secrets?: string[]
    question?: string
    changes?: Record<string, unknown>
    drive?: (run: FakePhpTestRuntime) => void
  } = {},
): Promise<string> {
  const instanceId = randomUUID()
  const runId = randomUUID()
  const {
    secrets = [],
    question = 'How does the cart add a price?',
    changes = {},
    drive = (run): void => {
      run.print('OK (1 test, 1 assertion)\n')
      run.pauseAt(0, { dataSet: '"one tea"' })
      run.pauseAt(1, { dataSet: '"one tea"' })
      run.exit(0)
    },
  } = options
  let seal = async (): Promise<unknown> => undefined
  const run = new FakePhpTestRuntime(
    async (mask) => {
      const begun = await startPhpTestHistory({
        repository,
        workspace: folder,
        mask,
        run: {
          instanceId,
          runId,
          createdAtMs: Date.UTC(2026, 11, 27, 2, 0, 0),
          question,
          configuration: phpCartDeclaration(changes),
          configurationHash: 'a'.repeat(64),
        },
        describeCause: (error) => String(error),
        startBoundMs: 60_000,
      })
      if (!('recorder' in begun)) throw new Error(begun.unavailable)
      seal = (): Promise<void> => begun.recorder.seal(undefined, 60_000)
      return begun.recorder.sink
    },
    phpMaskOf(secrets, folder),
  )
  run.answer.resolve(true)
  await run.prepare()
  drive(run)
  await seal()
  return `${instanceId}_${runId}`
}

/** Reads every file of a saved history, for a search over all that was written. */
export async function filesOfPhpHistory(
  learningDirectory: string,
  studyId: string,
): Promise<string> {
  const folder = join(learningDirectory, 'php-tests.v1', studyId)
  const files = await readdir(folder)
  const texts = await Promise.all(
    files.map((file) => readFile(join(folder, file), 'utf8')),
  )
  return texts.join('\n')
}

/**
 * Opens a service over a repository that holds the PHP fixture and one published article, with learning storage, and a stand-in in place of the owned run.
 * Called by the `php-test` service and Save tests.
 * @param context - The test whose end closes everything.
 * @param options - Harness options, such as the clock.
 * @returns The harness, the learning repository and `start`, which starts one run and returns its record and stand-in.
 * @example const { start } = await createPhpTestHarness(context); const { run } = await start()
 */
export async function createPhpTestHarness(
  context: TestContext,
  options: Parameters<typeof createHarness>[0] = {},
) {
  const harness = await createHarness(options)
  context.after(() => harness.close())
  const { service, directory } = harness
  const files = {
    'src/Cart.php': PHP_CART_SOURCE,
    'tests/CartTest.php': PHP_CART_TEST_SOURCE,
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  await executeFile('git', ['add', '--', ...Object.keys(files)], {
    cwd: directory,
  })
  await service.repository!.publish({
    bookId: 'cart-book',
    expectedRevision: 0,
    key: 'cart-article',
    document: {
      title: 'Cart',
      summary: 'How a cart adds prices.',
      nodes: [
        {
          id: 'total',
          title: 'The total of a cart',
          sections: [{ title: 'Total', text: 'Source-derived overview.' }],
          anchors: [
            {
              path: 'src/Cart.php',
              hash: PHP_CART_HASH,
              startLine: 1,
              endLine: 16,
            },
          ],
          observations: [],
        },
      ],
      edges: [],
    },
  })
  const { repository, learningDirectory } = await openServerRepository(context)
  service.oneTimeRunHistoryStartBoundMs = 60_000
  service.nodeHistoryRepository = repository
  service.nodeHistoryStore = repository.testHistories

  /** Starts one run; the learner confirms at once unless `confirms` is false. */
  async function start({
    key = 'first',
    confirms = true,
    secrets = [] as string[],
  } = {}) {
    let created: FakePhpTestRuntime | undefined
    service.environment.createPhpTestRun = async (input) => {
      created = new FakePhpTestRuntime(
        input.onConfirmed,
        phpMaskOf(secrets, directory),
      )
      if (confirms) created.answer.resolve(true)
      return created
    }
    const receipt = service.start({
      instanceId: service.instanceId,
      profile: PHP_TEST_PROFILE,
      key,
      configuration: phpCartDeclaration(),
    })
    const record = service.record(receipt)
    await waitUntil(
      () =>
        record.error !== undefined ||
        created?.view().state === (confirms ? 'running' : 'confirming'),
      confirms ? 'the test runs' : 'the run asks the learner',
    )
    if (!created) throw record.error ?? new Error('No run was created.')
    return {
      run: created,
      record,
      studyId: `${service.instanceId}_${record.id}`,
    }
  }
  return {
    harness,
    service,
    directory,
    repository,
    learningDirectory,
    start,
    /** The recorded header of a study. */
    headerOf: async (studyId: string) =>
      JSON.parse(
        await readFile(
          join(learningDirectory, 'php-tests.v1', studyId, 'header.json'),
          'utf8',
        ),
      ),
  }
}
