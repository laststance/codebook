import { BUN_TEST_READY_REUSE_MS, BUN_TEST_STATUS_WAIT_MS } from '../constants'

import { readFileStamp } from './readFileStamp'
import {
  bunTestFindingWordsOf,
  bunTestPlatformGaps,
} from './requireBunTestRuntime'
import {
  findBunRuntime,
  type BunRuntimeFinding,
  type ResolvedBunRuntime,
  type RunBunProgram,
} from './resolveBunRuntime'
import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin } from './waitWithin'

/** What `codebook_status` reports as `profiles['node-test'].prerequisites.bunTest`: whether a run with `adapter: "bun-test"` can run here on a usable Bun, the sentences that name what it found otherwise (the system, or the Bun found), and the release of the Bun found when it printed one. */
export type BunTestReadiness = {
  ready: boolean
  missing: string[]
  version?: ResolvedBunRuntime['version']
}

/** What {@link createBunTestReadinessCheck} looks with: the program reader it asks Bun through, how it names the remembered Bun's file, how long one call waits, the clock that ages a remembered Bun, and the system it runs on. */
type BunTestReadinessInputs = {
  /** Runs a candidate Bun: {@link runBunProgram} in the editor, a scripted fake in tests. */
  runProgram: RunBunProgram
  /** Names a file so a changed or removed Bun is noticed ({@link readFileStamp} unless a test names its own); a read that throws or rejects reads as a missing file. */
  fileStampOf?: (path: string) => Promise<string | undefined>
  /** How long one call waits in all, for the remembered Bun's file read and the lookup together ({@link BUN_TEST_STATUS_WAIT_MS} unless a test shortens it). */
  waitMs?: number
  /** A monotonic clock in milliseconds, which bounds how long a usable Bun is given again ({@link BUN_TEST_READY_REUSE_MS}); `performance.now` unless a test names its own. */
  now?: () => number
  /** The system the extension host runs on, where native Windows reads not ready without a Bun probe ({@link bunTestPlatformGaps}); `process.platform` unless the caller names it (the study environment names its window's own, a test chooses one). */
  platform?: NodeJS.Platform
}

/** The last usable Bun the check found: the question (PATH and home) it was found under, its path, its release, its file's stamp then, and when the probe that found it answered. */
type RememberedBun = {
  question: string
  executable: string
  version: string
  stamp: string
  /** On the check's clock ({@link BunTestReadinessInputs.now}). */
  foundAtMs: number
}

/** The one running check of a question (PATH and home): the remembered Bun's file read and, when that does not settle it, the lookup; every call for the same question waits for it while it runs, and while it reads a Bun's file only until {@link RunningCheck.sharedUntilMs}. */
type RunningCheck = {
  question: string
  readiness: Promise<BunTestReadiness>
  /** What a call whose wait ends first answers while this check probes a remembered usable Bun again after its reuse time: that Bun, once a read of its file beside the probe finds it unchanged, and until the probe answers, since only the probe's own answer replaces it. Absent until that read answers, for a Bun whose file changed or is gone, and for a check that reads the remembered Bun's file or looks Bun up with no usable Bun remembered for its question. */
  interim?: BunTestReadiness
  /** Until when, on the check's clock, the calls of its question wait for this check while it reads a Bun's file: the end of the remembered Bun's reuse time while it reads that Bun's file, one reuse time after its probe answered while it reads the file that probe found. Absent while it probes, which ends at the probe's own deadline. */
  sharedUntilMs?: number
  /** The check a call started in this one's place once {@link RunningCheck.sharedUntilMs} passed; this check then starts no lookup and remembers nothing, so a read that answers late adds no probe beside that one and never replaces what it found. */
  replacedBy?: RunningCheck
}

/**
 * Words what the Bun lookup found as the bun-test readiness, in the words of the start it would refuse ({@link bunTestFindingWordsOf}); called by the check {@link createBunTestReadinessCheck} makes, once its lookup answered or its remembered Bun is given again.
 * @param finding - What {@link findBunRuntime} found.
 * @returns
 * - ready with its release for a usable Bun
 * - otherwise not ready, with one sentence: the start's own opening (Bun, the minimum release, where Codebook looked and what it found: no Bun, the older release, a Bun that did not answer, an unreadable release), then the learner's steps for the agent to ask for and a new status call; an older Bun also keeps its release in `version`
 * @example
 * bunTestReadinessOf({ state: 'usable', executable: '/opt/homebrew/bin/bun', version: '1.4.5' }) // => { ready: true, missing: [], version: '1.4.5' }
 * bunTestReadinessOf({ state: 'too-old', version: '1.4.3' }).missing[0] // => 'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (…) is 1.4.3. Ask the learner to update Bun to 1.4.4 or later (`bun upgrade`), then call codebook_status again.'
 */
