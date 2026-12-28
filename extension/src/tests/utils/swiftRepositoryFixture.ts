import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { sha256 } from '../../runtimeSupport/utils/sha256'
import {
  type SwiftCommandConfiguration,
  swiftTestConfigSchema,
} from '../../swiftTestConfigSchemas'

import { removeTestFolder } from './removeTestFolder'

/** A small program with its own test runner, unlike any real project's: `check` runs one closure and prints one line. */
export const SWIFT_PRICE_SOURCE = `struct Price {
    var amount: Int
    var isFree: Bool { amount == 0 }
}

func discounted(_ price: Price, by percent: Int) -> Price {
    let cut = price.amount * percent / 100
    return Price(amount: price.amount - cut)
}
`
export const SWIFT_TESTS_SOURCE = `import Foundation

func check(_ id: String, _ title: String, _ body: () -> Bool) {
    print("\\(body() ? "ok" : "NOT OK") \\(id) \\(title)")
}

check("P1", "no discount keeps the price") {
    let price = Price(amount: 200)
    return discounted(price, by: 0).amount == 200
}

check("P2", "a discount cuts the price") {
    let price = Price(amount: 200)
    let lower = discounted(price, by: 25)
    return lower.amount == 150
}
`
/** The project's command: it builds into a temporary folder, starts the program with an argument and a variable, and would go on after it. */
export const SWIFT_COMMAND = `#!/bin/bash
cd "$(dirname "$0")/.." || exit 1
export PRICE_CURRENCY=EUR
folder=$(mktemp -d) || exit 1
trap 'rm -rf "$folder"' EXIT
swiftc -swift-version 5 Sources/Price.swift Tests/main.swift -o "$folder/price-tests" || exit 1
"$folder/price-tests" --all
touch after-the-program
`

/** One temporary repository; {@link swiftRepository} creates it. */
export type SwiftRepository = {
  root: string
  write(path: string, text: string, mode?: number): Promise<void>
  /** A declaration of test `P2` with one stop in `discounted`, hashes of the files as they were written; a test changes fields. */
  declaration(overrides?: Record<string, unknown>): SwiftCommandConfiguration
  remove(): Promise<void>
}

/**
 * Creates a repository with a Swift program that holds its own tests and the command that builds and runs them.
 * Called by the tests of the swift-test modules.
 * @param command - The command's text; {@link SWIFT_COMMAND} by default.
 * @returns The repository, its root canonical.
 * @example const repository = await swiftRepository()
 */
export async function swiftRepository(
  command: string = SWIFT_COMMAND,
): Promise<SwiftRepository> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-swift-repo-')),
  )
  const texts = new Map<string, string>()
  const write = async (
    path: string,
    text: string,
    mode = 0o644,
  ): Promise<void> => {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
    await chmod(join(root, path), mode)
    texts.set(path, text)
  }
  await write('Sources/Price.swift', SWIFT_PRICE_SOURCE)
  await write('Tests/main.swift', SWIFT_TESTS_SOURCE)
  await write('scripts/unit-tests', command, 0o755)
  const hashOf = (path: string) => sha256(texts.get(path) ?? '')
  return {
    root,
    write,
    declaration: (overrides = {}) => {
      const parsed = swiftTestConfigSchema.parse({
        version: 1,
        adapter: 'swiftc-command',
        book: {
          bookId: 'price-book',
          revision: 1,
          nodeId: 'discount',
          anchorIndex: 0,
        },
        command: 'scripts/unit-tests',
        testFile: 'Tests/main.swift',
        testHash: hashOf('Tests/main.swift'),
        testName: 'P2',
        testLine: 13,
        source: {
          path: 'Sources/Price.swift',
          hash: hashOf('Sources/Price.swift'),
          line: 8,
          column: 5,
        },
        inspections: [{ path: 'cut', mode: 'value', required: true }],
        ...overrides,
      })
      assert.ok(parsed.adapter === 'swiftc-command')
      return parsed
    },
    remove: (): Promise<void> => removeTestFolder(root),
  }
}

/**
 * Why the real recorder and compiler cannot run here, or `false` when they can: another system than macOS, or no developer tools. `xcode-select -p` opens no dialog when there are none.
 * @example test('…', { skip: noSwiftTools() }, async () => {})
 */
export function noSwiftTools(): string | false {
  if (process.platform !== 'darwin') return 'Swift tests run on macOS only'
  return spawnSync('/usr/bin/xcode-select', ['-p']).status === 0
    ? false
    : 'no Apple developer tools'
}

/**
 * Why a package's tests cannot be built here, or `false` when they can: XCTest needs Xcode, which the Command Line Tools do not replace.
 * @example test('…', { skip: noXctest() }, async () => {})
 */
export function noXctest(): string | false {
  const missing = noSwiftTools()
  if (missing) return missing
  const selected = spawnSync('/usr/bin/xcode-select', ['-p'], {
    encoding: 'utf8',
  }).stdout.trim()
  return existsSync(join(selected, 'usr/bin/xctest'))
    ? false
    : 'Xcode is not selected'
}
