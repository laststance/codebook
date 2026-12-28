import type { RepositoryTestRunners } from './searchRepositoryTestRunners'
import type { NodeTestVitestSearch } from './searchRepositoryVitest'

/**
 * Carries what the readiness searches for test runners found into `codebook_status`'s node-test prerequisites, only when the environment searched.
 * Called by {@link StudyService.status} beside the node-test profile's `ready` and `missing`.
 * @param prerequisites - The node-test profile's prerequisites as the environment reported them.
 * @returns The state of the search for Vitest and the other runners found, each only when the environment named it.
 * @example
 * testRunnerFields({ ready: false, missing: ['…'], vitestSearch: 'none', testRunners: { jest } }) // => { vitestSearch: 'none', jest }
 * testRunnerFields({ ready: true, missing: [] })                                                  // => {}
 */
export function testRunnerFields(prerequisites: {
  ready: boolean
  missing: string[]
  vitestSearch?: NodeTestVitestSearch
  testRunners?: RepositoryTestRunners
}): { vitestSearch?: NodeTestVitestSearch } & RepositoryTestRunners {
  const { vitestSearch, testRunners } = prerequisites
  return { ...(vitestSearch ? { vitestSearch } : {}), ...testRunners }
}
