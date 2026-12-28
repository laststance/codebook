import {
  ACTIVE_TIMEOUT_MS,
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  RUST_TEST_MINIMUM_EXTENSION_VERSION,
  RUST_TEST_PROFILE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_WHOLE_RUN_TIMEOUT_MS,
} from './constants'
import type { MacDeveloperModeState } from './rustTestRuntimeTypes'

/**
 * Describes the `rust-test` profile for `codebook_status`: its limits, passive toolchain prerequisites (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode, root `Cargo.toml`), and that a run is saved as a Rust test replay.
 *
 * Why it exists: lets an AI chat verify Rust debugging readiness before preparing an immutable article or starting a run, without running workspace Cargo commands during passive status discovery.
 * Called by `StudyService.status`.
 *
 * @param prerequisites - Passive toolchain status (never includes private absolute home paths).
 * @returns The profile entry for `codebook_status.profiles`.
 *
 * @example
 * ```ts
 * describeRustTestProfile({ ready: true, missing: [], hasCargoManifest: true }).id // => 'rust-test'
 * ```
 */
export function describeRustTestProfile(prerequisites: {
  ready: boolean
  missing: string[]
  hasCargoManifest?: boolean
  cargoVersion?: string
  rustcVersion?: string
  lldbDapVersion?: string
  developerMode?: MacDeveloperModeState
}) {
  return {
    id: RUST_TEST_PROFILE,
    title: 'Repository Rust crate test',
    description:
      "Compile one Cargo workspace crate test target (`cargo test --no-run`) and run the single declared test under Codebook's built-in `codebook-lldb` debugger (`lldb-dap`), pausing at verified `.rs` stops beside live left-column test output.",
    requiresConfiguration: true,
    configurationVersions: [1],
    minimumExtensionVersion: RUST_TEST_MINIMUM_EXTENSION_VERSION,
    helpUri: 'codebook://help/rust-test',
    adapter: 'cargo-test',
    actions: [],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      runTimeoutMs: RUST_WHOLE_RUN_TIMEOUT_MS,
      buildTimeoutMs: RUST_BUILD_TIMEOUT_MS,
      buildSilenceTimeoutMs: RUST_BUILD_SILENCE_TIMEOUT_MS,
      testRunningTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
      sourceBytes: { rust: REPOSITORY_SOURCE_LIMIT_BYTES },
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks:
        'Workspace Cargo packages, targets, and exact test existence (`--list --format terse`) are verified inside the trusted workspace when `rust-test` starts, never during passive `codebook_status`.',
    },
    recording: {
      available: true,
      reason:
        'A Rust test run is saved as a Rust test replay by Save learning replay or codebook_explain_node_history (see codebook://help/rust-test, section save): its output, the executed source and the stack and values of each stop, and its result. It has no application video.',
    },
  }
}
