import {
  NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
  NODE_SERVER_MODAL_RUN_ID_CHARS,
} from '../constants'
import type { RunId } from '../domainTypes'
import type { NodeServerRequestDeclaration } from '../nodeServerRequestSchemas'

import { describeHeaders } from './describeDeclaredRequest'
import { describeRequestList } from './describeRequestList'
import { maskSecretQueryValues } from './maskSecretQueryValues'

/** The label of the modal's one button; the editor adds Cancel itself. */
const SEND_LABEL = 'Send'

/** The editor's modal question: the caller shows `message` with `detail` as a modal (`{ modal: true }`) offering `items`, and resolves with the chosen item, or `undefined` for Cancel or a dismissal. */
export type ShowModalQuestion = (
  message: string,
  detail: string,
  ...items: string[]
) => PromiseLike<string | undefined>

/** The request a modal asks about: the run that declared it and its whole declaration, so a shared modal answers exactly this request of this run. */
export type StateChangingRequestQuestion = {
  runId: RunId
  method: string
  path: string
  contentType?: string
  body?: string
  /** The declared plain headers, which the modal names in full: they never hold a credential. */
  headers?: Record<string, string>
  /** The declared environment variables the server was started with, which hold no secret. */
  env?: Record<string, string>
  /** Every request of a run that declares several, in the order they are sent: the modal then asks once about the whole list, before the first of them goes out. */
  requests?: readonly NodeServerRequestDeclaration[]
  /** The run's sign-in route, when it declares `signIn`: the modal then names the sign-in `POST <path>` first (never its body or size: the size would tell the password's length), and the path is part of the question's identity. */
  signInPath?: string
}

/**
 * Describes the body a confirmation asks about by its size and content type, never its content (it may hold secrets).
 * Called by the asker when it words the modal's detail.
 * @param request - The request the modal asks about.
 * @returns
 * - `The request has no body.` when it declares none
 * - `The request body is <n> bytes of <content type>.` otherwise (`unspecified content type` when none is declared)
 * @example describeRequestBody({ runId: 'r', method: 'POST', path: '/x', contentType: 'application/json', body: '{}' }) // => 'The request body is 2 bytes of application/json.'
 */
function describeRequestBody(request: StateChangingRequestQuestion): string {
  if (request.body === undefined) return 'The request has no body.'
  const type = request.contentType?.slice(
    0,
    NODE_SERVER_EVENT_SHORT_TEXT_LIMIT_CHARS,
  )
  return `The request body is ${Buffer.byteLength(request.body)} bytes of ${type || 'unspecified content type'}.`
}

/**
 * Words what a request carries beside its method and path: its declared headers and its body's size.
 * Called by {@link describeQuestion} for a run with one request.
 * @param request - The request the modal asks about.
 * @returns The sentences; for a request without headers the body's alone, as in every version before.
 * @example describeWhatGoesOut({ runId: 'r', method: 'POST', path: '/x', headers: { origin: 'https://a.example' } }) // => 'It carries these headers: origin: https://a.example. The request has no body.'
 */
function describeWhatGoesOut(request: StateChangingRequestQuestion): string {
  const { headers } = request
  return [
    ...(headers
      ? [`It carries these headers: ${describeHeaders(headers)}.`]
      : []),
    describeRequestBody(request),
  ].join(' ')
}

/** Words the variables the server was started with. @example describeEnvironment({ LIMIT: '1' }) // => ' The server was started with LIMIT=1.' */
function describeEnvironment(env: StateChangingRequestQuestion['env']): string {
  if (!env) return ''
  const variables = Object.entries(env).map(
    ([name, value]) => `${name}=${value}`,
  )
  return ` The server was started with ${variables.join(' ')}.`
}

/** What every question ends with: which data may change, and what to do with a modal nobody waits for any more. */
function describeConsequence(changing: string): string {
  return `The server uses the repository's own configured database, so ${changing} may change its data. Use a local or test database. If this question stays after Codebook gave up waiting, Cancel it: a new request asks again.`
}

/**
 * Words the modal: its question and its detail, for one request or for the whole list of a run that declares several.
 * Called by the asker.
 * @param request - What the modal asks about.
 * @returns The two texts; no body, no password and no secret query value stands in them.
 * @example describeQuestion({ runId: 'r', method: 'POST', path: '/items' }).message // => "Send POST /items to the repository's server?"
 */
