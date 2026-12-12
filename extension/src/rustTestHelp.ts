import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  RUST_TEST_API,
  RUST_TEST_BUILD_TIMEOUT_MS,
  RUST_TEST_PROFILE,
  RUST_TEST_RUN_TIMEOUT_MS,
} from './constants'
import { rustTestConfigSchema } from './rustTestConfigSchemas'

/**
 * Serves the structured `codebook://help/rust-test` MCP help resource documenting the live `rust-test` (`adapter: "cargo-test"`) schema, Cargo package/target rules, native `codebook-lldb` debugging, and every refusal code anchor.
 *
 * Why it exists: keeps `SKILL.md` thin by putting exact `rust-test` configuration contracts, worked examples, and error recovery anchors in the public MCP help resource.
 * Called by `readResource` for `codebook://help/rust-test`.
 *
 * @returns JSON-serializable help object covering only live API 1.52 capabilities.
 *
 * @example
 * ```ts
 * rustTestHelp().profile // => 'rust-test'
 * ```
 */
export function rustTestHelp() {
  return {
    apiVersion: API_VERSION,
    sinceApi: RUST_TEST_API,
    profile: RUST_TEST_PROFILE,
    adapter: 'cargo-test',
    configurationSchema: z.toJSONSchema(rustTestConfigSchema, { io: 'input' }),
    summary:
      "Compiles one targeted Cargo crate test (`cargo test --no-run --message-format=json`), verifies the exact `testName` via `<exe> --list --format terse`, runs `--exact <testName> --nocapture --test-threads=1` under Codebook's built-in `codebook-lldb` adapter (`lldb-dap` with `rustc` sysroot pretty-printers when present), streams live masked output to the left editor column, and pauses at verified `.rs` source stops in native Run and Debug.",
    prerequisites: [
      '`cargo` and `rustc` on PATH or in `~/.cargo/bin`',
      '`lldb-dap` available (macOS: Xcode Command Line Tools via `xcrun --find lldb-dap`; Linux: LLVM `lldb-dap`; Windows: LLVM `lldb-dap.exe`)',
      'On macOS: Developer Mode enabled (`DevToolsSecurity -status`); when disabled, Codebook refuses upfront instead of hanging',
      'Trusted local workspace with a root `Cargo.toml`',
    ],
    walkthrough: [
      '1. Read the repository `.rs` files with `codebook_source` and publish an immutable source-only article first.',
      `2. Call \`codebook_start\` with \`profile: "rust-test"\` and a configuration of \`version: 1\`, \`adapter: "cargo-test"\`, the article \`book\` selection, \`testFile\`, \`testHash\`, \`testName\`, the \`source\` stop (\`.rs\` path, SHA-256 hash, 1-based line) and concrete \`inspections\` (local or argument dot-paths such as \`order.customer\`); add \`package\` and \`target\` only when Cargo cannot infer them from \`testFile\`, and up to ${CONFIGURED_OBSERVATION_LIMIT - 1} \`additionalStops\` (each with its own \`anchorIndex\` and \`inspections\`) for later stops in declared order.`,
      '3. When paused, inspect `rustTest.pause` (verified source path/line, captured redacted facts) and native Run and Debug Variables/Call Stack, explain the stop in chat, and continue by copying `rustTest.pause.continueArguments` into `codebook_continue`.',
      '4. Repeat until `rustTest.state === "ended"` (`rustTest.verdict.outcome`: `passed`, `failed`, `ignored`, or `unverified`), or call `codebook_stop` to end cleanly.',
    ],
    configurationExample: {
      version: 1,
      adapter: 'cargo-test',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: '<revision>',
        anchorIndex: 0,
      },
      package: 'fallow-core',
      target: { kind: 'lib' },
      testFile: 'crates/core/src/lib.rs',
      testHash: '<64-hex-sha256>',
      testName: 'tests::parses_workspace',
      source: {
        path: 'crates/core/src/lib.rs',
        hash: '<64-hex-sha256>',
        line: 42,
        column: 1,
      },
      inspections: [{ path: 'config', mode: 'value', required: true }],
    },
    limits: {
      buildTimeoutMs: RUST_TEST_BUILD_TIMEOUT_MS,
      runningTimeoutMs: RUST_TEST_RUN_TIMEOUT_MS,
      recording:
        'Live explanation only in API 1.52; durable `rust-tests.v1/` saved replay arrives in Part 2 of Cycle 0176.',
      inspectionScopes:
        'Reads only allowlisted Rust local/argument scopes (`Locals`, `Local`, `Arguments`); `Globals`, `Registers`, and unknown scopes are excluded and secret values/siblings are masked.',
    },
    anchors: {
      RUST_TEST_SOURCE_REFUSED:
        'Check `details.reason` (`cargo-manifest-missing`, `metadata-failed`, `package-not-found`, `outside-package`, `target-ambiguous`, `target-not-found`, `stop-file`, `binary-outside-target`). For `target-ambiguous`, pick one `{ kind, name }` from `details.candidates` and retry.',
      RUST_TEST_BUILD_FAILED:
        'Check `details.reason` (`build-error`, `timeout`, `cancelled`, `artifact-missing`, `artifact-ambiguous`, `source-changed`, `cleanup-unconfirmed`). Share masked compiler errors with the learner; do not auto-retry failed builds.',
      RUST_TEST_NOT_FOUND:
        'The compiled binary did not list `testName` in `--list --format terse`. Pick the exact path from `details.candidates` and start one new run.',
      RUST_TEST_FAILED:
        'Check `details.reason` (`developer-mode-disabled`, `launch-timeout`, `launch-failed`, `binary-changed`, `breakpoint-unbound`, `pause-failed`, `cleanup-unconfirmed`). On macOS `developer-mode-disabled`, ask the learner to enable Developer Mode (`sudo DevToolsSecurity -enable`).',
    },
  }
}
