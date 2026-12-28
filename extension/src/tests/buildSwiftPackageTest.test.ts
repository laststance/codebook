import assert from 'node:assert/strict'
import { mkdtemp, realpath, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'

import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { BuildClock } from '../utils/buildProcessTypes'
import { buildSwiftPackageTest } from '../utils/buildSwiftPackageTest'
import { planSwiftPackageTest } from '../utils/planSwiftPackageTest'

import { createLibraryClock } from './utils/libraryRouteFixture'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  fakeDeveloperTools,
  type SwiftPackageRepository,
  swiftPackageRepository,
  type SwiftPmAnswer,
  swiftPmAnswering,
  writeTestBundle,
} from './utils/swiftPackageFixture'

const XCTEST_NAME = 'PriceTests.DiscountTests/testCutsPrice'
const SWIFT_TESTING_NAME = 'PriceTests.DiscountSuite/cutsPrice(percent:)'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

/** A folder that goes with the test. */
async function openFolder(): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-swift-tools-')),
  )
  cleanups.push(() => removeTestFolder(folder))
  return folder
}

/** What differs in one test's build. */
type PackageBuildOptions = {
  testName?: string
  /** Which developer tools the Mac has. */
  kind?: 'xcode' | 'command-line-tools'
  /** SwiftPM's answers, per command. */
  answers?: Record<string, SwiftPmAnswer>
  clock?: BuildClock
  /** Answers that need the repository's folder. */
  prepare?(repository: SwiftPackageRepository): Record<string, SwiftPmAnswer>
}

/** A build of the fixture's package with SwiftPM's answers told; the list names three tests unless `answers` says otherwise. */
async function packageBuild({
  testName = XCTEST_NAME,
  kind = 'xcode',
  answers = {},
  clock,
  prepare,
}: PackageBuildOptions = {}) {
  const repository = await swiftPackageRepository()
  cleanups.push(repository.remove)
  const tools = await fakeDeveloperTools(await openFolder(), kind)
  const productsFolder = join(repository.packageFolder, '.build/debug')
  const { signal } = new AbortController()
  const plan = await planSwiftPackageTest(
    repository.root,
    repository.declaration({ testName }),
    tools.developerDirectory,
    signal,
  )
  const swiftPm = swiftPmAnswering({
    'build --build-tests': {},
    'test list --skip-build': {
      stdout: `PriceTests.DiscountTests/testKeepsPrice\n${XCTEST_NAME}\n${SWIFT_TESTING_NAME}\n`,
    },
    'build --show-bin-path': { stdout: `${productsFolder}\n` },
    'package dump-package': { stdout: '{"name":"Pricing","platforms":[]}' },
    ...answers,
    ...prepare?.(repository),
  })
  const shown: string[] = []
  const build = () =>
    buildSwiftPackageTest(
      {
        plan,
        tools,
        environment: { PATH: '/usr/bin' },
        signal,
        onLine: (line) => shown.push(line),
      },
      { spawner: swiftPm.spawner, clock },
    )
  return { repository, tools, productsFolder, swiftPm, shown, build }
}

/** The error a refused build throws. */
async function refusalOf(work: Promise<unknown>): Promise<StudyError> {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'SWIFT_TEST_BUILD_FAILED')
  return error
}

// Protects from: the debugger starts all tests of the package, or none, because the runner is told of the test in other words than its own.
test('an XCTest test is run alone by xctest, on the bundle of its own test target', async () => {
  // Arrange
  const { build, productsFolder, tools, repository, swiftPm } =
    await packageBuild()
  const bundle = await writeTestBundle(productsFolder, 'PriceTests')
  await writeTestBundle(productsFolder, 'OtherTests')

  // Act
  const built = await build()

  // Assert
  assert.equal(
    built.executable,
    join(tools.developerDirectory, 'usr/bin/xctest'),
  )
  assert.deepEqual(built.args, [
    '-XCTest',
    'PriceTests.DiscountTests/testCutsPrice',
    join(productsFolder, 'PriceTests.xctest'),
  ])
  assert.equal(built.testBundle.path, bundle)
  assert.equal(built.environment.SWIFT_TESTING_ENABLED, '0')
  assert.match(
    built.environment.DYLD_FRAMEWORK_PATH ?? '',
    /Platforms\/MacOSX\.platform\/Developer\/Library\/Frameworks/,
  )
  assert.deepEqual(
    swiftPm.requests.map(({ executable, arguments: args, cwd }) => [
      executable,
      args.join(' '),
      cwd,
    ]),
    [
      ['/usr/bin/xcrun', 'swift build --build-tests', repository.packageFolder],
      [
        '/usr/bin/xcrun',
        'swift test list --skip-build',
        repository.packageFolder,
      ],
      [
        '/usr/bin/xcrun',
        'swift build --show-bin-path',
        repository.packageFolder,
      ],
    ],
  )
})

