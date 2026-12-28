import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { promisify } from 'node:util'

import { SWIFT_TEST_PROFILE } from '../../constants'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import {
  type SwiftTestConfiguration,
  swiftTestConfigSchema,
} from '../../swiftTestConfigSchemas'
import { createHarness } from '../helpers'

import { FakeSwiftTestRuntime } from './fakeSwiftTestRuntime'
import { openServerRepository } from './nodeServerHistoryFixture'
import {
  SWIFT_COMMAND,
  SWIFT_PRICE_SOURCE,
  SWIFT_TESTS_SOURCE,
} from './swiftRepositoryFixture'

const executeFile = promisify(execFile)
const PRICE_HASH = sha256(SWIFT_PRICE_SOURCE)

/** A declaration of test `P2` with stops on lines 7 and 8 of `Sources/Price.swift`, cited by the article {@link createSwiftTestHarness} publishes. */
export function swiftTestDeclaration(): SwiftTestConfiguration {
  return swiftTestConfigSchema.parse({
    version: 1,
    adapter: 'swiftc-command',
    book: { bookId: 'prices', revision: 1, nodeId: 'discount', anchorIndex: 0 },
    command: 'scripts/unit-tests',
    testFile: 'Tests/main.swift',
    testHash: sha256(SWIFT_TESTS_SOURCE),
    testName: 'P2',
    testLine: 13,
    source: {
      path: 'Sources/Price.swift',
      hash: PRICE_HASH,
      line: 7,
      column: 5,
    },
    inspections: [{ path: 'price.amount', mode: 'value', required: true }],
    additionalStops: [
      {
        path: 'Sources/Price.swift',
        hash: PRICE_HASH,
        line: 8,
        column: 5,
        anchorIndex: 0,
        inspections: [{ path: 'cut', mode: 'value', required: true }],
      },
    ],
  })
}

/** A declaration of a package's test with the stops of {@link swiftTestDeclaration}. */
export function swiftPackageTestDeclaration(): SwiftTestConfiguration {
  const { version, book, source, inspections, additionalStops } =
    swiftTestDeclaration()
  return swiftTestConfigSchema.parse({
    version,
    adapter: 'swift-package',
    book,
    packageRoot: 'packages/pricing',
    testName: 'PriceTests.DiscountTests/testCutsPrice',
    source,
    inspections,
    additionalStops,
  })
}

/**
 * Opens a service over a repository that holds the Swift fixture and one published article, with learning storage, and a fake run in place of the owned one.
 * Called by the `swift-test` service and Save tests.
 * @param context - The test whose end closes everything.
 * @param options - Harness options, such as the clock.
 * @returns The harness, the learning repository and `start`, which starts one run and returns its record and fake.
 * @example const { start } = await createSwiftTestHarness(context); const { run } = await start()
 */
export async function createSwiftTestHarness(
  context: TestContext,
  options: Parameters<typeof createHarness>[0] = {},
) {
  const harness = await createHarness(options)
  context.after(() => harness.close())
  const { service, directory } = harness
  const files = {
    'Sources/Price.swift': SWIFT_PRICE_SOURCE,
    'Tests/main.swift': SWIFT_TESTS_SOURCE,
    'scripts/unit-tests': SWIFT_COMMAND,
  }
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(directory, path, '..'), { recursive: true })
    await writeFile(join(directory, path), text)
  }
  await executeFile('git', ['add', '--', ...Object.keys(files)], {
    cwd: directory,
  })
  await service.repository!.publish({
    bookId: 'prices',
    expectedRevision: 0,
    key: 'prices',
    document: {
      title: 'Prices',
      summary: 'How a discount cuts a price.',
      nodes: [
        {
          id: 'discount',
          title: 'Discount',
          sections: [{ title: 'Discount', text: 'Source-derived overview.' }],
          anchors: [
            {
              path: 'Sources/Price.swift',
              hash: PRICE_HASH,
              startLine: 1,
              endLine: 9,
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
  async function start({ key = 'first', confirms = true } = {}) {
    const run = new FakeSwiftTestRuntime()
    service.environment.createSwiftTestRun = async (input) => {
      run.onConfirmed = input.onConfirmed
      return run
    }
    const receipt = service.start({
      instanceId: service.instanceId,
      profile: SWIFT_TEST_PROFILE,
      key,
      configuration: swiftTestDeclaration(),
    })
    const record = service.record(receipt)
    if (confirms) {
      run.answer.resolve(true)
      await record.preparation
    } else
      await waitUntil(
        () => run.view().state === 'confirming',
        'the run asks the learner',
      )
    return { run, record, studyId: `${service.instanceId}_${record.id}` }
  }
  return { harness, service, repository, learningDirectory, start }
}