function bunTestReadinessOf(finding: BunRuntimeFinding): BunTestReadiness {
  if (finding.state === 'usable')
    return { ready: true, missing: [], version: finding.version }
  const { opening, learnerSteps } = bunTestFindingWordsOf(finding)
  return {
    ready: false,
    missing: [
      `${opening}. Ask the learner to ${learnerSteps.join(' and to ')}, then call codebook_status again.`,
    ],
    // An older Bun keeps its release, which status names beside the sentence.
    ...(finding.state === 'too-old' ? { version: finding.version } : {}),
  }
}

/**
 * Words a remembered usable Bun as the readiness, with its release; called by the check {@link createBunTestReadinessCheck} makes, when it gives that Bun again without a probe and while it probes that Bun again after its reuse time.
 * @param known - The remembered Bun.
 * @returns Ready, with the remembered release.
 * @example rememberedReadinessOf({ question: '…', executable: '/opt/homebrew/bin/bun', version: '1.4.5', stamp: '…', foundAtMs: 1_250 }) // => { ready: true, missing: [], version: '1.4.5' }
 */
function rememberedReadinessOf(known: RememberedBun): BunTestReadiness {
  return bunTestReadinessOf({
    state: 'usable',
    executable: known.executable,
    version: known.version,
  })
}

/**
 * Words the readiness of a check still running when one call's wait ended (its read of the remembered Bun's file, or a lookup that has no remembered Bun to answer with meanwhile); called by the check {@link createBunTestReadinessCheck} makes.
 * @param waitMs - How long the call waited.
 * @returns Not ready, with the start's own opening for a Bun that did not answer in time ({@link bunTestFindingWordsOf}) and the request for another status call (the check goes on and its answer serves that call).
 * @example notAnsweredInTime(2_000).missing[0] // => 'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (…) did not answer `bun -e` within 2 seconds. …'
 */
function notAnsweredInTime(waitMs: number): BunTestReadiness {
  const { opening } = bunTestFindingWordsOf({
    state: 'not-answering',
    failure: `did not answer \`bun -e\` within ${secondsText(waitMs)}`,
  })
  return {
    ready: false,
    missing: [
      `${opening}. Call codebook_status again; if Bun still does not answer, ask the learner to check that \`bun --version\` works in a terminal.`,
    ],
  }
}

/**
 * Gives what a settled lookup leaves remembered; called by the check {@link createBunTestReadinessCheck} makes, each time a lookup settles.
 * @param question - The PATH and home the lookup answered, as one key.
 * @param finding - What the lookup found.
 * @param stampOf - Names the Bun's file (the check's shared read of {@link readFileStamp}).
 * @param foundAtMs - When the lookup's probe answered, on the check's clock.
 * @returns The usable Bun with its file's stamp and its found time; `undefined` for any other finding, and for a Bun whose file cannot be named, since its later change could not be told.
 * @example await rememberedBunOf('["/opt/homebrew/bin","/Users/learner"]', { state: 'usable', executable: '/opt/homebrew/bin/bun', version: '1.4.5' }, readFileStamp, 1_250) // => { question: '…', executable: '/opt/homebrew/bin/bun', version: '1.4.5', stamp: '41203398:1790000000123456789:61734320', foundAtMs: 1_250 }
 */
async function rememberedBunOf(
  question: string,
  finding: BunRuntimeFinding,
  stampOf: NonNullable<BunTestReadinessInputs['fileStampOf']>,
  foundAtMs: number,
): Promise<RememberedBun | undefined> {
  if (finding.state !== 'usable') return undefined
  const stamp = await stampOf(finding.executable)
  return stamp === undefined
    ? undefined
    : {
        question,
        executable: finding.executable,
        version: finding.version,
        stamp,
        foundAtMs,
      }
}