// Protects from: a filter that also takes a test whose name begins alike, or whose parentheses read as a pattern and match nothing.
test('a Swift Testing test is run alone by its helper, its name taken letter by letter', async () => {
  // Arrange
  const { build, productsFolder, tools } = await packageBuild({
    testName: SWIFT_TESTING_NAME,
  })
  const bundle = await writeTestBundle(productsFolder, 'PriceTests')

  // Act
  const built = await build()
  const filter = new RegExp(built.args[3] ?? '')

  // Assert
  assert.equal(
    built.executable,
    join(tools.toolchain, 'libexec/swift/pm/swiftpm-testing-helper'),
  )
  assert.deepEqual(built.args, [
    '--test-bundle-path',
    bundle,
    '--filter',
    '^PriceTests\\.DiscountSuite/cutsPrice\\(percent:\\)(?:/|$)',
    bundle,
    '--testing-library',
    'swift-testing',
  ])
  assert.equal(filter.test(`${SWIFT_TESTING_NAME}/Tests.swift:17:6`), true)
  assert.equal(filter.test(`${SWIFT_TESTING_NAME}Twice`), false)
  assert.equal(built.environment.SWIFT_TESTING_ENABLED, undefined)
})

// Protects from: two files with a private test of one name each: the name that Codebook itself suggested is taken for one of XCTest, whose runner finds nothing and says that all went well.
test('a Swift Testing test that shares its name with one of another file is run by its place in the source', async () => {
  // Arrange
  const names = [
    'PriceTests.cutsPrice()/Discounts.swift:3:2',
    'PriceTests.cutsPrice()/Sales.swift:4:2',
  ]
  const answers = { 'test list --skip-build': { stdout: names.join('\n') } }
  const { build, productsFolder, tools } = await packageBuild({
    testName: names[1],
    answers,
  })
  await writeTestBundle(productsFolder, 'PriceTests')
  const misspelled = await packageBuild({
    testName: 'PriceTests.cutsPrice()/Sales.swift:9:9',
    answers: {
      'test list --skip-build': { stdout: `PriceTests.adds()\n${names[1]}\n` },
    },
  })

  // Act
  const built = await build()
  const filter = new RegExp(built.args[3] ?? '')
  const error = await refusalOf(misspelled.build())

  // Assert
  assert.equal(
    built.executable,
    join(tools.toolchain, 'libexec/swift/pm/swiftpm-testing-helper'),
  )
  assert.deepEqual(
    names.map((name) => filter.test(name)),
    [false, true],
  )
  assert.deepEqual(error.details?.candidates, [
    'PriceTests.cutsPrice()/Sales.swift:4:2',
  ])
})

// Protects from: a test of a target with a hyphen, or of a package built by SwiftPM's older build system, finds no bundle; and from a bundle left by an earlier name of the package.
test('the bundle is found by the target’s module, else the newest one of the whole package is taken', async () => {
  // Arrange
  const hyphen = await packageBuild({
    testName: 'price_tests.cuts()',
    answers: { 'test list --skip-build': { stdout: 'price_tests.cuts()\n' } },
  })
  const own = await writeTestBundle(hyphen.productsFolder, 'price-tests')
  const whole = await packageBuild()
  const old = await writeTestBundle(whole.productsFolder, 'CostPackageTests')
  await utimes(old, new Date(1_000), new Date(1_000))
  const newest = await writeTestBundle(
    whole.productsFolder,
    'PricingPackageTests',
  )

  // Act
  const ofTarget = await hyphen.build()
  const ofPackage = await whole.build()

  // Assert
  assert.equal(ofTarget.testBundle.path, own)
  assert.equal(ofPackage.testBundle.path, newest)
})

// Protects from: a chat that misspelled a name has to search for the right one again after a build of minutes.
test('a name the package does not have is refused with the names that come closest', async () => {
  // Arrange
  const misspelled = await packageBuild({
    testName: 'PriceTests.PriceSuite/cutsPrice()',
  })
  const empty = await packageBuild({
    answers: { 'test list --skip-build': { stdout: '' } },
  })

  // Act
  const error = await refusalOf(misspelled.build())
  const without = await refusalOf(empty.build())

  // Assert
  assert.equal(
    error.message,
    'The package has no test "PriceTests.PriceSuite/cutsPrice()". Use a name as `swift test list` prints it, such as: PriceTests.DiscountTests/testCutsPrice, PriceTests.DiscountSuite/cutsPrice(percent:). The test did not run.',
  )
  assert.equal(error.details?.reason, 'test-not-found')
  assert.equal(without.message, 'The package has no tests, so nothing ran.')
})

