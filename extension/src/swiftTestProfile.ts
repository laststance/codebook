import {
  ACTIVE_TIMEOUT_MS,
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  SWIFT_TEST_BUILD_TIMEOUT_MS,
  SWIFT_TEST_MINIMUM_EXTENSION_VERSION,
  SWIFT_TEST_PROFILE,
  SWIFT_TEST_RUN_TIMEOUT_MS,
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
      'Run one Swift test of a repository whose own command builds its tests with bare `swiftc`: after the learner confirms, Codebook reads how that command compiles, builds the same files once with debug information and runs the program under its built-in `codebook-lldb` debugger (`lldb-dap`), pausing at declared `.swift` stops only while the declared test runs.',
    adapter: 'swiftc-command',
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
      buildTimeoutMs: SWIFT_TEST_BUILD_TIMEOUT_MS,
      programRunningTimeoutMs: SWIFT_TEST_RUN_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      sourceBytes: { swift: REPOSITORY_SOURCE_LIMIT_BYTES },
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks:
        "The declared command, its compiler flags and the test's place are checked when `swift-test` starts, never during `codebook_status`. The learner confirms one run in an editor dialog before the project's command starts.",
    },
    recording: {
      available: true,
      reason:
        'A Swift test run is saved as a Swift test replay by Save learning replay or codebook_explain_node_history (see codebook://help/swift-test, section save): its output, the executed source, the stack and values of each stop, and how the program ended. It has no application video.',
    },
  }
}
