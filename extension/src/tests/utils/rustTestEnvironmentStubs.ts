import type { RustToolchainStatus } from '../../rustTestRuntimeTypes'

/** What the stubbed passive Rust toolchain probe answers: a machine with Cargo, rustc and `lldb-dap` that opened a Cargo workspace. */
const STUBBED_RUST_TOOLCHAIN: RustToolchainStatus = {
  ready: true,
  missing: [],
  cargoVersion: 'cargo 1.100.0 (stub)',
  rustcVersion: 'rustc 1.100.0 (stub)',
  lldbDapVersion: 'lldb-dap 26.6 (stub)',
  hasCargoManifest: true,
  developerMode: 'enabled',
  executables: {},
}

/**
 * The rust-test modules a test loads `environment.js` with: the real `./lldbDebugAdapter` imports the editor's `vscode` module at load, which plain Node has not, and the real `./utils/resolveRustToolchain` would run `cargo`, `rustc`, `lldb-dap` and `DevToolsSecurity` for every `prerequisites()` read. The host registers nothing and is disposed like the real one; the probe answers {@link STUBBED_RUST_TOOLCHAIN}.
 * @example await loadModule(resolve(__dirname, '../environment.js'), { './configuredBrowserRun': {}, ...RUST_TEST_ENVIRONMENT_STUBS, vscode })
 */
export const RUST_TEST_ENVIRONMENT_STUBS = {
  './lldbDebugAdapter': {
    LldbDebugAdapterHost: class {
      dispose(): void {}
    },
  },
  './utils/resolveRustToolchain': {
    probeRustToolchain: async (): Promise<RustToolchainStatus> => ({
      ...STUBBED_RUST_TOOLCHAIN,
    }),
  },
}
