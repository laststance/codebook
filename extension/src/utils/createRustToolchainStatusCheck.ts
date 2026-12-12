import { RUST_TOOLCHAIN_STATUS_REUSE_MS } from '../constants'
import type { RustToolchainStatus } from '../rustTestRuntimeTypes'

import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin } from './waitWithin'

/** What {@link createRustToolchainStatusCheck} probes with and how it ages an answer. */
type RustToolchainStatusInputs = {
  /** Runs the passive probe: `probeRustToolchain` of the window's workspace in the editor, a scripted fake in tests. */
  probe: () => Promise<RustToolchainStatus>
  /** A monotonic clock in milliseconds; `performance.now` unless a test names its own. */
  now?: () => number
  /** How long an answer is given again, counted from when its probe answered; {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} unless a test names another. */
  reuseMs?: number
}

/** How long one call waits for the probe: `codebook_status` names {@link RUST_TOOLCHAIN_STATUS_WAIT_MS}; a start names none and waits for the probe's own answer. */
type RustToolchainStatusWait = { waitMs: number }

/** The probe in flight, or the last one that answered with when it answered. */
type RememberedProbe = {
  status: Promise<RustToolchainStatus>
  /** On the check's clock; absent while the probe runs. */
  answeredAtMs?: number
  /** Whether a call's wait ended before this probe answered: no call has its answer yet, so the next call is given it whatever its age. */
  isOwedToNextCall?: boolean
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
 * Words a probe still running when one call's wait ended, so `codebook_status` answers in time and states no fact the probe has not read yet.
 * @param waitMs - How long the call waited.
 * @returns Not ready, with one sentence saying the check still runs and that the next status call answers with what it found; no version, no `hasCargoManifest`, no Developer Mode and no program path.
 * @example stillRunningStatus(2_000).missing[0] // => 'The Rust toolchain check (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) did not answer within 2 seconds and is still running; nothing of the repository was run. Call codebook_status again: it answers with what the check found.'
 */
function stillRunningStatus(waitMs: number): RustToolchainStatus {
  return {
    ready: false,
    missing: [
      `The Rust toolchain check (\`cargo\`, \`rustc\`, \`lldb-dap\`, macOS Developer Mode) did not answer within ${secondsText(waitMs)} and is still running; nothing of the repository was run. Call codebook_status again: it answers with what the check found.`,
    ],
    executables: {},
  }
}

/**
 * Makes the passive Rust toolchain check behind `codebook_status`'s `rust-test` readiness and a `rust-test` start's prerequisites; created once per editor window by `createEnvironment`.
 *
 * Why it exists: the probe runs four programs (`cargo`, `rustc`, `lldb-dap`, `DevToolsSecurity`), and `codebook_status` is polled often, so one probe answers every call for {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} after it answered, and calls made while it runs wait for it instead of starting another. A probe that threw answers only the calls that waited for it: the next call probes again. A run's own preparation probes again before it builds, so a reused answer never lets a run start on a toolchain that went away.
 * Bound: a call that names a wait (`codebook_status`, {@link RUST_TOOLCHAIN_STATUS_WAIT_MS}) answers "still checking" once it passes, while the probe goes on; the next call is given that probe's answer, whatever its age, once it answered. A call without a wait (a start) waits for the probe's own answer.
 *
 * @param inputs - The probe, the clock and the reuse time ({@link RustToolchainStatusInputs}).
 * @returns A function that answers the toolchain status, within the wait it is given; it never rejects (a probe that threw reads as not ready, with no manifest fact).
 * @example
 * const checkRustToolchain = createRustToolchainStatusCheck({ probe: () => probeRustToolchain(workspace) })
 * await checkRustToolchain() // => { ready: true, missing: [], cargoVersion: 'cargo 1.100.0 (…)', … }, after one probe
 * await checkRustToolchain({ waitMs: 2_000 }) // => the same answer, without a probe, within 10 s of it
 */
export function createRustToolchainStatusCheck(
  inputs: RustToolchainStatusInputs,
): (wait?: RustToolchainStatusWait) => Promise<RustToolchainStatus> {
  const {
    probe,
    now = () => performance.now(),
    reuseMs = RUST_TOOLCHAIN_STATUS_REUSE_MS,
  } = inputs
  // The waits are bounded by their time alone; nothing aborts them.
  const neverAborted = new AbortController().signal
  let remembered: RememberedProbe | undefined
  /** Gives the probe a call waits for: one still running, one whose answer no call has yet, or one that answered within the reuse time; else a new one. */
  const probeForCall = (): RememberedProbe => {
    const known = remembered
    // A probe still running, one whose answer is owed to this call, or one that answered within the reuse time answers this call too.
    if (
      known &&
      (known.answeredAtMs === undefined ||
        known.isOwedToNextCall === true ||
        now() - known.answeredAtMs < reuseMs)
    ) {
      // An answered probe owes its answer to no later call once this call has it.
      if (known.answeredAtMs !== undefined) known.isOwedToNextCall = false
      return known
    }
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
    return current
  }
  return async (wait) => {
    const current = probeForCall()
    if (!wait) return current.status
    const status = await waitWithin(current.status, {
      timeoutMs: wait.waitMs,
      signal: neverAborted,
      sleep: sleepUntilAborted,
    })
    if (status) return status
    // The probe goes on; its answer is owed to the next call.
    current.isOwedToNextCall = true
    return stillRunningStatus(wait.waitMs)
  }
}
