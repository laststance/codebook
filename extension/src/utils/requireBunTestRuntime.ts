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

/** What a start does after the learner fixed Bun: a refused start records nothing, so the test is started again. */
const START_AGAIN = 'then start the test again with a new key.'

/**
 * Words what the Bun lookup found as the refusal of an `adapter: "bun-test"` start, in the words `codebook_status` names it with (`bunTest.missing`), and what the learner does next.
 * @param finding - The Bun that cannot be used, or none ({@link findBunRuntime}).
 * @returns The sentence, which names Bun, the minimum release, where Codebook looked and what it found, and the recovery.
 * @example
 * bunTestRefusalOf({ state: 'too-old', version: '1.4.3' }).message
 * // => 'node-test\'s adapter "bun-test" needs Bun 1.4.4 or later, and the Bun found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun) is 1.4.3, so nothing was launched.'
 */
export function bunTestRefusalOf(finding: UnusableBunFinding): {
  message: string
  recovery: string
} {
  const [found, recovery] = foundAndRecoveryOf(finding)
  return {
    message: `node-test's adapter "bun-test" needs Bun ${BUN_MINIMUM_VERSION} or later, and ${found}, so nothing was launched.`,
    recovery,
  }
}

/**
 * Says what the lookup found and how the learner fixes it, per finding; called by {@link bunTestRefusalOf}.
 * @param finding - The Bun that cannot be used, or none.
 * @returns What was found, as the clause after "and", and the recovery sentence.
 * @example foundAndRecoveryOf({ state: 'none' })[0] // => 'no bun was found (the first bun on the editor\'s PATH, then ~/.bun/bin/bun)'
 */
function foundAndRecoveryOf(finding: UnusableBunFinding): [string, string] {
  switch (finding.state) {
    case 'none':
      return [
        `no bun was found (${BUN_LOOKUP_DESCRIPTION})`,
        `Install Bun ${BUN_MINIMUM_VERSION} or later (https://bun.sh) so that \`bun\` is on the editor's PATH or in ~/.bun/bin, reload the editor window, ${START_AGAIN}`,
      ]
    case 'too-old':
      return [
        `the Bun found (${BUN_LOOKUP_DESCRIPTION}) is ${finding.version}`,
        `Update Bun to ${BUN_MINIMUM_VERSION} or later (\`bun upgrade\`), ${START_AGAIN}`,
      ]
    case 'not-answering':
      return [
        `the Bun found (${BUN_LOOKUP_DESCRIPTION}) ${finding.failure}`,
        `Check that \`bun --version\` works in a terminal, reinstall Bun ${BUN_MINIMUM_VERSION} or later if it does not, ${START_AGAIN}`,
      ]
    // A release that is no SemVer number is not quoted: it is whatever the program printed.
    case 'unreadable-identity':
    case 'not-a-release':
      return [
        `the release of the Bun found (${BUN_LOOKUP_DESCRIPTION}) could not be read`,
        `Check that \`bun --version\` prints a release in a terminal, reinstall Bun ${BUN_MINIMUM_VERSION} or later if it does not, ${START_AGAIN}`,
      ]
  }
}

/**
 * Finds the Bun an `adapter: "bun-test"` node-test runs on and checks its release before the run's history begins.
 *
 * Why it exists: Bun is the learner's own installation, outside the repository and the extension; a missing, unreadable or too old Bun must be named before anything is recorded or launched, as a missing prerequisite of the test.
 * When it runs: once per `adapter: "bun-test"` start, from `planBunTestExecution`, which the study environment's check calls before the history; it looks where a `loader: "bun"` start and `codebook_status` look ({@link findBunRuntime}).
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
