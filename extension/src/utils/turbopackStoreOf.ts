import { SERVER_RENDER_ROUTE_MAX_CHARS } from '../constants'

/** What Next's stores say of the code that runs. */
export type TurbopackStore = {
  /** What the running work is for: `request` for the answer to a page, `cache` and others for work of Next's own. */
  type: string
  /** `render`, `action`, or `after` for what runs once the answer is sent. */
  phase: string
  /** The route's address pattern, `/orders/[id]`. */
  route: string
}

/** The kind, the phase and the route, in the quotes that the adapter prints. */
const STORE_ANSWER = /^(['"`]?)([a-z-]+) ([a-z-]+) (\/.*)\1$/s

/**
 * Reads the answer of {@link TURBOPACK_STORE_EXPRESSION} (a DAP `evaluate` result).
 * Called at a pause in the server of a Turbopack run, before {@link executionOfTurbopackServerPause}.
 * @param answer - The result's text, which the adapter prints in quotes; `undefined` when no answer came.
 * @returns The store, or `undefined` for code that runs outside a request of Next's, and for any other answer.
 * @example
 * turbopackStoreOf("'request render /orders/[id]'")       // => { type: 'request', phase: 'render', route: '/orders/[id]' }
 * turbopackStoreOf("'undefined undefined undefined'")     // => undefined
 */
export function turbopackStoreOf(
  answer: string | undefined,
): TurbopackStore | undefined {
  const [, , type = '', phase = '', route = ''] =
    STORE_ANSWER.exec(answer?.trim() ?? '') ?? []
  return route !== '' && route.length <= SERVER_RENDER_ROUTE_MAX_CHARS
    ? { type, phase, route }
    : undefined
}
