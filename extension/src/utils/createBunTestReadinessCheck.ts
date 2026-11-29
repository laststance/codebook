import { BUN_TEST_STATUS_WAIT_MS } from '../constants'

import { readFileStamp } from './readFileStamp'
import { bunTestFindingWordsOf } from './requireBunTestRuntime'
import {
  findBunRuntime,
  type BunRuntimeFinding,
  type ResolvedBunRuntime,
  type RunBunProgram,
} from './resolveBunRuntime'
import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin } from './waitWithin'

/** What `codebook_status` reports as `profiles['node-test'].prerequisites.bunTest`: whether a run with `adapter: "bun-test"` finds a usable Bun here, the sentences that name what it found otherwise, and the release of the Bun found when it printed one. */
export type BunTestReadiness = {
  ready: boolean
  missing: string[]
  version?: ResolvedBunRuntime['version']
}

/** What {@link createBunTestReadinessCheck} looks with: the program reader it asks Bun through, how it names the remembered Bun's file, and how long one call waits. */
type BunTestReadinessInputs = {
  /** Runs a candidate Bun: {@link runBunProgram} in the editor, a scripted fake in tests. */
  runProgram: RunBunProgram
  /** Names a file so a changed or removed Bun is noticed ({@link readFileStamp} unless a test names its own); a read that throws or rejects reads as a missing file. */
  fileStampOf?: (path: string) => Promise<string | undefined>
  /** How long one call waits in all, for the remembered Bun's file read and the lookup together ({@link BUN_TEST_STATUS_WAIT_MS} unless a test shortens it). */
  waitMs?: number
}

/** The last usable Bun the check found: the question (PATH and home) it was found under, its path, its release, and its file's stamp then. */
type RememberedBun = {
  question: string
  executable: string
  version: string
  stamp: string
}

/** The one running check of a question (PATH and home): the remembered Bun's file read and, when that does not settle it, the lookup; every call for the same question waits for it while it runs. */
type RunningCheck = { question: string; readiness: Promise<BunTestReadiness> }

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
 * Words the readiness of a check still running when one call's wait ended (its read of the remembered Bun's file, or its lookup); called by the check {@link createBunTestReadinessCheck} makes.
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
 * @returns The usable Bun with its file's stamp; `undefined` for any other finding, and for a Bun whose file cannot be named, since its later change could not be told.
 * @example await rememberedBunOf('["/opt/homebrew/bin","/Users/learner"]', { state: 'usable', executable: '/opt/homebrew/bin/bun', version: '1.4.5' }, readFileStamp) // => { question: '…', executable: '/opt/homebrew/bin/bun', version: '1.4.5', stamp: '41203398:1790000000123456789:61734320' }
 */
async function rememberedBunOf(
  question: string,
  finding: BunRuntimeFinding,
  stampOf: NonNullable<BunTestReadinessInputs['fileStampOf']>,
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
      }
}

/**
 * Makes the Bun check behind `codebook_status`'s `profiles['node-test'].prerequisites.bunTest`; created once per editor window by {@link createEnvironment}, whose `bunTestReadiness` calls it for every status answer and never for a start.
 *
 * Why it exists: a run with `adapter: "bun-test"` needs the learner's own Bun ({@link findBunRuntime}), and the agent should learn before a start whether one is usable here, without status ever waiting on a hung Bun or on a file system that stopped answering (a home folder on NFS or SMB).
 * Bound: one check runs at a time for a PATH and home, reading the remembered Bun's file and, when that does not settle it, looking Bun up; a call made while one runs for the same PATH and home waits for it and starts no other read or probe, and each file has at most one stamp read pending, so polls never pile up `stat` calls or probes. A call waits at most `waitMs` in all, the file read included, and then answers that Bun did not answer in time, while the check goes on (the probe ends at its own deadline). Only a usable Bun is remembered: it is given again without a probe while the same PATH and home lead to its file unchanged ({@link readFileStamp}); any other finding is looked up again at the next call, so a Bun the learner installs or updates meanwhile is found.
 *
 * @param inputs - The program reader, the file stamp and the wait ({@link BunTestReadinessInputs}).
 * @returns A function of the PATH and the home folder the lookup uses that answers the readiness ({@link BunTestReadiness}); it never rejects.
 * @example
 * const checkBunTest = createBunTestReadinessCheck({ runProgram: runBunProgram })
 * await checkBunTest(process.env.PATH, homedir()) // => { ready: true, missing: [], version: '1.4.5' }, after one probe
 * await checkBunTest(process.env.PATH, homedir()) // => the same, after one read of the Bun file's stamp
 */
export function createBunTestReadinessCheck(
  inputs: BunTestReadinessInputs,
): (searchPath: string | undefined, home: string) => Promise<BunTestReadiness> {
  const {
    runProgram,
    fileStampOf = readFileStamp,
    waitMs = BUN_TEST_STATUS_WAIT_MS,
  } = inputs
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
  /** Gives the remembered Bun again, without a probe, while the same PATH and home lead to its unchanged file; `undefined` when a lookup must answer instead (another question, a changed or missing file). */
  const reusedReadinessOf = async (
    question: string,
  ): Promise<BunTestReadiness | undefined> => {
    const known = remembered
    // Another question, or a file that changed or is gone, needs a lookup.
    if (
      known?.question !== question ||
      (await stampOnce(known.executable)) !== known.stamp
    )
      return undefined
    return bunTestReadinessOf({
      state: 'usable',
      executable: known.executable,
      version: known.version,
    })
  }
  /** Looks Bun up for a question; what it finds replaces whatever was remembered before. */
  const lookedUpReadinessOf = async (
    question: string,
    home: string,
  ): Promise<BunTestReadiness> => {
    const finding = await findBunRuntime(runProgram, home)
    remembered = await rememberedBunOf(question, finding, stampOnce)
    return bunTestReadinessOf(finding)
  }
  /** Starts the one check of a question: the remembered Bun's file read, then the lookup when that does not settle it; when it settles, the next call starts a new one. */
  const startCheck = (question: string, home: string): RunningCheck => {
    const check: RunningCheck = {
      question,
      readiness: reusedReadinessOf(question)
        .then((reused) => reused ?? lookedUpReadinessOf(question, home))
        .finally(() => {
          // However it settled, the check no longer runs, so the next call starts a new one.
          if (running === check) running = undefined
        }),
    }
    return check
  }
  return async (searchPath, home) => {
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
    return readiness ?? notAnsweredInTime(waitMs)
  }
}
