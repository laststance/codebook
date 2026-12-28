import {
  MS_PER_MINUTE,
  PROJECT_BUILD_SILENCE_TIMEOUT_MS,
  PROJECT_BUILD_TIMEOUT_MS,
} from '../constants'

/**
 * Says why Codebook ended a build of the project's own: it wrote nothing for too long, or it took too long in all.
 *
 * Called for the refusal of a library build or pack and of a browser extension's build.
 * @param ending - Which of the two limits ended it.
 * @returns A clause that follows the build's name.
 * @example overlongBuildClause('silent') // => 'wrote nothing for 5 minutes'
 */
export function overlongBuildClause(ending: 'silent' | 'timeout'): string {
  return ending === 'silent'
    ? `wrote nothing for ${PROJECT_BUILD_SILENCE_TIMEOUT_MS / MS_PER_MINUTE} minutes`
    : `reached its limit of ${PROJECT_BUILD_TIMEOUT_MS / MS_PER_MINUTE} minutes`
}
