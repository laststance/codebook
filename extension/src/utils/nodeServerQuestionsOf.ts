import { NODE_SERVER_STATE_CHANGING_METHODS } from '../constants'
import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'

/** What the editor asks the learner before one `http-request` of a node-server run. */
type NodeServerQuestions = {
  /** Whether the learner confirms what is sent. */
  confirm: boolean
  /** Whether the learner types the password of the sign-in. */
  password: boolean
}

/**
 * Says what the learner is asked before the next declared request of a run goes out.
 *
 * Why it exists: a run with one request asks for that request; a run with several asks once about the whole list, before the first of them, also when only a later one may change data, so nothing goes out on a list nobody agreed to. The password is asked for the sign-in, which goes out with the first request alone.
 * Called by {@link StudyService} before it hands a key to the run.
 * @param configuration - The run's declaration.
 * @param requestNumber - The number of the request that goes out next, from 1.
 * @param hasConfirmedList - Whether the learner confirmed the list of this run already (the first request was refused before its first byte and is sent again).
 * @returns Both answers; a run of GET requests without sign-in asks nothing.
 * @example nodeServerQuestionsOf({ request: { method: 'GET', path: '/' }, additionalRequests: [{ method: 'POST', path: '/' }] }, 1, false) // => { confirm: true, password: false }
 */
export function nodeServerQuestionsOf(
  configuration: Pick<
    NodeServerConfiguration,
    'request' | 'additionalRequests' | 'signIn'
  >,
  requestNumber: number,
  hasConfirmedList: boolean,
): NodeServerQuestions {
  const { request, additionalRequests, signIn } = configuration
  const mayChangeData = [request, ...(additionalRequests ?? [])].some(
    ({ method }) => NODE_SERVER_STATE_CHANGING_METHODS.includes(method),
  )
  return {
    // The sign-in POST creates a session, so the learner confirms it also before a GET.
    confirm: (signIn !== undefined || mayChangeData) && !hasConfirmedList,
    password: signIn !== undefined && requestNumber === 1,
  }
}
