import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmod, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { sha256 } from '../../runtimeSupport/utils/sha256'
import {
  type SwiftPackageConfiguration,
  swiftTestConfigSchema,
} from '../../swiftTestConfigSchemas'
import type { SwiftTools } from '../../swiftTestRuntimeTypes'
import type {
  BuildSpawner,
  BuildSpawnRequest,
} from '../../utils/buildProcessTypes'

import { defer } from './defer'
import { removeTestFolder } from './removeTestFolder'

const MANIFEST = `// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Pricing",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "Price"),
        .testTarget(name: "PriceTests", dependencies: ["Price"]),
    ]
)
`
const PRICE_SOURCE = `public struct Price: Equatable, Sendable {
    public var amount: Int
    public init(amount: Int) { self.amount = amount }
}

public func discounted(_ price: Price, by percent: Int) -> Price {
    let cut = price.amount * percent / 100
    return Price(amount: price.amount - cut)
}
`
/** Tests of both libraries; none of them fails. */
const TESTS_SOURCE = `import Testing
import XCTest
@testable import Price

final class DiscountTests: XCTestCase {
    func testCutsPrice() {
        XCTAssertEqual(discounted(Price(amount: 200), by: 25).amount, 150)
    }
    func testKeepsPrice() {
        XCTAssertEqual(discounted(Price(amount: 200), by: 0).amount, 200)
    }
}

@Suite struct DiscountSuite {
    @Test("a discount cuts the price") func cutsPrice() {
        #expect(discounted(Price(amount: 80), by: 50).amount == 40)
    }
}
`

/** One temporary repository with a package below its root; {@link swiftPackageRepository} creates it. */
export type SwiftPackageRepository = {
  root: string
  /** The package's folder. */
  packageFolder: string
  write(path: string, text: string): Promise<void>
  /** A declaration of the package's XCTest with one stop in the library, hashes of the files as they were written; a test changes fields. */
  declaration(overrides?: Record<string, unknown>): SwiftPackageConfiguration
  remove(): Promise<void>
}

/**
 * Creates a Git repository with a made-up Swift package in `packages/pricing`: one library, and tests of both test libraries.
 * Called by the tests of a package's `swift-test` run.
 * @returns The repository, its root canonical.
 * @example const repository = await swiftPackageRepository()
 */
export async function swiftPackageRepository(): Promise<SwiftPackageRepository> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-swift-package-')),
  )
  const texts = new Map<string, string>()
  const write = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
    texts.set(path, text)
  }
  await write('packages/pricing/Package.swift', MANIFEST)
  await write('packages/pricing/Sources/Price/Price.swift', PRICE_SOURCE)
  await write('packages/pricing/Tests/PriceTests/Tests.swift', TESTS_SOURCE)
  await write('app/App.swift', 'let started = true\n')
  await write('.gitignore', '.build/\n')
  execFileSync('git', ['init', '--quiet'], { cwd: root })
  execFileSync('git', ['add', '--all'], { cwd: root })
  return {
    root,
    packageFolder: join(root, 'packages/pricing'),
    write,
    declaration: (overrides = {}) => {
      const path = 'packages/pricing/Sources/Price/Price.swift'
      const parsed = swiftTestConfigSchema.parse({
        version: 1,
        adapter: 'swift-package',
        book: {
          bookId: 'price-book',
          revision: 1,
          nodeId: 'discount',
          anchorIndex: 0,
        },
        packageRoot: 'packages/pricing',
        testName: 'PriceTests.DiscountTests/testCutsPrice',
        source: {
          path,
          hash: sha256(texts.get(path) ?? ''),
          line: 8,
          column: 5,
        },
        inspections: [{ path: 'cut', mode: 'value', required: true }],
        ...overrides,
      })
      assert.ok(parsed.adapter === 'swift-package')
      return parsed
    },
    remove: (): Promise<void> => removeTestFolder(root),
  }
}

/** Creates a file that can be started, with its folders. */
async function writeProgram(path: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, 'program')
  await chmod(path, 0o755)
}

/**
 * Lays out developer tools in a folder: Xcode's with both runners, or the Command Line Tools without `xctest`.
 * @param folder - An existing folder.
 * @param kind - Which tools.
 * @returns The tools as {@link resolveSwiftToolchain} answers them.
 * @example const tools = await fakeDeveloperTools(folder, 'xcode')
 */
export async function fakeDeveloperTools(
  folder: string,
  kind: 'xcode' | 'command-line-tools',
): Promise<SwiftTools> {
  const toolchain =
    kind === 'xcode'
      ? join(folder, 'Toolchains/XcodeDefault.xctoolchain/usr')
      : join(folder, 'usr')
  await writeProgram(join(toolchain, 'libexec/swift/pm/swiftpm-testing-helper'))
  if (kind === 'xcode') await writeProgram(join(folder, 'usr/bin/xctest'))
  return {
    developerDirectory: folder,
    toolchain,
    lldbDap: join(toolchain, 'bin/lldb-dap'),
  }
}

/** Creates a test bundle as SwiftPM leaves it. @returns Its executable. */
export async function writeTestBundle(
  productsFolder: string,
  name: string,
): Promise<string> {
  const executable = join(
    productsFolder,
    `${name}.xctest`,
    'Contents/MacOS',
    name,
  )
  await writeProgram(executable)
  return executable
}

/** What a stand-in for SwiftPM does for one command. */
export type SwiftPmAnswer = {
  stdout?: string
  stderr?: string
  code?: number
  /** Runs before the command writes and exits. */
  effect?: () => Promise<void>
  /** Whether the command goes on after its output until it is ended by a signal. */
  hangs?: boolean
}

/**
 * Makes a spawner that answers each `swift` command by its arguments, as SwiftPM would.
 * @param answers - The answer per command, such as `build --build-tests`; an unknown command fails the test.
 * @returns The spawner and every request it got.
 * @example swiftPmAnswering({ 'test list --skip-build': { stdout: 'PriceTests.cuts()\n' } })
 */
export function swiftPmAnswering(answers: Record<string, SwiftPmAnswer>) {
  const requests: BuildSpawnRequest[] = []
  const spawner: BuildSpawner = (request) => {
    requests.push(request)
    let isOver = false
    const signalled = defer<void>()
    const run = async () => {
      const command = request.arguments.slice(1).join(' ')
      const answer = answers[command]
      assert.ok(answer, `unexpected command: swift ${command}`)
      await answer.effect?.()
      if (answer.stdout) request.onOutput(answer.stdout, 'stdout')
      if (answer.stderr) request.onOutput(answer.stderr, 'stderr')
      if (answer.hangs) await signalled.promise
      isOver = true
      return { code: answer.code ?? 0, signal: null }
    }
    const exited = run()
    return {
      exited,
      signalTree: (): void => signalled.resolve(),
      treeGone: exited.then(() => undefined),
      isTreeGone: () => isOver,
    }
  }
  return { spawner, requests }
}
