import { basename } from 'node:path'

import { listProcesses } from '../runtimeSupport/utils/listProcesses'

import { isProcessGone } from './isProcessGone'
import { readProcessStart } from './readProcessStart'

/** A process Codebook did not start but must see end: its id, its start as read while its owner still held it, and the program name a sentence names it by. */
export type RecordedRustProcess = {
  pid: number
  /** The start {@link readProcessStart} read while the process was certainly the one recorded; `undefined` when it could not be read. */
  start: string | undefined
  /** The program's file name, without its folder. */
  program: string
}

/** The test process the DAP `process` event named: its id and program known at once, its start a read begun right then, while the id certainly named the test. */
export type NamedRustTestProcess = Pick<
  RecordedRustProcess,
  'pid' | 'program'
> & {
  /** What {@link readProcessStart} reads; `undefined` when it could not be read. Never rejects. */
  start: Promise<string | undefined>
}

/** What a `rust-test` debug session showed about the processes it may have left: the evidence {@link findRemainingRustProcesses} judges. */
export type RustSessionEvidence = {
  /** Whether a target may exist: a `launch` request reached `lldb-dap` and `lldb-dap` did not refuse it. Without one, or after a refusal, no target was created. */
  targetMayExist: boolean
  /** Whether the adapter reported the target's end (DAP `exited`). */
  exitedSeen: boolean
  /** The test process the DAP `process` event named; absent when no such event came. */
  testProcess?: NamedRustTestProcess
  /** `lldb-dap`'s direct children (the debug helper, `debugserver` on macOS) listed while `lldb-dap` lived: when the `process` event came, or at the stop when none came; rejects when the listing failed. */
  helpers?: Promise<RecordedRustProcess[]>
}

/** The read-only process probes {@link findRemainingRustProcesses} and the recording use; it holds no way to signal a process. */
export type RustProcessProbe = {
  isProcessGone(pid: number): boolean
  readStart(pid: number): Promise<string | undefined>
  /** The direct children of a process, with their program file names. */
  listChildren(
    parentPid: number,
  ): Promise<Array<{ pid: number; program: string }>>
}

/**
 * The program file name of a listed command line: its first word without its folder.
 * @example programOf('/Library/Developer/CommandLineTools/usr/bin/debugserver --fd 5 --setsid') // => 'debugserver'
 */
function programOf(command: string): string {
  return basename(command.trim().split(/\s+/)[0] ?? '')
}

/** The real probes: signal 0, the start reader the owned Node runs use, and this user's process listing with parents. */
export const REAL_RUST_PROCESS_PROBE: RustProcessProbe = {
  isProcessGone,
  readStart: (pid) => readProcessStart(pid),
  async listChildren(parentPid) {
    const listed = await listProcesses({ withParentPids: true })
    return listed
      .filter((entry) => entry.parentPid === parentPid)
      .map((entry) => ({ pid: entry.pid, program: programOf(entry.command) }))
  },
}

/**
 * Records `lldb-dap`'s direct children with their starts while `lldb-dap` lives, so the stop can later tell them gone without signalling them.
 * Called by {@link VscodeRustLldbDebugger} when the DAP `process` event arrives, or at its stop when none came.
 * @param adapterPid - The `lldb-dap` process Codebook spawned.
 * @param probe - The probes in use.
 * @returns The children; rejects when the listing failed.
 * @example await recordAdapterChildren(4100, REAL_RUST_PROCESS_PROBE) // => [{ pid: 4101, start: 'Sat Dec 12 18:42:20 2026', program: 'debugserver' }]
 */
export async function recordAdapterChildren(
  adapterPid: number,
  probe: RustProcessProbe,
): Promise<RecordedRustProcess[]> {
  const children = await probe.listChildren(adapterPid)
  return Promise.all(
    children.map(async (child) => ({
      ...child,
      start: await probe.readStart(child.pid).catch(() => undefined),
    })),
  )
}

/**
 * Settles with the promise's value, or `undefined` once the deadline passed first or the promise rejected.
 * @example await beforeDeadline(readStart(4242), Date.now() + 1_000) // => 'Sat Dec 12 18:42:20 2026'
 */
