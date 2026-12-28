import type {
  RepositoryTestRunners,
  TestRunnerKind,
} from './searchRepositoryTestRunners'
import type { searchRepositoryVitest } from './searchRepositoryVitest'

/** What starts a test of each kind of runner. */
const START_WORDS: Readonly<Record<TestRunnerKind, string>> = {
  jest: 'adapter "jest"',
  mocha: 'adapter "mocha"',
  otherRunners: 'the profile node-script (see otherRunners)',
}

const RUNNER_KINDS = ['jest', 'mocha', 'otherRunners'] as const

/**
 * Says what the missing Vitest means for `codebook_status`: which runner the repository's tests need instead.
 *
 * Why it exists: a chat passes a request for Vitest on to the learner, also to one whose tests run with Jest, or with the runner that Node brings.
 * Called by the study environment for the node-test profile's `missing`.
 *
 * @param vitest - What the search for a usable Vitest found.
 * @param others - The other runners found.
 * @returns
 * - No sentence for a usable Vitest
 * - The search's own sentence for a Vitest that is there and not usable, and for a search that did not look everywhere
 * - The way to start the runner the repository has, or what that runner is missing
 * - What needs no Vitest, where no runner was found
 * @example missingVitestOf({ vitestSearch: 'none' }, { jest }) // => ['No Vitest was found, and none is needed: …']
 */
export function missingVitestOf(
  vitest: Awaited<ReturnType<typeof searchRepositoryVitest>>,
  others: RepositoryTestRunners,
): string[] {
  if ('missing' in vitest) return [vitest.missing]
  if (vitest.vitestSearch === 'usable') return []
  const ready = RUNNER_KINDS.flatMap((kind) =>
    others[kind]?.ready ? START_WORDS[kind] : [],
  )
  if (ready.length > 0)
    return [
      `No Vitest was found, and none is needed: this repository's tests run with another runner. Start them with ${ready.join(' or ')}; ready answers for Vitest alone.`,
    ]
  const missing = RUNNER_KINDS.flatMap((kind) => others[kind]?.missing ?? [])
  if (missing.length > 0) return [...new Set(missing)]
  return [
    'No Vitest was found. A test of the runner that Node brings (node:test) needs none: start it with adapter "node-native"; ready answers for Vitest alone. Where the test files import vitest, ask the learner to install the repository\'s dependencies, then call codebook_status again.',
  ]
}