/**
 * Makes the Bun check behind `codebook_status`'s `profiles['node-test'].prerequisites.bunTest`; created once per editor window by {@link createEnvironment}, whose `bunTestReadiness` calls it for every status answer and never for a start.
 *
 * Why it exists: a run with `adapter: "bun-test"` needs the learner's own Bun ({@link findBunRuntime}), and the agent should learn before a start whether one is usable here, without status ever waiting on a hung Bun or on a file system that stopped answering (a home folder on NFS or SMB).
 * Bound: one check runs at a time for a PATH and home, reading the remembered Bun's file and, when that does not settle it, looking Bun up; a call made while one runs for the same PATH and home waits for it and starts no other read or probe, and each file has at most one stamp read pending, so polls never pile up `stat` calls or probes. A read of a Bun's file holds the calls for one reuse time at most ({@link BUN_TEST_READY_REUSE_MS}: the remembered Bun's own for its file, the one after the probe for the file that probe found): a call after it starts a new check in that check's place, whose read of the same file joins the pending one, so a file system that stops answering costs one probe per reuse time and a Bun the learner installs meanwhile into a PATH folder is found; the replaced check starts no probe and remembers nothing. A call waits at most `waitMs` in all, the file read included, and then answers that Bun did not answer in time, while the check goes on (the probe ends at its own deadline); only while a check probes a remembered usable Bun again after its reuse time, and a read of that Bun's file beside the probe found it unchanged, does such a call answer with that Bun instead.
 * Reuse: only a usable Bun is remembered, and it is given again without a probe while the same PATH and home lead to its file unchanged ({@link readFileStamp}), for at most {@link BUN_TEST_READY_REUSE_MS} after the probe that found it; any other finding is looked up again at the next call, so a Bun the learner installs or updates meanwhile is found. That reuse time, not a re-read of which `bun` the PATH leads to, keeps the remembered answer current: a version manager's shim (mise, asdf, proto) switches releases while the shim and the old release's file stay unchanged, which no check of the PATH or of a file sees, and a PATH walk would add a `stat` per PATH folder to every status call, each another call a stalled file system could hold. So status names a `bun` placed in an earlier PATH folder, or the other release a shim now runs, once the first probe after that time answers, at the cost of one probe per reuse time. Until that probe answers, a call whose wait ends answers with the remembered Bun and its release once a read of its file, made beside the probe within the same wait, finds it unchanged, so a probe slower than the wait (a shim, a cold start during a build) never reads a working Bun as not ready, and a Bun replaced at the same path (an older release that starts slowly) is never named ready meanwhile; only the probe's own answer replaces it, and once it answered the calls wait for what it found, the read of a found Bun's file included.
 * System: on native Windows ({@link bunTestPlatformGaps}) every call answers not ready at once, with the sentence a refused start gives, and no Bun is asked.
 *
 * @param inputs - The program reader, the file stamp, the wait, the clock and the system ({@link BunTestReadinessInputs}).
 * @returns A function of the PATH and the home folder the lookup uses that answers the readiness ({@link BunTestReadiness}); it never rejects.
 * @example
 * const checkBunTest = createBunTestReadinessCheck({ runProgram: runBunProgram, platform: process.platform })
 * await checkBunTest(process.env.PATH, homedir()) // => { ready: true, missing: [], version: '1.4.5' }, after one probe
 * await checkBunTest(process.env.PATH, homedir()) // => the same, after one read of the Bun file's stamp
 * // 10 seconds after the first probe: what a new probe finds, a too-old bun placed earlier on the PATH included; the remembered Bun, while its file reads unchanged, until that probe answers
 * await createBunTestReadinessCheck({ runProgram: runBunProgram, platform: 'win32' })(process.env.PATH, homedir()) // => { ready: false, missing: ['node-test\'s adapter "bun-test" needs macOS, Linux or WSL; native Windows is not supported yet.'] }
 */