async function beforeDeadline<Value>(
  promise: Promise<Value>,
  deadlineAtMs: number,
): Promise<Value | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise.catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(
          () => resolve(undefined),
          Math.max(0, deadlineAtMs - Date.now()),
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Tells whether a recorded process ended: no process has its id, or the process with its id started at another time (another process took the id).
 * @returns `gone`, `alive` (same id, same start), or `unknown` (a start that cannot be read now or was not read then).
 * @example await identityState({ pid: 4242, start: 'Sat Dec 12 18:42:20 2026', program: 't' }, probe, deadline) // => 'gone'
 */
async function identityState(
  recorded: RecordedRustProcess,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<'gone' | 'alive' | 'unknown'> {
  if (probe.isProcessGone(recorded.pid)) return 'gone'
  if (recorded.start === undefined) return 'unknown'
  const startsNow = await beforeDeadline(
    probe.readStart(recorded.pid),
    deadlineAtMs,
  )
  if (startsNow === undefined) return 'unknown'
  return startsNow === recorded.start ? 'alive' : 'gone'
}

/**
 * Words one recorded process that may still run, for the sentence of an unconfirmed stop.
 * @example describeRemaining({ pid: 4242, start: undefined, program: 'fallow_types-1a2b' }, 'alive') // => 'fallow_types-1a2b (pid 4242) is still running'
 */
function describeRemaining(
  recorded: RecordedRustProcess,
  state: 'alive' | 'unknown',
): string {
  return state === 'alive'
    ? `${recorded.program} (pid ${recorded.pid}) is still running`
    : `${recorded.program} (pid ${recorded.pid}) may still be running`
}

/**
 * Judges whether the test process ended, from the session's evidence.
 * @returns The sentence for a test that may still run, or `undefined` when it is known to have ended.
 */
async function remainingTest(
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<string | undefined> {
  // No launch reached the adapter or the adapter refused it, so no target exists; or the adapter reported the target's end.
  if (!evidence.targetMayExist || evidence.exitedSeen) return undefined
  const named = evidence.testProcess
  if (!named)
    return 'the test process may still be running (the debugger reported neither its id nor its end)'
  // A start read still under way at the deadline leaves the test unknown, named by its id.
  const recorded: RecordedRustProcess = {
    pid: named.pid,
    program: named.program,
    start: await beforeDeadline(named.start, deadlineAtMs),
  }
  const state = await identityState(recorded, probe, deadlineAtMs)
  return state === 'gone' ? undefined : describeRemaining(recorded, state)
}

/**
 * Judges whether the debug helpers `lldb-dap` started ended.
 * @returns The sentences for helpers that may still run; empty when none was recorded or all ended.
 */
async function remainingHelpers(
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<string[]> {
  if (!evidence.helpers) return []
  const helpers = await beforeDeadline(evidence.helpers, deadlineAtMs)
  if (!helpers)
    return [
      "the debugger's helper process may still be running (it could not be listed)",
    ]
  const remaining: string[] = []
  // Each helper is judged by its own recorded identity.
  for (const helper of helpers) {
    const state = await identityState(helper, probe, deadlineAtMs)
    if (state !== 'gone') remaining.push(describeRemaining(helper, state))
  }
  return remaining
}

/**
 * Finds the processes of a `rust-test` debug session that may still run after the adapter's process group ended, by evidence only: Codebook never signals a process it did not spawn, since its id can be reused between a look and a signal.
 *
 * The test ended when no `launch` reached the adapter or the adapter refused it, when the adapter reported `exited`, or when no process has the recorded id with the recorded start. Each helper recorded while `lldb-dap` lived must likewise be gone. Anything that cannot be read is unknown, and unknown counts as remaining.
 * Called by {@link VscodeRustLldbDebugger} at the end of its stop, after the graceful disconnect and the adapter group's end.
 *
 * @param evidence - What the session showed.
 * @param probe - The read-only probes in use.
 * @param deadlineAtMs - When the stop deadline ends (`Date.now()` time); a read still pending then is unknown.
 * @returns One sentence per process that may still run, naming its program and pid; empty when every process is known to be gone.
 * @example
 * await findRemainingRustProcesses({ targetMayExist: true, exitedSeen: true }, REAL_RUST_PROCESS_PROBE, Date.now() + 5_000) // => []
 */
export async function findRemainingRustProcesses(
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<string[]> {
  const test = await remainingTest(evidence, probe, deadlineAtMs)
  const helpers = await remainingHelpers(evidence, probe, deadlineAtMs)
  return test ? [test, ...helpers] : helpers
}
