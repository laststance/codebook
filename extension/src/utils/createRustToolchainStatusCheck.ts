import { RUST_TOOLCHAIN_STATUS_REUSE_MS } from '../constants'
import type { RustToolchainStatus } from '../rustTestRuntimeTypes'

/** What {@link createRustToolchainStatusCheck} probes with and how it ages an answer. */
type RustToolchainStatusInputs = {
  /** Runs the passive probe: `probeRustToolchain` of the window's workspace in the editor, a scripted fake in tests. */
  probe: () => Promise<RustToolchainStatus>
  /** A monotonic clock in milliseconds; `performance.now` unless a test names its own. */
  now?: () => number
  /** How long an answer is given again, counted from when its probe answered; {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} unless a test names another. */
  reuseMs?: number
}

/** The probe in flight, or the last one that answered with when it answered. */
type RememberedProbe = {
  status: Promise<RustToolchainStatus>
  /** On the check's clock; absent while the probe runs. */
  answeredAtMs?: number
}

/**
 * Words a probe that threw as a toolchain that is not ready, so the readiness never rejects.
 * @param error - What the probe threw.
 * @returns Not ready, with one sentence naming the cause and the next step; no program path, and no `hasCargoManifest`, since the probe never looked for the manifest.
 * @example unprobedStatus(new Error('EMFILE: too many open files')).missing[0] // => 'Codebook could not check the Rust toolchain (EMFILE: too many open files); nothing was run. Call codebook_status again.'
 */
function unprobedStatus(error: unknown): RustToolchainStatus {
  const cause = error instanceof Error ? error.message : String(error)
  return {
    ready: false,
    missing: [
      `Codebook could not check the Rust toolchain (${cause}); nothing was run. Call codebook_status again.`,
    ],
    executables: {},
  }
}

/**
 * Makes the passive Rust toolchain check behind `codebook_status`'s `rust-test` readiness and a `rust-test` start's prerequisites; created once per editor window by `createEnvironment`.
 *
 * Why it exists: the probe runs four programs (`cargo`, `rustc`, `lldb-dap`, `DevToolsSecurity`), and `codebook_status` is polled often, so one probe answers every call for {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} after it answered, and calls made while it runs wait for it instead of starting another. A probe that threw answers only the calls that waited for it: the next call probes again. A run's own preparation probes again before it builds, so a reused answer never lets a run start on a toolchain that went away.
 *
 * @param inputs - The probe, the clock and the reuse time ({@link RustToolchainStatusInputs}).
 * @returns A function that answers the toolchain status; it never rejects (a probe that threw reads as not ready, with no manifest fact).
 * @example
 * const checkRustToolchain = createRustToolchainStatusCheck({ probe: () => probeRustToolchain(workspace) })
 * await checkRustToolchain() // => { ready: true, missing: [], cargoVersion: 'cargo 1.100.0 (…)', … }, after one probe
 * await checkRustToolchain() // => the same answer, without a probe, within 10 s of it
 */
export function createRustToolchainStatusCheck(
  inputs: RustToolchainStatusInputs,
): () => Promise<RustToolchainStatus> {
  const {
    probe,
    now = () => performance.now(),
    reuseMs = RUST_TOOLCHAIN_STATUS_REUSE_MS,
  } = inputs
  let remembered: RememberedProbe | undefined
  return () => {
    // A probe still running, or one that answered within the reuse time, answers this call too.
    if (
      remembered &&
      (remembered.answeredAtMs === undefined ||
        now() - remembered.answeredAtMs < reuseMs)
    )
      return remembered.status
    const current: RememberedProbe = {
      status: probe().then(
        (status) => {
          current.answeredAtMs = now()
          return status
        },
        (error: unknown) => {
          // A probe that threw is not reused: the next call probes again.
          if (remembered === current) remembered = undefined
          return unprobedStatus(error)
        },
      ),
    }
    remembered = current
    return current.status
  }
}
