import { homedir } from 'node:os'

import { BUN_MINIMUM_VERSION } from '../constants'
import { StudyError } from '../errors'

import {
  BUN_LOOKUP_DESCRIPTION,
  findBunRuntime,
  runBunProgram,
  type BunRuntimeFinding,
  type ResolvedBunRuntime,
  type RunBunProgram,
} from './resolveBunRuntime'

/** What the lookup found when it found no Bun the bun-test adapter can use. */
type UnusableBunFinding = Exclude<BunRuntimeFinding, { state: 'usable' }>

/** What the learner does about a Bun the bun-test adapter cannot use, in order, each a clause that starts in lower case; there is always at least one. */
type LearnerSteps = [string, ...string[]]

/** What a refused `adapter: "bun-test"` start and `codebook_status` (`bunTest.missing`) both say of a Bun the adapter cannot use: one builder ({@link bunTestFindingWordsOf}) gives both their words, and each only frames them for its reader. */
type BunTestFindingWords = {
  /** The sentence's opening, up to what was found: the adapter, the minimum release, where Codebook looked and what it found. */
  opening: string
  /** What the learner does next ({@link LearnerSteps}). */
  learnerSteps: LearnerSteps
}

/** What a start does after the learner fixed Bun: a refused start records nothing, so the test is started again. */
const START_AGAIN = 'then start the test again with a new key.'

/** The last step of a Bun that exists but does not answer as Bun does. */
const REINSTALL_IF_NOT = `reinstall Bun ${BUN_MINIMUM_VERSION} or later if it does not`

/** What a refused bun-test start and `codebook_status` (`bunTest.missing`) both say in a native Windows window ({@link bunTestPlatformGaps}). */
export const BUN_TEST_NATIVE_WINDOWS_TEXT = `node-test's adapter "bun-test" needs macOS, Linux or WSL; native Windows is not supported yet.`

/**
 * Names the system as what keeps a bun-test run from this editor window, in the one sentence a refused start and `codebook_status` (`bunTest.missing`) both give.
 *
 * Why it exists: on native Windows the run's attach checks the inspector's owner with `/bin/ps` or `/usr/bin/ps` and its cleanup signals Bun's POSIX process group, so the attach cannot complete and Bun could be left running; the start is refused before anything is launched instead. A window connected to WSL runs its extension host on Linux (`linux`) and is not refused.
 * When it runs: for every bun-test start, from the study environment's start prerequisites (`nodeTestStartPrerequisites`), before Codebook looks for Bun or the run's history begins; and for every status answer, from {@link createBunTestReadinessCheck}, before any Bun is asked.
 * @param platform - The system the extension host runs on (`process.platform`).
 * @returns
 * - on native Windows: {@link BUN_TEST_NATIVE_WINDOWS_TEXT} alone
 * - on any other system: nothing
 * @example
 * bunTestPlatformGaps('win32') // => ['node-test\'s adapter "bun-test" needs macOS, Linux or WSL; native Windows is not supported yet.']
 * bunTestPlatformGaps('linux') // => []
 */
export function bunTestPlatformGaps(platform: NodeJS.Platform): string[] {
  return platform === 'win32' ? [BUN_TEST_NATIVE_WINDOWS_TEXT] : []
}

/**
 * Words what the Bun lookup found as the refusal of an `adapter: "bun-test"` start, in the words `codebook_status` names it with (`bunTest.missing`, from the same {@link bunTestFindingWordsOf}), and what the learner does next.
 * @param finding - The Bun that cannot be used, or none ({@link findBunRuntime}).
 * @returns The sentence, which names Bun, the minimum release, where Codebook looked and what it found, and the recovery: the learner's steps as one sentence, then a new start.
 * @example
 * bunTestRefusalOf({ state: 'too-old', version: '1.4.3' })
 * // => { message: 'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is 1.4.3, so nothing was launched.', recovery: 'Update Bun to 1.4.4 or later (`bun upgrade`), then start the test again with a new key.' }
 */
export function bunTestRefusalOf(finding: UnusableBunFinding): {
  message: string
  recovery: string
} {
  const { opening, learnerSteps } = bunTestFindingWordsOf(finding)
  const steps = learnerSteps.join(', ')
  return {
    message: `${opening}, so nothing was launched.`,
    recovery: `${steps.charAt(0).toUpperCase()}${steps.slice(1)}, ${START_AGAIN}`,
  }
}

