import { RUST_TOOLCHAIN_STATUS_REUSE_MS } from '../constants'

import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { systemErrorCode } from './systemErrorCode'
import { waitWithin } from './waitWithin'

/** The part of a toolchain status every language's has. */
type ToolchainStatus = { ready: boolean; missing: string[] }

/** What {@link createToolchainStatusCheck} probes with, how it names the tools and how it ages an answer. */
export type ToolchainStatusInputs<Status extends ToolchainStatus> = {
  /** Runs the passive probe of the window's workspace in the editor, a scripted fake in tests. */
  probe: () => Promise<Status>
  /** The toolchain's name in a sentence (`Rust toolchain`) and what the probe looks at. */
  words: { toolchain: string; tools: string }
  /** Words a status that only names what is missing, for a probe that threw or still runs. */
  notReady: (missing: string) => Status
  /** A monotonic clock in milliseconds; `performance.now` unless a test names its own. */
  now?: () => number
  /** How long an answer is given again, counted from when its probe answered; {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} unless a test names another. */
  reuseMs?: number
}

/** How long one call waits for the probe: `codebook_status` names {@link RUST_TOOLCHAIN_STATUS_WAIT_MS}; a start names none and waits for the probe's own answer. */
type ToolchainStatusWait = { waitMs: number }

/** The probe in flight, or the last one that answered with when it answered. */
type RememberedProbe<Status> = {
  status: Promise<Status>
  /** On the check's clock; absent while the probe runs. */
  answeredAtMs?: number
}

/** A system error name (`EACCES`, `ENOENT`, `ERR_…`): the only part of a thrown probe error the chat is given, since its message can hold a private path. */
const SYSTEM_ERROR_NAME = /^[A-Z][A-Z0-9_]*$/

/**
 * Words a probe that threw, so the readiness never rejects: what could not be checked, the system error name ({@link systemErrorCode}) or "an unexpected error" when it has none, and the next step; never the error's message, which can hold a private path.
 * @param error - What the probe threw.
 * @param words - How the check names its tools.
 * @returns The sentence.
 * @example unprobedSentence(Object.assign(new Error('EACCES: …'), { code: 'EACCES' }), { toolchain: 'Rust toolchain', tools: '`cargo`' }) // => 'Codebook could not check the Rust toolchain (`cargo`) because of system error EACCES; nothing was run. Call codebook_status again.'
 */
function unprobedSentence(
  error: unknown,
  { toolchain, tools }: { toolchain: string; tools: string },
): string {
  const code = systemErrorCode(error)
  // Only a code of the system's own shape is named; anything else could be text of the error's.
  const cause = SYSTEM_ERROR_NAME.test(code)
    ? `system error ${code}`
    : 'an unexpected error'
  return `Codebook could not check the ${toolchain} (${tools}) because of ${cause}; nothing was run. Call codebook_status again.`
}

/**
 * Words a probe still running when one call's wait ended, so `codebook_status` answers in time and states no fact the probe has not read yet.
 * @param words - How the check names its tools.
 * @param waitMs - How long the call waited.
 * @param reuseMs - How long the check's answer is given again once it answered.
 * @returns The sentence.
 * @example stillRunningSentence({ toolchain: 'Rust toolchain', tools: '`cargo`' }, 2_000, 10_000) // => 'The Rust toolchain check (`cargo`) did not answer within 2 seconds and is still running; …'
 */
function stillRunningSentence(
  { toolchain, tools }: { toolchain: string; tools: string },
  waitMs: number,
  reuseMs: number,
): string {
  return `The ${toolchain} check (${tools}) did not answer within ${secondsText(waitMs)} and is still running; nothing of the repository was run. Call codebook_status again: it waits for the check while it runs, and answers with what the check found for ${secondsText(reuseMs)} after the check answered.`
}

/**
 * Makes the passive check of a language's tools behind a profile's readiness in `codebook_status` and its start's prerequisites; created once per editor window for each language by `createEnvironment`.
 *
 * Why it exists: a probe runs several programs (for Rust `cargo`, `rustc`, `lldb-dap` and `DevToolsSecurity`), and `codebook_status` is polled often, so one probe answers every call for {@link RUST_TOOLCHAIN_STATUS_REUSE_MS} after it answered, and calls made while it runs wait for it instead of starting another. A probe that threw answers only the calls that waited for it: the next call probes again. A run's own preparation probes again before it builds, so a reused answer never lets a run start on a toolchain that went away.
 * Bound: a call that names a wait (`codebook_status`, {@link RUST_TOOLCHAIN_STATUS_WAIT_MS}) answers "still checking" once it passes, while the probe goes on; a call without a wait (a start) waits for the probe's own answer. Either way the answer is stamped when it arrives and given to every call within the reuse time from then, as any answer is; a call after it probes again, so no call is given an answer older than the reuse time.
 *
 * @param inputs - The probe, its words, the clock and the reuse time ({@link ToolchainStatusInputs}).
 * @returns A function that answers the toolchain status, within the wait it is given; it never rejects (a probe that threw reads as not ready).
 * @example
 * const checkRustToolchain = createToolchainStatusCheck({ probe: () => probeRustToolchain(workspace), words, notReady })
 * await checkRustToolchain() // => { ready: true, missing: [], cargoVersion: 'cargo 1.100.0 (…)', … }, after one probe
 * await checkRustToolchain({ waitMs: 2_000 }) // => the same answer, without a probe, within 10 s of it
 */
export function createToolchainStatusCheck<Status extends ToolchainStatus>(
  inputs: ToolchainStatusInputs<Status>,
): (wait?: ToolchainStatusWait) => Promise<Status> {
  const {
    probe,
    words,
    notReady,
    now = () => performance.now(),
    reuseMs = RUST_TOOLCHAIN_STATUS_REUSE_MS,
  } = inputs
  // The waits are bounded by their time alone; nothing aborts them.
  const neverAborted = new AbortController().signal
  let remembered: RememberedProbe<Status> | undefined
  /** Gives the answer a call waits for: the probe still running, or the one that answered within the reuse time; else a new probe's. */
  const probeForCall = (): Promise<Status> => {
    // A probe still running, or one that answered within the reuse time, answers this call too.
    if (
      remembered &&
      (remembered.answeredAtMs === undefined ||
        now() - remembered.answeredAtMs < reuseMs)
    )
      return remembered.status
    const current: RememberedProbe<Status> = {
      status: probe().then(
        (status) => {
          current.answeredAtMs = now()
          return status
        },
        (error: unknown) => {
          // A probe that threw is not reused: the next call probes again.
          if (remembered === current) remembered = undefined
          return notReady(unprobedSentence(error, words))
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
    return status ?? notReady(stillRunningSentence(words, wait.waitMs, reuseMs))
  }
}