// Protects from: a learner reads the compiler's whole command, or "build failed", in place of what is wrong in the code, and a secret in the output reaches the screen.
test('a failed build is told by the errors of the compiler, on either channel, and the learner sees its lines', async () => {
  // Arrange
  const { build, shown } = await packageBuild({
    prepare: ({ packageFolder }) => ({
      'build --build-tests': {
        code: 1,
        stdout: `[1/3] Compiling Price\nAPI_TOKEN=ghp_${'x'.repeat(36)}\n`,
        stderr: [
          `\u001B[1m${packageFolder}/Sources/Price/Price.swift:7:15: \u001B[31merror: \u001B[0mcannot find 'cost' in scope`,
          ' 7 |     let cut = cost * percent',
          "   |               `- error: cannot find 'cost' in scope",
          'error: SwiftCompile normal arm64 failed with a nonzero exit code. Command line: swiftc -a -b',
          'error: Build failed',
          '',
        ].join('\n'),
      },
    }),
  })

  // Act
  const error = await refusalOf(build())

  // Assert
  assert.equal(
    error.message,
    "`swift build --build-tests` failed: ./packages/pricing/Sources/Price/Price.swift:7:15: error: cannot find 'cost' in scope The test did not run.",
  )
  assert.equal(error.details?.reason, 'build-error')
  assert.equal(shown[0], '[1/3] Compiling Price')
  assert.equal(shown.join('\n').includes('ghp_xxxx'), false)
  assert.equal(shown.at(-1), 'error: Build failed')
})

// Protects from: a learner is sent to fix code that is right, when the package is made for a phone or their tools lack a test library.
test('a build that cannot succeed on this Mac says so: a package for another system, or tools without the test library', async () => {
  // Arrange
  const missing = (name: string): Record<string, SwiftPmAnswer> => ({
    'build --build-tests': {
      code: 1,
      stderr: `/x/View.swift:1:8: error: no such module '${name}'\n`,
    },
  })
  const phone = await packageBuild({
    answers: {
      ...missing('UIKit'),
      'package dump-package': {
        stdout:
          '{"name":"Pricing","platforms":[{"platformName":"ios","version":"16.0","options":[]}]}',
      },
    },
  })
  const withoutXcode = await packageBuild({
    testName: SWIFT_TESTING_NAME,
    kind: 'command-line-tools',
    answers: missing('Testing'),
  })

  // Act
  const platform = await refusalOf(phone.build())
  const library = await refusalOf(withoutXcode.build())

  // Assert
  assert.equal(platform.details?.reason, 'platform-unsupported')
  assert.match(platform.message, /made for ios and not for macOS/)
  assert.match(platform.message, /no such module 'UIKit'/)
  assert.equal(library.details?.reason, 'xcode-needed')
  assert.match(library.message, /tests use Testing, which the selected/)
})

// Protects from: the debugger shows other lines than the article, because a file was edited while the package was built.
test('a cited file that changes during the build ends the run', async () => {
  // Arrange
  const { build } = await packageBuild({
    prepare: ({ write }) => ({
      'build --build-tests': {
        effect: (): Promise<void> =>
          write('packages/pricing/Sources/Price/Price.swift', '// edited\n'),
      },
    }),
  })

  // Act
  const error = await refusalOf(build())

  // Assert
  assert.equal(error.details?.reason, 'source-changed')
})

// Protects from: a learner waits for a build that hangs, or is told only that it was too slow.
test('a build that writes nothing for five minutes is ended, and the message says where it stood', async () => {
  // Arrange
  const clock = createLibraryClock()
  const { build, shown } = await packageBuild({
    clock,
    answers: {
      'build --build-tests': {
        stdout: '[4/9] Compiling Price\n',
        hangs: true,
      },
    },
  })
  const refused = refusalOf(build())
  await waitUntil(() => shown.length === 1, 'the build wrote its line')

  // Act
  await clock.advance(300_000)
  const error = await refused

  // Assert
  assert.equal(error.details?.reason, 'timeout')
  assert.equal(error.details?.limit, 'silence')
  assert.match(error.message, /wrote nothing for 300 s, so Codebook ended it/)
  assert.match(error.message, /It stood at: \[4\/9\] Compiling Price/)
})

// Protects from: a run starts a program that is not there, or tells a learner nothing of what SwiftPM left.
test('a build that leaves no test bundle is refused by that name', async () => {
  // Arrange
  const { build } = await packageBuild()

  // Act
  const error = await refusalOf(build())

  // Assert
  assert.equal(error.details?.reason, 'bundle-missing')
  assert.match(
    error.message,
    /found no test bundle for "PriceTests\.DiscountTests\/testCutsPrice"/,
  )
})