/**
 * Gives what a refused bun-test start and `codebook_status` both say of a Bun the adapter cannot use, so the two cannot drift apart; called by {@link bunTestRefusalOf} and by the status check {@link createBunTestReadinessCheck}, which only frame these words for their reader.
 * @param finding - The Bun that cannot be used, or none.
 * @returns The sentence's opening, up to what was found, and the learner's steps ({@link BunTestFindingWords}).
 * @example
 * bunTestFindingWordsOf({ state: 'too-old', version: '1.4.3' })
 * // => { opening: 'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is 1.4.3', learnerSteps: ['update Bun to 1.4.4 or later (`bun upgrade`)'] }
 */
export function bunTestFindingWordsOf(
  finding: UnusableBunFinding,
): BunTestFindingWords {
  const [found, learnerSteps] = foundAndLearnerStepsOf(finding)
  return {
    opening: `node-test's adapter "bun-test" needs Bun ${BUN_MINIMUM_VERSION} or later, and ${found}`,
    learnerSteps,
  }
}

/**
 * Says what the lookup found and what the learner does about it, per finding; called by {@link bunTestFindingWordsOf}.
 * @param finding - The Bun that cannot be used, or none.
 * @returns What was found, as the clause after "and", and the learner's steps.
 * @example foundAndLearnerStepsOf({ state: 'none' })[0] // => 'no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun)'
 */
function foundAndLearnerStepsOf(
  finding: UnusableBunFinding,
): [string, LearnerSteps] {
  switch (finding.state) {
    case 'none':
      return [
        `no bun was found (${BUN_LOOKUP_DESCRIPTION})`,
        [
          `install Bun ${BUN_MINIMUM_VERSION} or later (https://bun.sh) so that \`bun\` is on the editor's PATH or in ~/.bun/bin`,
          'reload the editor window',
        ],
      ]
    case 'too-old':
      return [
        `the Bun found (${BUN_LOOKUP_DESCRIPTION}) is ${finding.version}`,
        [`update Bun to ${BUN_MINIMUM_VERSION} or later (\`bun upgrade\`)`],
      ]
    case 'not-answering':
      return [
        `the Bun found (${BUN_LOOKUP_DESCRIPTION}) ${finding.failure}`,
        ['check that `bun --version` works in a terminal', REINSTALL_IF_NOT],
      ]
    // A release that is no SemVer number is not quoted: it is whatever the program printed.
    case 'unreadable-identity':
    case 'not-a-release':
      return [
        `the release of the Bun found (${BUN_LOOKUP_DESCRIPTION}) could not be read`,
        [
          'check that `bun --version` prints a release in a terminal',
          REINSTALL_IF_NOT,
        ],
      ]
  }
}

/**
 * Finds the Bun an `adapter: "bun-test"` node-test runs on and checks its release before the run's history begins.
 *
 * Why it exists: Bun is the learner's own installation, outside the repository and the extension; a missing, unreadable or too old Bun must be named before anything is recorded or launched, as a missing prerequisite of the test.
 * When it runs: twice per `adapter: "bun-test"` start: from `planBunTestExecution`, which the study environment's check calls before the history, and again from `prepareBunTestLaunch` right before the launch, which refuses a Bun that changed in between; it looks where a `loader: "bun"` start and `codebook_status` look ({@link findBunRuntime}).
 *
 * @param runProgram - Runs a candidate Bun ({@link RunBunProgram}); tests pass a fake.
 * @param home - The learner's home folder, where `~/.bun/bin/bun` lives.
 * @returns The absolute path of the Bun that answered and its release exactly as it reported it.
 * @throws A `PREREQUISITE_MISSING` {@link StudyError} worded by {@link bunTestRefusalOf} when no usable Bun is found.
 * @example
 * await requireBunTestRuntime() // => { executable: '/Users/learner/.bun/bin/bun', version: '1.4.5' }
 */
export async function requireBunTestRuntime(
  runProgram: RunBunProgram = runBunProgram,
  home: string = homedir(),
): Promise<ResolvedBunRuntime> {
  const finding = await findBunRuntime(runProgram, home)
  if (finding.state === 'usable')
    return { executable: finding.executable, version: finding.version }
  const { message, recovery } = bunTestRefusalOf(finding)
  throw new StudyError('PREREQUISITE_MISSING', message, message, recovery)
}
