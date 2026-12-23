import type { RustToolchainStatus } from '../rustTestRuntimeTypes'

import {
  createToolchainStatusCheck,
  type ToolchainStatusInputs,
} from './createToolchainStatusCheck'

/**
 * Makes the passive Rust toolchain check behind `codebook_status`'s `rust-test` and `rust-bin` readiness and their starts' prerequisites ({@link createToolchainStatusCheck}).
 * Called by `createEnvironment` once per editor window.
 * @param inputs - The probe, the clock and the reuse time.
 * @returns A function that answers the toolchain status and never rejects: a probe that threw, or still runs when the call's wait ends, reads as not ready with no manifest fact.
 * @example
 * const checkRustToolchain = createRustToolchainStatusCheck({ probe: () => probeRustToolchain(workspace) })
 * await checkRustToolchain() // => { ready: true, missing: [], cargoVersion: 'cargo 1.100.0 (…)', … }
 */
export function createRustToolchainStatusCheck(
  inputs: Omit<
    ToolchainStatusInputs<RustToolchainStatus>,
    'words' | 'notReady'
  >,
) {
  return createToolchainStatusCheck<RustToolchainStatus>({
    ...inputs,
    words: {
      toolchain: 'Rust toolchain',
      tools: '`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode',
    },
    notReady: (missing) => ({
      ready: false,
      missing: [missing],
      executables: {},
    }),
  })
}