export function createBunTestReadinessCheck(
  inputs: BunTestReadinessInputs,
): (searchPath: string | undefined, home: string) => Promise<BunTestReadiness> {
  const {
    runProgram,
    fileStampOf = readFileStamp,
    waitMs = BUN_TEST_STATUS_WAIT_MS,
    now = () => performance.now(),
    platform = process.platform,
  } = inputs
  const platformGaps = bunTestPlatformGaps(platform)
  // The waits are bounded by their time alone; nothing aborts them.
  const neverAborted = new AbortController().signal
  let remembered: RememberedBun | undefined
  let running: RunningCheck | undefined
  // The stamp read of each file still pending.
  const pendingStamps = new Map<string, Promise<string | undefined>>()
  /** Reads a file's stamp, or waits for its read still pending, so a file system that stopped answering holds one `stat` of that file at most; a read that throws or rejects reads as a missing file. */
  const stampOnce = (path: string): Promise<string | undefined> => {
    const pending = pendingStamps.get(path)
    if (pending) return pending
    const read = (async () => fileStampOf(path))()
      .catch(() => undefined)
      // No other read of the file starts while this one is pending, so the entry it leaves is its own.
      .finally(() => pendingStamps.delete(path))
    pendingStamps.set(path, read)
    return read
  }
  /** Gives a remembered Bun again while its file is unchanged: within its reuse time without a probe, past it as the answer meanwhile of the probe that asks it again; `undefined` when its file changed or is gone. */
  const reusedReadinessOf = async (
    known: RememberedBun,
  ): Promise<BunTestReadiness | undefined> =>
    (await stampOnce(known.executable)) === known.stamp
      ? rememberedReadinessOf(known)
      : undefined
  /** Looks Bun up for a check's question; what it finds replaces whatever was remembered before, unless a newer check took this one's place. While the probe runs, `rememberedBefore` (the Bun remembered for the question, past its reuse time) answers the calls whose wait ends first, once its file reads unchanged; once the probe answered, the check answers no call with it any more. */
  const lookedUpReadinessOf = async (
    check: RunningCheck,
    home: string,
    rememberedBefore: RememberedBun | undefined,
  ): Promise<BunTestReadiness> => {
    // While it probes, the calls wait for the check: the probe ends at its own deadline.
    check.sharedUntilMs = undefined
    let probeAnswered = false
    // The Bun remembered before answers meanwhile only once its file reads unchanged; read beside the probe, so a read that hangs holds off no probe.
    if (rememberedBefore !== undefined)
      void reusedReadinessOf(rememberedBefore).then((unchanged) => {
        if (!probeAnswered) check.interim = unchanged
      })
    const finding = await findBunRuntime(runProgram, home)
    probeAnswered = true
    // The probe answered: from now on the calls wait for what it found, the read of a found Bun's file included, for one reuse time at most.
    check.interim = undefined
    const foundAtMs = now()
    check.sharedUntilMs = foundAtMs + BUN_TEST_READY_REUSE_MS
    const found = await rememberedBunOf(
      check.question,
      finding,
      stampOnce,
      foundAtMs,
    )
    // A check whose place a newer one took remembers nothing, so its late read never replaces what that one found.
    if (check.replacedBy === undefined) remembered = found
    return bunTestReadinessOf(finding)
  }
  /** Starts the one check of a question: within the remembered Bun's reuse time its file read, then the lookup when that does not settle it; past that time the lookup at once, with the remembered Bun as the answer meanwhile once its file reads unchanged. When it settles, the next call starts a new one. */
  const startCheck = (question: string, home: string): RunningCheck => {
    const known = remembered?.question === question ? remembered : undefined
    // Only a Bun found under this question, and less than the reuse time ago, is given again without a probe, once its file reads unchanged.
    const reusable =
      known !== undefined && now() - known.foundAtMs < BUN_TEST_READY_REUSE_MS
    const reusedReadiness = reusable
      ? reusedReadinessOf(known)
      : Promise.resolve(undefined)
    const check: RunningCheck = {
      question,
      readiness: reusedReadiness
        .then(
          (reused) =>
            // A changed file is looked up, unless a newer check took this one's place meanwhile: that one answers then.
            reused ??
            check.replacedBy?.readiness ??
            lookedUpReadinessOf(check, home, reusable ? undefined : known),
        )
        .finally(() => {
          // However it settled, the check no longer runs, so the next call starts a new one.
          if (running === check) running = undefined
        }),
      // The calls wait for the read of the remembered Bun's file until that Bun's reuse time ends.
      ...(reusable
        ? { sharedUntilMs: known.foundAtMs + BUN_TEST_READY_REUSE_MS }
        : {}),
    }
    return check
  }
  /** Gives the check a call of this question waits for: the running one, or a new one that takes its place once its shared time is over (or when none runs). Called by every readiness call below. */
  const checkFor = (question: string, home: string): RunningCheck => {
    const current = running?.question === question ? running : undefined
    let check = current
    // One check at a time: a call made while one runs for the same question waits for it, its file read and its lookup included, until that check has read a Bun's file past its shared time; a new check then takes its place, so a read that never returns holds off the next probe for one reuse time at most.
    if (
      check === undefined ||
      (check.sharedUntilMs !== undefined && now() >= check.sharedUntilMs)
    ) {
      check = startCheck(question, home)
      if (current !== undefined) current.replacedBy = check
      running = check
    }
    return check
  }
  return async (searchPath, home) => {
    // A system that cannot run a Bun test is named at once, and no Bun is asked there.
    if (platformGaps.length > 0)
      return { ready: false, missing: [...platformGaps] }
    const check = checkFor(JSON.stringify([searchPath ?? '', home]), home)
    // One wait bounds the whole call, so a slow file read and a slow probe never add up.
    const readiness = await waitWithin(check.readiness, {
      timeoutMs: waitMs,
      signal: neverAborted,
      sleep: sleepUntilAborted,
    })
    // A probe of the remembered Bun after its reuse time that outlasts the wait leaves that Bun as the answer once its file read unchanged; any other check still running reads as a Bun that did not answer in time.
    return readiness ?? check.interim ?? notAnsweredInTime(waitMs)
  }
}
