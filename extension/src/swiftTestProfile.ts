import {
  ACTIVE_TIMEOUT_MS,
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
  SWIFT_TEST_MINIMUM_EXTENSION_VERSION,
  SWIFT_TEST_PROFILE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  SWIFT_WHOLE_RUN_TIMEOUT_MS,
} from './constants'
import type { SwiftToolchainStatus } from './swiftTestRuntimeTypes'

/**
 * Describes the `swift-test` profile for `codebook_status`: what it runs, its limits, what is missing here, and that a run is saved.
 * Called by `StudyService.status`.
 * @param prerequisites - What the passive check of the developer tools found, without the tools' paths.
 * @returns The profile's entry in `codebook_status.profiles`.
 * @example describeSwiftTestProfile({ ready: true, missing: [] }).id // => 'swift-test'
 */
export function describeSwiftTestProfile(
  prerequisites: Omit<SwiftToolchainStatus, 'tools'>,
) {
  return {
    id: SWIFT_TEST_PROFILE,
    title: 'Repository Swift test',
    description:
      'Run one Swift test of the repository under the built-in `codebook-lldb` debugger (`lldb-dap`), pausing at declared `.swift` stops, after the learner confirms. `swift-package`: a test of a Swift package (`Package.swift`), written with XCTest or Swift Testing, built with `swift build --build-tests` and run alone, as `swift test --filter` does. `swiftc-command`: a test of a program that holds its own tests and that a command of the project builds with bare `swiftc`.',
    // `adapter` stays the only one that older readers know.
    adapter: 'swiftc-command',
    adapters: ['swift-package', 'swiftc-command'],
    helpUri: 'codebook://help/swift-test',
    minimumExtensionVersion: SWIFT_TEST_MINIMUM_EXTENSION_VERSION,
    configurationVersions: [1],
    requiresConfiguration: true,
    actions: [],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      buildTimeoutMs: SWIFT_PACKAGE_BUILD_TIMEOUT_MS,
      programRunningTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
      runTimeoutMs: SWIFT_WHOLE_RUN_TIMEOUT_MS,
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      sourceBytes: { swift: REPOSITORY_SOURCE_LIMIT_BYTES },
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks:
        "The package or the declared command and the test's place are checked when `swift-test` starts, never during `codebook_status`; whether a package has the test is known after its build. XCTest needs Xcode: the Command Line Tools have none. The learner confirms one run in an editor dialog before anything of the project runs.",
    },
    recording: {
      available: true,
      reason:
        'A Swift test run is saved as a Swift test replay by Save learning replay or codebook_explain_node_history (see codebook://help/swift-test, section save): its output, the executed source, the stack and values of each stop, and how the program ended. It has no application video.',
    },
  }
}
