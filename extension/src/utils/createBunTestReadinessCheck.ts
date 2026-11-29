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

/** The one running check of a question (PATH and home): the remembered Bun's file read and, when that does not settle it, the lookup; every call for the same question waits for it while it runs. */
type RunningCheck = {
  question: string
  readiness: Promise<BunTestReadiness>
  /** What a call whose wait ends first answers while this check probes a remembered usable Bun again after its reuse time: that Bun, until the probe answers, since only the probe's own answer replaces it. Absent for a check that reads the remembered Bun's file, or that looks Bun up with no usable Bun remembered for its question. */
  interim?: BunTestReadiness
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
 * Bound: one check runs at a time for a PATH and home, reading the remembered Bun's file and, when that does not settle it, looking Bun up; a call made while one runs for the same PATH and home waits for it and starts no other read or probe, and each file has at most one stamp read pending, so polls never pile up `stat` calls or probes. A call waits at most `waitMs` in all, the file read included, and then answers that Bun did not answer in time, while the check goes on (the probe ends at its own deadline); only while a check probes a remembered usable Bun again after its reuse time does such a call answer with that Bun instead.
 * Reuse: only a usable Bun is remembered, and it is given again without a probe while the same PATH and home lead to its file unchanged ({@link readFileStamp}), for at most {@link BUN_TEST_READY_REUSE_MS} after the probe that found it; any other finding is looked up again at the next call, so a Bun the learner installs or updates meanwhile is found. That reuse time, not a re-read of which `bun` the PATH leads to, keeps the remembered answer current: a version manager's shim (mise, asdf, proto) switches releases while the shim and the old release's file stay unchanged, which no check of the PATH or of a file sees, and a PATH walk would add a `stat` per PATH folder to every status call, each another call a stalled file system could hold. So status names a `bun` placed in an earlier PATH folder, or the other release a shim now runs, once the first probe after that time answers, at the cost of one probe per reuse time. Until that probe answers, a call whose wait ends answers with the remembered Bun and its release, so a probe slower than the wait (a shim, a cold start during a build) never reads a working Bun as not ready; only the probe's own answer replaces it, and once it answered the calls wait for what it found, the read of a found Bun's file included.
 * System: on native Windows ({@link bunTestPlatformGaps}) every call answers not ready at once, with the sentence a refused start gives, and no Bun is asked.
 *
 * @param inputs - The program reader, the file stamp, the wait, the clock and the system ({@link BunTestReadinessInputs}).
 * @returns A function of the PATH and the home folder the lookup uses that answers the readiness ({@link BunTestReadiness}); it never rejects.
 * @example
 * const checkBunTest = createBunTestReadinessCheck({ runProgram: runBunProgram, platform: process.platform })
 * await checkBunTest(process.env.PATH, homedir()) // => { ready: true, missing: [], version: '1.4.5' }, after one probe
 * await checkBunTest(process.env.PATH, homedir()) // => the same, after one read of the Bun file's stamp
 * // 10 seconds after the first probe: what a new probe finds, a too-old bun placed earlier on the PATH included; the remembered Bun until that probe answers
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
  /** Gives a remembered Bun within its reuse time again, without a probe, while its file is unchanged; `undefined` when a lookup must answer instead (a file that changed or is gone). */
  const reusedReadinessOf = async (
    known: RememberedBun,
  ): Promise<BunTestReadiness | undefined> =>
    (await stampOnce(known.executable)) === known.stamp
      ? rememberedReadinessOf(known)
      : undefined
  /** Looks Bun up for a check's question; what it finds replaces whatever was remembered before. Once the probe answered, the check answers no call with the remembered Bun any more. */
  const lookedUpReadinessOf = async (
    check: RunningCheck,
    home: string,
  ): Promise<BunTestReadiness> => {
    const finding = await findBunRuntime(runProgram, home)
    // The probe answered: from now on the calls wait for what it found, the read of a found Bun's file included.
    check.interim = undefined
    remembered = await rememberedBunOf(
      check.question,
      finding,
      stampOnce,
      now(),
    )
    return bunTestReadinessOf(finding)
  }
  /** Starts the one check of a question: within the remembered Bun's reuse time its file read, then the lookup when that does not settle it; past that time the lookup at once, with the remembered Bun as the interim answer. When it settles, the next call starts a new one. */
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
        .then((reused) => reused ?? lookedUpReadinessOf(check, home))
        .finally(() => {
          // However it settled, the check no longer runs, so the next call starts a new one.
          if (running === check) running = undefined
        }),
      // A remembered Bun past its reuse time answers the calls whose wait ends before its new probe does.
      ...(known && !reusable ? { interim: rememberedReadinessOf(known) } : {}),
    }
    return check
  }
  return async (searchPath, home) => {
    // A system that cannot run a Bun test is named at once, and no Bun is asked there.
    if (platformGaps.length > 0)
      return { ready: false, missing: [...platformGaps] }
    const question = JSON.stringify([searchPath ?? '', home])
    let check = running
    // One check at a time: a call made while one runs for the same question waits for it, its file read and its lookup included.
    if (check?.question !== question) {
      check = startCheck(question, home)
      running = check
    }
    // One wait bounds the whole call, so a slow file read and a slow probe never add up.
    const readiness = await waitWithin(check.readiness, {
      timeoutMs: waitMs,
      signal: neverAborted,
      sleep: sleepUntilAborted,
    })
    // A probe of the remembered Bun after its reuse time that outlasts the wait leaves that Bun as the answer; any other check still running reads as a Bun that did not answer in time.
    return readiness ?? check.interim ?? notAnsweredInTime(waitMs)
  }
}