function describeQuestion(request: StateChangingRequestQuestion): {
  message: string
  detail: string
} {
  const { method, requests } = request
  const path = maskSecretQueryValues(request.path)
  const signInPath =
    request.signInPath === undefined
      ? undefined
      : maskSecretQueryValues(request.signInPath)
  const run = `the server it started for run ${request.runId.slice(0, NODE_SERVER_MODAL_RUN_ID_CHARS)}`
  const environment = describeEnvironment(request.env)
  if (requests)
    return describeListQuestion(requests, signInPath, run, environment)
  const whatGoesOut = `${describeWhatGoesOut(request)}${environment}`
  return signInPath === undefined
    ? {
        message: `Send ${method} ${path} to the repository's server?`,
        detail: `Codebook will send this ${method} request once, to ${run}, and nothing else. ${whatGoesOut} ${describeConsequence('the request')}`,
      }
    : {
        message: `Sign in with POST ${signInPath}, then send ${method} ${path} to the repository's server?`,
        detail: `Codebook will send POST ${signInPath} once to sign in, with the password you type next, then this ${method} request once with the session it gets, to ${run}, and nothing else. ${whatGoesOut} ${describeConsequence('signing in and the request')}`,
      }
}

/**
 * Words the modal of a run with several requests: every one of them stands in it, because the learner agrees once.
 * Called by {@link describeQuestion}.
 * @param requests - The declared requests in the order they are sent.
 * @param signInPath - The route of the sign-in that goes before them, when the run has one.
 * @param run - The words that name the server.
 * @param environment - The words that name its variables; empty without any.
 * @returns The two texts.
 * @example describeListQuestion([create, list], undefined, 'the server', '').message // => "Send 2 requests to the repository's server?"
 */
function describeListQuestion(
  requests: readonly NodeServerRequestDeclaration[],
  signInPath: string | undefined,
  run: string,
  environment: string,
): { message: string; detail: string } {
  const words =
    signInPath === undefined
      ? { ask: 'Send', before: '', session: '', changing: 'these requests' }
      : {
          ask: `Sign in with POST ${signInPath}, then send`,
          before: `POST ${signInPath} once to sign in, with the password you type next, then `,
          session: ' with the session it gets',
          changing: 'signing in and these requests',
        }
  const closing = `${environment} ${describeConsequence(words.changing)}`.trim()
  return {
    message: `${words.ask} ${requests.length} requests to the repository's server?`,
    detail: `Codebook will send ${words.before}each of these requests once${words.session}, in this order, to ${run}, and nothing else. The chat starts each one, and the server's output terminal names it before it goes out.

${describeRequestList(requests)}

${closing}`,
  }
}

/**
 * Names a question by everything its answer stands for, so a retry of the same request joins the modal still on screen and any other request asks in its own.
 * Called by the asker.
 * @param request - The request the modal asks about.
 * @returns The key.
 * @example questionKeyOf(first) === questionKeyOf({ ...first, headers: { origin: 'https://a.example' } }) // => false
 */
function questionKeyOf(request: StateChangingRequestQuestion): string {
  const { runId, method, path, contentType, body, signInPath, headers } =
    request
  // An absent field and a null one name the same question.
  return JSON.stringify(
    [
      runId,
      method,
      path,
      contentType,
      body,
      signInPath,
      headers,
      request.requests,
    ].map((part) => part ?? null),
  )
}

/**
 * Makes the question the environment asks before a state-changing request of a node-server run is sent: a native modal that names the method, path, declared headers, content type and body size (never the body), for a run with several requests every one of them, and says the server uses the repository's own configured database. The chat AI cannot answer it (TD-6).
 * The editor offers no way to close a modal, so one whose caller gave up (no answer within the bound, a cancelled run) stays on screen. A retry of the same run's same declared request therefore joins that modal instead of opening a second one, also after another run asked, and the learner's single answer belongs to the retry; another run, or another method, path, content type or body, asks in its own modal, which names its run; a click on Send with no retry waiting changes nothing.
 * Called once by the environment; the service awaits the result before it sends the request (D6).
 * @param show - The editor's modal question ({@link ShowModalQuestion}).
 * @returns The asker: `(request, signal)` resolves `true` only when the learner chose Send; `false` for Cancel, a dismissal, an abort (also one that came first, which shows no modal). Its abort listener is removed once it settles.
 * @example
 * const ask = createStateChangingRequestAsker(show)
 * await ask({ runId: 'r1', method: 'POST', path: '/api/items' }, signal) // => true after Send
 */
export function createStateChangingRequestAsker(show: ShowModalQuestion) {
  // The modals still showing, by the run and request each asks about.
  const open = new Map<string, Promise<string | undefined>>()
  return async (
    request: StateChangingRequestQuestion,
    signal: AbortSignal,
  ): Promise<boolean> => {
    if (signal.aborted) return false
    const key = questionKeyOf(request)
    let choice = open.get(key)
    if (!choice) {
      const { message, detail } = describeQuestion(request)
      const shown = Promise.resolve(show(message, detail, SEND_LABEL))
      choice = shown
      open.set(key, shown)
      void shown.finally(() => {
        if (open.get(key) === shown) open.delete(key)
      })
    }
    let onAbort = (): void => {}
    const aborted = new Promise<undefined>((resolve) => {
      onAbort = (): void => resolve(undefined)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      return (await Promise.race([choice, aborted])) === SEND_LABEL
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
}
