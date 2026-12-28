import { delimiter, dirname, join } from 'node:path'

import { escapeRegExp } from './escapeRegExp'

/** Where the frameworks of a developer directory lie: Xcode keeps XCTest and Testing in its macOS platform, the Command Line Tools keep Testing alone. */
const XCODE_PLATFORM = 'Platforms/MacOSX.platform/Developer'
const COMMAND_LINE_TOOLS_PLATFORM = 'Library/Developer'

/** How a Swift Testing name ends: with the function's parentheses and, where two files declare a test of one name, with the place of this one: `/A.swift:3:2`. */
const SWIFT_TESTING_END = /\)(?:\/[^/]*:\d+:\d+)?$/

/** The program that runs a package's test bundle, and how it is told to run one test. */
type SwiftPackageRunner = {
  executable: string
  args: string[]
  /** What the runner needs beside the run's own environment. */
  environment: Record<string, string>
}

/**
 * Says which library a package's test is written with, by the name `swift test list` gives it: only a Swift Testing name has the function's parentheses at its end or before its place in the source.
 * Called by {@link swiftPackageRunner}, {@link planSwiftPackageTest} and {@link createSwiftPackageTestReader}.
 * @param testName - The test's whole name.
 * @returns `true` for a test of an `XCTestCase`.
 * @example isXctestName('PriceTests.DiscountTests/testCutsPrice') // => true
 */
export function isXctestName(testName: string): boolean {
  return !SWIFT_TESTING_END.test(testName)
}

/**
 * Gives the path of Xcode's `xctest`, which runs a bundle with XCTest tests; the Command Line Tools have none.
 * Called by {@link swiftPackageRunner} and by {@link planSwiftPackageTest}, which refuses an XCTest test without it.
 * @param developerDirectory - The selected developer directory.
 * @example xctestToolOf('/Applications/Xcode.app/Contents/Developer') // => '/Applications/Xcode.app/Contents/Developer/usr/bin/xctest'
 */
export function xctestToolOf(developerDirectory: string): string {
  return join(developerDirectory, 'usr/bin/xctest')
}

/**
 * Says how one test of a built package is run: by the program, with the arguments and with the variables that `swift test --filter` starts it with.
 *
 * Why it exists: `swift test` cannot start its runner under a debugger, so Codebook starts that runner itself; the arguments are SwiftPM's own.
 * Called by {@link buildSwiftPackageTest} once the test is known to be in the bundle.
 *
 * @param input - The test's name, the developer directory and its toolchain, the bundle's executable (`…/PriceTests.xctest/Contents/MacOS/PriceTests`) and the folder of the build's products.
 * @returns The runner.
 * @example swiftPackageRunner(input).args // => ['-XCTest', 'PriceTests.DiscountTests/testCutsPrice', '/repo/.build/debug/PriceTests.xctest']
 */
export function swiftPackageRunner(input: {
  testName: string
  developerDirectory: string
  toolchain: string
  bundleExecutable: string
  productsFolder: string
}): SwiftPackageRunner {
  const { testName, developerDirectory, bundleExecutable } = input
  const xcodePlatform = join(developerDirectory, XCODE_PLATFORM)
  const toolsPlatform = join(developerDirectory, COMMAND_LINE_TOOLS_PLATFORM)
  // dyld passes over a folder that does not exist, so the places of both kinds of developer directory are named.
  const environment = {
    DYLD_FRAMEWORK_PATH: [
      join(xcodePlatform, 'Library/Frameworks'),
      join(xcodePlatform, 'Library/PrivateFrameworks'),
      join(toolsPlatform, 'Frameworks'),
    ].join(delimiter),
    DYLD_LIBRARY_PATH: [
      input.productsFolder,
      join(xcodePlatform, 'usr/lib'),
      join(toolsPlatform, 'usr/lib'),
    ].join(delimiter),
    // Both libraries color their lines else, and the result quotes them.
    NO_COLOR: '1',
  }
  if (isXctestName(testName))
    return {
      executable: xctestToolOf(developerDirectory),
      args: ['-XCTest', testName, dirname(dirname(dirname(bundleExecutable)))],
      // XCTest would run the bundle's Swift Testing tests after its own.
      environment: { ...environment, SWIFT_TESTING_ENABLED: '0' },
    }
  return {
    executable: join(
      input.toolchain,
      'libexec/swift/pm/swiftpm-testing-helper',
    ),
    args: [
      '--test-bundle-path',
      bundleExecutable,
      // The library compares the filter with the name and, behind a slash, the test's place in its source.
      '--filter',
      `^${escapeRegExp(testName)}(?:/|$)`,
      bundleExecutable,
      '--testing-library',
      'swift-testing',
    ],
    environment,
  }
}
