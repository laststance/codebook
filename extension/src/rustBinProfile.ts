import {
  ACTIVE_TIMEOUT_MS,
  CONFIGURED_OBSERVATION_LIMIT,
  REPOSITORY_CONFIG_LIMIT_BYTES,
  REPOSITORY_INSPECTION_LIMIT,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  RUST_BIN_ARG_MAX_CHARS,
  RUST_BIN_ARGS_MAX_BYTES,
  RUST_BIN_MAX_ARGS,
  RUST_BIN_MINIMUM_EXTENSION_VERSION,
  RUST_BIN_PROFILE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_WHOLE_RUN_TIMEOUT_MS,
} from './constants'
import type { MacDeveloperModeState } from './rustTestRuntimeTypes'

/**
 * Describes the `rust-bin` profile for `codebook_status`: its limits, shared passive Rust toolchain prerequisites (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode, root `Cargo.toml`), learner confirmation requirement, and durable replay support.
 *
 * Why it exists: lets an AI chat verify Rust binary debugging readiness before preparing an immutable article or starting a run, without running workspace Cargo commands during passive status discovery.
 * Called by `StudyService.status`.
 *
 * @param prerequisites - Passive toolchain status (never includes private absolute home paths).
 * @returns The profile entry for `codebook_status.profiles`.
 *
 * @example
 * ```ts
 * describeRustBinProfile({ ready: true, missing: [], hasCargoManifest: true }).id // => 'rust-bin'
 * ```
 */
export function describeRustBinProfile(prerequisites: {
  ready: boolean
  missing: string[]
  hasCargoManifest?: boolean
  cargoVersion?: string
  rustcVersion?: string
  lldbDapVersion?: string
  developerMode?: MacDeveloperModeState
}) {
  return {
    id: RUST_BIN_PROFILE,
    title: 'Repository Rust binary',
    description:
      "Compile one Cargo workspace binary target (`cargo build --bin`) after explicit learner confirmation and run it once with bounded CLI arguments and inside-workspace working directory under Codebook's built-in `codebook-lldb` debugger (`lldb-dap`), pausing at verified `.rs` stops beside live left-column binary output.",
    requiresConfiguration: true,
    configurationVersions: [1],
    minimumExtensionVersion: RUST_BIN_MINIMUM_EXTENSION_VERSION,
    helpUri: 'codebook://help/rust-bin',
    adapter: 'cargo-bin',
    actions: [],
    items: [],
    expectations: [],
    requiredLinks: [],
    capturePhases: [],
    limits: {
      runTimeoutMs: RUST_WHOLE_RUN_TIMEOUT_MS,
      buildTimeoutMs: RUST_BUILD_TIMEOUT_MS,
      buildSilenceTimeoutMs: RUST_BUILD_SILENCE_TIMEOUT_MS,
      binaryRunningTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
      activeTimeoutMs: ACTIVE_TIMEOUT_MS,
      configurationBytes: REPOSITORY_CONFIG_LIMIT_BYTES,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      inspections: REPOSITORY_INSPECTION_LIMIT,
      args: {
        maxCount: RUST_BIN_MAX_ARGS,
        maxArgChars: RUST_BIN_ARG_MAX_CHARS,
        maxTotalBytes: RUST_BIN_ARGS_MAX_BYTES,
      },
      sourceBytes: { rust: REPOSITORY_SOURCE_LIMIT_BYTES },
    },
    prerequisites: {
      ...prerequisites,
      repositoryChecks:
        'Workspace Cargo packages, binary targets, required features, Cargo runner/target settings, and working folder identity are verified inside the trusted workspace when `rust-bin` starts, never during passive `codebook_status`. The learner confirms one run in an editor dialog before Cargo builds or launches the binary.',
    },
    recording: {
      available: true,
      reason:
        'A Rust binary run is saved as a Rust binary replay by Save learning replay or codebook_explain_node_history (see codebook://help/rust-bin, section save): its output, the executed source and the stack and values of each stop, and its end. Raw CLI arguments stay in memory and are omitted from persisted headers. It has no application video.',
    },
  }
}
