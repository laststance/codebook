import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'

import { maskSecretQueryValues } from './maskSecretQueryValues'

/**
 * Names what the learner did not confirm, for the refusal the chat reads.
 *
 * Why it exists: the chat tells the learner what was not sent, which is one request, or the whole list of a run with several. Called by {@link StudyService} when the confirmation was cancelled or not answered.
 * @param configuration - The run's declaration.
 * @returns The words that follow `The learner did not confirm`, secret query values masked.
 * @example describeUnconfirmedRequests({ request: { method: 'POST', path: '/items' } }) // => 'the POST /items request'
 * @example describeUnconfirmedRequests({ request, additionalRequests: [second] }) // => 'the 2 requests of this run'
 */
export function describeUnconfirmedRequests(
  configuration: Pick<
    NodeServerConfiguration,
    'request' | 'additionalRequests' | 'signIn'
  >,
): string {
  const { request, additionalRequests, signIn } = configuration
  const requests = additionalRequests
    ? `the ${1 + additionalRequests.length} requests of this run`
    : `the ${request.method} ${maskSecretQueryValues(request.path)} request`
  return signIn === undefined
    ? requests
    : `the sign-in with POST ${maskSecretQueryValues(signIn.path)} and ${requests}`
}
