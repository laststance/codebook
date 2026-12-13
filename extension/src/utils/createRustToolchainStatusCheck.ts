import { RUST_TOOLCHAIN_STATUS_REUSE_MS } from '../constants'
import type { RustToolchainStatus } from '../rustTestRuntimeTypes'

import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { systemErrorCode } from './systemErrorCode'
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
}

/** A system error name (`EACCES`, `ENOENT`, `ERR_…`): the only part of a thrown probe error the chat is given, since its message can hold a private path. */
const SYSTEM_ERROR_NAME = /^[A-Z][A-Z0-9_]*$/

/**
 * Words a probe that threw as a toolchain that is not ready, so the readiness never rejects.
 * @param error - What the probe threw.
 * @returns Not ready, with one sentence naming what could not be checked, the system error name ({@link systemErrorCode}) or "an unexpected error" when it has none, and the next step; never the error's message, which can hold a private path; no `hasCargoManifest`, since the probe never looked for the manifest.
 * @example unprobedStatus(Object.assign(new Error('EACCES: permission denied, mkdtemp \'/Users/ada/tmp/x\''), { code: 'EACCES' })).missing[0] // => 'Codebook could not check the Rust toolchain (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) because of system error EACCES; nothing was run. Call codebook_status again.'
 */
function unprobedStatus(error: unknown): RustToolchainStatus {
  const code = systemErrorCode(error)
  // Only a code of the system's own shape is named; anything else could be text of the error's.
  const cause = SYSTEM_ERROR_NAME.test(code)
    ? `system error ${code}`
    : 'an unexpected error'
  return {
    ready: false,
    missing: [
      `Codebook could not check the Rust toolchain (\`cargo\`, \`rustc\`, \`lldb-dap\`, macOS Developer Mode) because of ${cause}; nothing was run. Call codebook_status again.`,
    ],
    executables: {},
  }
}

/**
 * Words a probe still running when one call's wait ended, so `codebook_status` answers in time and states no fact the probe has not read yet.
 * @param waitMs - How long the call waited.
 * @param reuseMs - How long the check's answer is given again once it answered.
 * @returns Not ready, with one sentence saying the check still runs and when a status call answers with what it found; no version, no `hasCargoManifest`, no Developer Mode and no program path.
 * @example stillRunningStatus(2_000, 10_000).missing[0] // => 'The Rust toolchain check (`cargo`, `rustc`, `lldb-dap`, macOS Developer Mode) did not answer within 2 seconds and is still running; nothing of the repository was run. Call codebook_status again: it waits for the check while it runs, and answers with what the check found for 10 seconds after the check answered.'
 */
function stillRunningStatus(
  waitMs: number,
  reuseMs: number,
): RustToolchainStatus {
  return {
    ready: false,
    missing: [
      `The Rust toolchain check (\`cargo\`, \`rustc\`, \`lldb-dap\`, macOS Developer Mode) did not answer within ${secondsText(waitMs)} and is still running; nothing of the repository was run. Call codebook_status again: it waits for the check while it runs, and answers with what the check found for ${secondsText(reuseMs)} after the check answered.`,
    ],
    executables: {},
  }
}

/**
 * Makes the passive Rust toolchain check behind `codebook_status`'s `rust-test` readiness and a `rust-test` start's prerequisites; created once per editor window by `createEnvironment`.
 *
 * Why it exists: the probe runs four programs (`cargo`, `rustc`, `lldb-dap`, `DevToolsSecurity`), and `codebook_status` is polled often, so one probe answers every call for {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} after it answered, and calls made while it runs wait for it instead of starting another. A probe that threw answers only the calls that waited for it: the next call probes again. A run's own preparation probes again before it builds, so a reused answer never lets a run start on a toolchain that went away.
 * Bound: a call that names a wait (`codebook_status`, {@link RUST_TOOLCHAIN_STATUS_WAIT_MS}) answers "still checking" once it passes, while the probe goes on; a call without a wait (a start) waits for the probe's own answer. Either way the answer is stamped when it arrives and given to every call within the reuse time from then, as any answer is; a call after it probes again, so no call is given an answer older than the reuse time.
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
  /** Gives the answer a call waits for: the probe still running, or the one that answered within the reuse time; else a new probe's. */
  const probeForCall = (): Promise<RustToolchainStatus> => {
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
  return async (wait) => {
    const answer = probeForCall()
    if (!wait) return answer
    const status = await waitWithin(answer, {
      timeoutMs: wait.waitMs,
      signal: neverAborted,
      sleep: sleepUntilAborted,
    })
    // The probe goes on; its answer, once it arrives, serves calls for the reuse time like any other.
    return status ?? stillRunningStatus(wait.waitMs, reuseMs)
  }
}
