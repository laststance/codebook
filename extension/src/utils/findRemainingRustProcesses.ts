import { basename } from 'node:path'

import {
  listProcesses,
  type ListedProcess,
} from '../runtimeSupport/utils/listProcesses'

import { isProcessGone } from './isProcessGone'
import { readProcessStart } from './readProcessStart'
import { settledWithin } from './settledWithin'

/** A process Codebook did not start but must see end: its id, its start as read while it was certainly the one observed, and the program name a sentence names it by. */
export type RecordedRustProcess = {
  pid: number
  /** The start {@link readProcessStart} read while the process was certainly the one recorded; `undefined` when it was observed but its start could not be confirmed, so only its id's end can show it ended. */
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

/** What the listings of `lldb-dap`'s process tree observed while `lldb-dap` was in them ({@link recordAdapterTree}). */
export type RecordedAdapterTree = {
  /** `lldb-dap`'s direct children: the debug helper (`debugserver` on macOS). */
  helpers: RecordedRustProcess[]
  /** The helpers' children that run the test binary: the test process, found also when no `process` event named it. */
  targets: RecordedRustProcess[]
  /** Whether a listing that saw `lldb-dap` began after `lldb-dap` answered the `launch`: only then had every helper of the launch started, so a helper no listing saw did not exist. */
  coversLaunch: boolean
}

/** How far the one `launch` of a session reached `lldb-dap`: not forwarded, forwarded (a target may exist), or refused by `lldb-dap` (no test process was created). */
export type RustLaunchEvidence = 'not-sent' | 'sent' | 'refused'

/** What a `rust-test` debug session showed about the processes it may have left: the evidence {@link findRemainingRustProcesses} judges. */
export type RustSessionEvidence = {
  launch: RustLaunchEvidence
  /** Whether the adapter reported the target's end (DAP `exited`). */
  exitedSeen: boolean
  /** The test process the DAP `process` event named; absent when no such event came. */
  testProcess?: NamedRustTestProcess
  /** What the listings of `lldb-dap`'s tree observed; absent while none saw `lldb-dap`. */
  adapterTree?: RecordedAdapterTree
  /** Whether a process not yet identified can still be: `lldb-dap` is not known gone, or a listing begun while it may have lived is still under way. Once `false`, no later stop can learn more, so what is unknown is reported apart and never holds the run. */
  canStillRecord: boolean
  /** The test binary's path, named when the test process was never identified. */
  testBinary: string
}

/** What {@link findRemainingRustProcesses} found. */
export type RustCleanupJudgement = {
  /** One sentence per process that may still run and that a later stop can observe again; while one is listed the stop is unfinished. */
  remaining: string[]
  /** One sentence per process whose end no later stop can observe: it was never identified while `lldb-dap` lived, and `lldb-dap` is gone. */
  unconfirmable: string[]
}

/** The read-only process probes {@link findRemainingRustProcesses} and the recording use; it holds no way to signal a process. */
export type RustProcessProbe = {
  isProcessGone(pid: number): boolean
  readStart(pid: number): Promise<string | undefined>
  /** The direct children of a process, with their program file names, from one listing; `undefined` when the parent itself is not in that listing (it ended, so whose children the listed processes are cannot be told). */
  listChildren(
    parentPid: number,
  ): Promise<Array<{ pid: number; program: string }> | undefined>
}

/** What one judgement of a process found: it ended, it may still run and a later stop can look again, or no later stop can tell. */
type ProcessVerdict =
  | { kind: 'gone' }
  | { kind: 'remaining'; sentence: string }
  | { kind: 'unconfirmable'; sentence: string }

/** The sentence of a test that a launch may have started while the debugger, still running, has named neither its id nor its end. */
const TEST_NOT_NAMED =
  'the test process may still be running (the debugger reported neither its id nor its end)'

/** The sentence of a debug helper no listing has seen yet while `lldb-dap` may still start or hold one. */
const HELPER_NOT_LISTED =
  "the debugger's helper process may still be running (it could not be listed)"

/** The notice of a debug helper no listing saw while `lldb-dap` lived. */
const HELPER_NEVER_LISTED =
  "the debugger's helper process may still be running: it could not be listed while the debugger ran, so Codebook cannot check whether it ended"

/** A verdict that the process ended. */
const GONE: ProcessVerdict = { kind: 'gone' }

/**
 * The program file name of a listed command line: its first word without its folder.
 * @example programOf('/Library/Developer/CommandLineTools/usr/bin/debugserver --fd 5 --setsid') // => 'debugserver'
 */
function programOf(command: string): string {
  return basename(command.trim().split(/\s+/)[0] ?? '')
}

/**
 * Reads a parent's direct children from one process listing, but only when the parent is in that listing: a parent that ended has no children to tell, since its children were handed to another process.
 * Called by {@link REAL_RUST_PROCESS_PROBE}'s `listChildren`.
 * @param listed - One listing with parent ids ({@link listProcesses} with `withParentPids`).
 * @param parentPid - The process whose children are read.
 * @returns The children with their program names, or `undefined` when the parent is not listed.
 * @example childrenInListing([{ pid: 4100, command: 'lldb-dap' }, { pid: 4101, parentPid: 4100, command: 'debugserver --setsid' }], 4100) // => [{ pid: 4101, program: 'debugserver' }]
 */
export function childrenInListing(
  listed: readonly ListedProcess[],
  parentPid: number,
): Array<{ pid: number; program: string }> | undefined {
  if (!listed.some((entry) => entry.pid === parentPid)) return undefined
  return listed
    .filter((entry) => entry.parentPid === parentPid)
    .map((entry) => ({ pid: entry.pid, program: programOf(entry.command) }))
}

/** The real probes: signal 0, the start reader the owned Node runs use, and this user's process listing with parents. */
export const REAL_RUST_PROCESS_PROBE: RustProcessProbe = {
  isProcessGone,
  readStart: (pid) => readProcessStart(pid),
  async listChildren(parentPid) {
    return childrenInListing(
      await listProcesses({ withParentPids: true }),
      parentPid,
    )
  },
}

/** One look at `lldb-dap`'s tree: its children, and each child's children that run the test binary, with the parent each was listed under. */
type TreeSnapshot = {
  helpers: Array<{ pid: number; program: string }>
  targets: Array<{ pid: number; program: string; parentPid: number }>
  /** `lldb-dap` and each helper whose own listing showed it: only their child lists are complete. */
  listedParents: number[]
}

/**
 * Looks once at `lldb-dap`'s tree: its children, then each child's children that run the test binary.
 * Called twice by {@link recordAdapterTree}, before and after the starts are read.
 * @returns The snapshot, or `undefined` when `lldb-dap` is not in the listing.
 * @example await snapshotTree(4100, 'fallow_types-1a2b3c', probe) // => { helpers: [{ pid: 4101, program: 'debugserver' }], targets: [{ pid: 4242, program: 'fallow_types-1a2b3c', parentPid: 4101 }] }
 */
async function snapshotTree(
  adapterPid: number,
  testProgram: string,
  probe: RustProcessProbe,
): Promise<TreeSnapshot | undefined> {
  const helpers = await probe.listChildren(adapterPid)
  if (!helpers) return undefined
  const childLists = await Promise.all(
    helpers.map(async (helper) => ({
      parentPid: helper.pid,
      // `undefined` for a helper that ended before its own listing: its children cannot be told.
      children: await probe.listChildren(helper.pid),
    })),
  )
  // Only a process that runs the test binary is the test; another child of the helper is not.
  const targets = childLists.flatMap(({ parentPid, children }) =>
    (children ?? [])
      .filter((child) => child.program === testProgram)
      .map((child) => ({ ...child, parentPid })),
  )
  const listedParents = [
    adapterPid,
    ...childLists
      .filter(({ children }) => children !== undefined)
      .map(({ parentPid }) => parentPid),
  ]
  return { helpers, targets, listedParents }
}

/**
 * Says what one observed process is after its start was read: identified (the same process is still under the same parent in the later listing, so the start is its own), ended (its parent's complete child list no longer has it), or observed only (its start could not be read, or the later listing could not tell).
 * Called by {@link recordAdapterTree} for each process of the first listing.
 * @param observed - The process as first listed, with its parent.
 * @param start - The start read after the first listing.
 * @param after - The later listing's parent-child pairs, or `undefined` when it saw no `lldb-dap`.
 * @returns The record, or `undefined` for a process that ended between the listings.
 * @example confirmedRecord({ pid: 4101, program: 'debugserver', parentPid: 4100 }, 'Sat Dec 12 18:42:19 2026', after) // => { pid: 4101, program: 'debugserver', start: 'Sat Dec 12 18:42:19 2026' }
 */
function confirmedRecord(
  observed: { pid: number; program: string; parentPid: number },
  start: string | undefined,
  after: { pairs: Set<string>; parents: Set<number> } | undefined,
): RecordedRustProcess | undefined {
  const { pid, program, parentPid } = observed
  const isStillChild = after?.pairs.has(`${parentPid}:${pid}`) === true
  // A child cannot leave a living parent except by ending.
  if (!isStillChild && after?.parents.has(parentPid)) return undefined
  return { pid, program, start: isStillChild ? start : undefined }
}

/**
 * Turns a later snapshot into the parent-child pairs and the parents with a complete child list that {@link confirmedRecord} checks against.
 * @example pairsOf({ helpers: [{ pid: 4101, program: 'debugserver' }], targets: [], listedParents: [4100, 4101] }, 4100).pairs // => Set { '4100:4101' }
 */
function pairsOf(
  snapshot: TreeSnapshot,
  adapterPid: number,
): { pairs: Set<string>; parents: Set<number> } {
  return {
    pairs: new Set([
      ...snapshot.helpers.map((helper) => `${adapterPid}:${helper.pid}`),
      ...snapshot.targets.map((target) => `${target.parentPid}:${target.pid}`),
    ]),
    parents: new Set(snapshot.listedParents),
  }
}

/**
 * Records `lldb-dap`'s tree while `lldb-dap` lives, so a stop can later tell its helper and the test gone without signalling them.
 * A start is kept only when the process is still under the same parent in a second listing taken after the start was read, so a start read from another process that took the id is never kept; a process seen but not confirmed is kept with no start.
 * Called by {@link VscodeRustLldbDebugger} at the answer to the `launch`, at the `process` event, at a pause while no listing covered the launch, and at each stop while `lldb-dap` may live.
 * @param adapterPid - The `lldb-dap` process Codebook spawned.
 * @param testProgram - The test binary's file name; a helper's child that runs another program is not recorded.
 * @param probe - The probes in use.
 * @returns What the listings observed, or `undefined` when the first listing did not show `lldb-dap` (it ended, so whose children the listed processes are cannot be told) or failed. Never rejects.
 * @example await recordAdapterTree(4100, 'fallow_types-1a2b3c', REAL_RUST_PROCESS_PROBE) // => { helpers: [{ pid: 4101, start: 'Sat Dec 12 18:42:19 2026', program: 'debugserver' }], targets: [] }
 */
export async function recordAdapterTree(
  adapterPid: number,
  testProgram: string,
  probe: RustProcessProbe,
): Promise<Omit<RecordedAdapterTree, 'coversLaunch'> | undefined> {
  try {
    const before = await snapshotTree(adapterPid, testProgram, probe)
    if (!before) return undefined
    const observed = [
      ...before.helpers.map((helper) => ({ ...helper, parentPid: adapterPid })),
      ...before.targets,
    ]
    const starts = await Promise.all(
      observed.map((entry) =>
        probe.readStart(entry.pid).catch(() => undefined),
      ),
    )
    const after = await snapshotTree(adapterPid, testProgram, probe).catch(
      () => undefined,
    )
    const check = after && pairsOf(after, adapterPid)
    const records = observed.map((entry, index) =>
      confirmedRecord(entry, starts[index], check),
    )
    return {
      helpers: records.slice(0, before.helpers.length).filter(isRecorded),
      targets: records.slice(before.helpers.length).filter(isRecorded),
    }
  } catch {
    return undefined
  }
}

/** Keeps a record that is one. */
function isRecorded(
  record: RecordedRustProcess | undefined,
): record is RecordedRustProcess {
  return record !== undefined
}

/**
 * Adds one listing's records to those kept, by id and start: a confirmed record replaces the unconfirmed ones of its id (they showed the same process), the same id with another confirmed start is another process and is kept beside it, and an unconfirmed look adds the id only when nothing of it is kept. Nothing confirmed is dropped, so an earlier listing never hides what a later one saw.
 * @example mergeProcessRecords([{ pid: 4101, start: undefined, program: 'debugserver' }], [{ pid: 4101, start: 'S', program: 'debugserver' }]) // => [{ pid: 4101, start: 'S', program: 'debugserver' }]
 */
function mergeProcessRecords(
  kept: readonly RecordedRustProcess[],
  observed: readonly RecordedRustProcess[],
): RecordedRustProcess[] {
  let merged = [...kept]
  for (const record of observed) {
    const sameId = merged.filter((earlier) => earlier.pid === record.pid)
    if (record.start === undefined) {
      // An unconfirmed look at an id already kept adds nothing the kept record does not judge.
      if (sameId.length === 0) merged.push(record)
      continue
    }
    if (sameId.some((earlier) => earlier.start === record.start)) continue
    merged = merged.filter(
      (earlier) => earlier.pid !== record.pid || earlier.start !== undefined,
    )
    merged.push(record)
  }
  return merged
}

/**
 * Adds one listing of `lldb-dap`'s tree to what the session recorded.
 * Called by {@link VscodeRustLldbDebugger} each time a listing saw `lldb-dap`.
 * @param kept - What earlier listings recorded; `undefined` before the first.
 * @param observed - What the listing recorded ({@link recordAdapterTree}).
 * @param coversLaunch - Whether that listing began after `lldb-dap` answered the `launch`.
 * @returns The records of both, covering the launch once any listing did.
 * @example mergeAdapterTrees(undefined, { helpers: [helper], targets: [] }, true) // => { helpers: [helper], targets: [], coversLaunch: true }
 */
export function mergeAdapterTrees(
  kept: RecordedAdapterTree | undefined,
  observed: Omit<RecordedAdapterTree, 'coversLaunch'>,
  coversLaunch: boolean,
): RecordedAdapterTree {
  return {
    helpers: mergeProcessRecords(kept?.helpers ?? [], observed.helpers),
    targets: mergeProcessRecords(kept?.targets ?? [], observed.targets),
    coversLaunch: Boolean(kept?.coversLaunch) || coversLaunch,
  }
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
 * Words one recorded process that may still run, for the sentence of an unconfirmed stop.
 * @example describeRemaining({ pid: 4242, start: undefined, program: 'fallow_types-1a2b' }, 'alive') // => 'fallow_types-1a2b (pid 4242) is still running'
 */
function describeRemaining(
  recorded: Pick<RecordedRustProcess, 'pid' | 'program'>,
  state: 'alive' | 'unknown',
): ProcessVerdict {
  return {
    kind: 'remaining',
    sentence:
      state === 'alive'
        ? `${recorded.program} (pid ${recorded.pid}) is still running`
        : `${recorded.program} (pid ${recorded.pid}) may still be running`,
  }
}

/**
 * Judges one recorded process: no process has its id, or the process with its id started at another time (another process took the id), means it ended.
 * @returns `gone`; `remaining` for the same start or a start that cannot be read now (a later stop reads again); for a process whose start was never confirmed and whose id is taken, `remaining` while it can still be identified, else `unconfirmable` (no later stop can tell it from another process with that id).
 * @example await judgeRecorded({ pid: 4242, start: 'Sat Dec 12 18:42:20 2026', program: 't' }, true, probe, deadline) // => { kind: 'gone' }
 */
async function judgeRecorded(
  recorded: RecordedRustProcess,
  canStillRecord: boolean,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<ProcessVerdict> {
  if (probe.isProcessGone(recorded.pid)) return GONE
  if (recorded.start === undefined)
    return canStillRecord
      ? describeRemaining(recorded, 'unknown')
      : {
          kind: 'unconfirmable',
          sentence: `${recorded.program} may still be running: Codebook could not confirm which process it was while the debugger ran, so it cannot check whether it ended`,
        }
  // With no time left nothing is read; the next stop reads again.
  const startsNow =
    Date.now() < deadlineAtMs
      ? await beforeDeadline(probe.readStart(recorded.pid), deadlineAtMs)
      : undefined
  if (startsNow === undefined) return describeRemaining(recorded, 'unknown')
  return startsNow === recorded.start
    ? describeRemaining(recorded, 'alive')
    : GONE
}

/**
 * Judges the test process the `process` event named: by its id first, then by its start (the event's read, else the start a listing confirmed for the same id).
 * @returns The verdict; a start read still under way at the deadline leaves the test `remaining`, since it settles later.
 */
async function judgeNamedTest(
  named: NamedRustTestProcess,
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<ProcessVerdict> {
  if (probe.isProcessGone(named.pid)) return GONE
  const isRead = await settledWithin(
    named.start,
    Math.max(0, deadlineAtMs - Date.now()),
  )
  if (!isRead) return describeRemaining(named, 'unknown')
  const listed = evidence.adapterTree?.targets.find(
    (target) => target.pid === named.pid,
  )
  const start = (await named.start) ?? listed?.start
  return judgeRecorded(
    { pid: named.pid, program: named.program, start },
    evidence.canStillRecord,
    probe,
    deadlineAtMs,
  )
}

/**
 * The verdict on a test no event named and no listing identified: a launch that `lldb-dap` refused or never got created none; otherwise it may still run, which a later stop can learn while `lldb-dap` may live, and no stop can learn once it is gone.
 * @example unidentifiedTest({ launch: 'sent', canStillRecord: false, testBinary: '/repo/target/debug/deps/fallow_types-1a2b3c' } as RustSessionEvidence).kind // => 'unconfirmable'
 */
function unidentifiedTest(evidence: RustSessionEvidence): ProcessVerdict[] {
  if (evidence.launch !== 'sent') return []
  if (evidence.canStillRecord)
    return [{ kind: 'remaining', sentence: TEST_NOT_NAMED }]
  return [
    {
      kind: 'unconfirmable',
      sentence: `the test binary ${basename(evidence.testBinary)} may still be running: the debugger ended before it named the test's process, so Codebook cannot check it (look for a process running ${evidence.testBinary})`,
    },
  ]
}

/**
 * Judges whether the test process ended, from the session's evidence.
 * @returns The verdicts: none when the adapter reported the test's end; else the named test, else each test process a listing found, else the verdict on a test never identified.
 */
async function judgeTest(
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<ProcessVerdict[]> {
  if (evidence.exitedSeen) return []
  if (evidence.testProcess)
    return [
      await judgeNamedTest(evidence.testProcess, evidence, probe, deadlineAtMs),
    ]
  const targets = evidence.adapterTree?.targets ?? []
  // A test process a listing found is judged even after a refused launch: the refusal may have come after the process started.
  if (targets.length > 0)
    return judgeEach(targets, evidence.canStillRecord, probe, deadlineAtMs)
  return unidentifiedTest(evidence)
}

/**
 * Judges each recorded process, one after another.
 * @example await judgeEach([helper], true, probe, deadline) // => [{ kind: 'gone' }]
 */
async function judgeEach(
  recorded: readonly RecordedRustProcess[],
  canStillRecord: boolean,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<ProcessVerdict[]> {
  const verdicts: ProcessVerdict[] = []
  for (const process of recorded)
    verdicts.push(
      await judgeRecorded(process, canStillRecord, probe, deadlineAtMs),
    )
  return verdicts
}

/**
 * Judges whether the debug helpers `lldb-dap` started ended.
 * @returns The verdicts: none before a `launch` reached `lldb-dap`; each helper a listing saw; and, when none was seen and no listing covered the launch, the verdict on a helper never listed.
 */
async function judgeHelpers(
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<ProcessVerdict[]> {
  if (evidence.launch === 'not-sent') return []
  const helpers = evidence.adapterTree?.helpers ?? []
  if (helpers.length > 0)
    return judgeEach(helpers, evidence.canStillRecord, probe, deadlineAtMs)
  // A listing after the launch's answer that saw no helper shows that none ran.
  if (evidence.adapterTree?.coversLaunch) return []
  return [
    evidence.canStillRecord
      ? { kind: 'remaining', sentence: HELPER_NOT_LISTED }
      : { kind: 'unconfirmable', sentence: HELPER_NEVER_LISTED },
  ]
}

/**
 * Finds the processes of a `rust-test` debug session that may still run after the adapter's process group ended, by evidence only: Codebook never signals a process it did not spawn, since its id can be reused between a look and a signal.
 *
 * A process counts as ended when the adapter reported `exited` (the test), when no `launch` reached the adapter or the adapter refused it before any test process was identified, or when no process has its recorded id with its recorded start. A process that may still run is `remaining` when a later stop can observe it again, and `unconfirmable` when none can: it was never identified while `lldb-dap` lived, and `lldb-dap` is gone. So a stop never repeats an answer that no observation can change.
 * Called by {@link VscodeRustLldbDebugger} at the end of its stop, after the graceful disconnect and the adapter group's end.
 *
 * @param evidence - What the session showed.
 * @param probe - The read-only probes in use.
 * @param deadlineAtMs - When the stop deadline ends (`Date.now()` time); a read still pending then is unknown.
 * @returns The sentences, the test's first, each naming its program and, for a remaining process, its pid.
 * @example
 * await findRemainingRustProcesses({ launch: 'sent', exitedSeen: true, canStillRecord: false, testBinary: '/repo/target/debug/deps/t' }, REAL_RUST_PROCESS_PROBE, Date.now() + 5_000) // => { remaining: [], unconfirmable: [] }
 */
export async function findRemainingRustProcesses(
  evidence: RustSessionEvidence,
  probe: RustProcessProbe,
  deadlineAtMs: number,
): Promise<RustCleanupJudgement> {
  const verdicts = [
    ...(await judgeTest(evidence, probe, deadlineAtMs)),
    ...(await judgeHelpers(evidence, probe, deadlineAtMs)),
  ]
  const sentencesOf = (kind: 'remaining' | 'unconfirmable'): string[] =>
    verdicts.flatMap((verdict) =>
      verdict.kind === kind ? [verdict.sentence] : [],
    )
  return {
    remaining: sentencesOf('remaining'),
    unconfirmable: sentencesOf('unconfirmable'),
  }
}
