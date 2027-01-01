import type { Protocol } from 'devtools-protocol'
import { z } from 'zod'

import {
  EDGE_LOADER_EXPRESSION,
  EDGE_MODULE_LISTS,
  EDGE_STORE_REQUEST_FUNCTION,
  GUARD_FRAME_REQUEST_EXPRESSION,
  GUARD_REQUEST_FRAME_LIMIT,
  GUARD_STORE_REQUEST_EXPRESSION,
} from '../constants'
import type { CdpScriptId } from '../domainTypes'
import type { Cdp } from '../runtimeSupport/cdp'
import type { GuardedRequest } from '../utils/guardHitVerdictOf'
import { pageAddressOfData } from '../utils/pageAddressOfData'

/** Where the code of Next lies that hands a request to the project's proxy: its own files, in every version and on both of its runtimes, or with Turbopack a script of the build that it shares with the project. */
const CALLER_SCRIPT = /\/next\/dist\/|\/server\/(?:edge\/)?chunks\//

/** The server's channel, which this part only asks. */
type AskedCdp = Pick<Cdp, 'requestQuietly'>

const guardedRequestSchema = z.object({
  address: z.string().optional(),
  isPrefetch: z.boolean().optional(),
  isOwnRequest: z.boolean().optional(),
  destination: z.string().optional(),
  cookies: z.string().optional(),
})

/** Reads one answer of the paused server as a request, its address as the page's own. Called by {@link readGuardedRequest} for each place it asks. @example requestOf({ address: '/orders' }) // => { address: '/orders' } */
function requestOf(value: unknown): GuardedRequest | undefined {
  const request = guardedRequestSchema.safeParse(value).data
  return request?.address === undefined
    ? request
    : { ...request, address: pageAddressOfData(request.address) }
}

/**
 * Asks Next's store in Turbopack's Edge runtime, which has no `require` that leads to it: the store stands among the modules that the runtime has loaded, and their list in the scope of the function that takes new ones.
 * Called by {@link readGuardedRequest} where nothing else answered.
 * @param cdp - The server's channel.
 * @param callFrameId - The paused frame, whose globals are the runtime's own.
 * @returns What the store tells, unread; `undefined` outside this runtime.
 * @example await valueOfEdgeStore(cdp, '{"ordinal":0}') // => { address: 'http://localhost/orders', cookies: 'sid=…', … }
 */
async function valueOfEdgeStore(
  cdp: AskedCdp,
  callFrameId: string,
): Promise<unknown> {
  const partsOf = async (objectId: string | undefined) =>
    objectId === undefined
      ? { result: [], internalProperties: [] }
      : await cdp.requestQuietly('Runtime.getProperties', {
          objectId,
          ownProperties: true,
        })
  const loader = await cdp.requestQuietly('Debugger.evaluateOnCallFrame', {
    callFrameId,
    expression: EDGE_LOADER_EXPRESSION,
    silent: true,
  })
  const { internalProperties = [] } = await partsOf(loader.result.objectId)
  const scopes = internalProperties.find(({ name }) => name === '[[Scopes]]')
  for (const scope of (await partsOf(scopes?.value?.objectId)).result) {
    // The globals of the runtime are a scope too, with hundreds of names that are not asked for.
    if (scope.value?.description?.startsWith('Closure') !== true) continue
    const known = await partsOf(scope.value.objectId)
    const modules = known.result.find(({ name }) => EDGE_MODULE_LISTS.has(name))
    if (modules?.value?.objectId === undefined) continue
    const answer = await cdp.requestQuietly('Runtime.callFunctionOn', {
      objectId: modules.value.objectId,
      functionDeclaration: EDGE_STORE_REQUEST_FUNCTION,
      returnByValue: true,
      silent: true,
    })
    return answer.result.value
  }
  return undefined
}

/**
 * Asks a paused proxy or middleware which request it serves.
 *
 * Why it exists: the code runs for many requests, and only the server knows which one a pause belongs to. Until the first `await` the function of Next that called it stands above it and holds the request; it is read without running any code of the project. Afterwards Next's own store of the request is asked, which keeps less: no kind of a request, and in Next 14 no address.
 * The cookies come with it, because the paused code reads them and hands them on under any name. After an action that signs in, Next's server asks for the next page itself, and the browser does not hold the new session's cookie yet. They stay in memory and are never journaled.
 * Called by {@link PageStops} for a pause in the layer of the proxy.
 * @param cdp - The server's channel.
 * @param event - The pause as the runtime reported it.
 * @param scriptUrlOf - Names the address of a script.
 * @returns What Next tells of the request; an empty object, without `cookies`, when nothing could be read.
 * @example await readGuardedRequest(cdp, held.event, (id) => urls.get(id)) // => { address: 'http://localhost:3000/orders', isPrefetch: false, isOwnRequest: false, destination: 'document', cookies: 'sid=…' }
 */
export async function readGuardedRequest(
  cdp: AskedCdp,
  event: Protocol.Debugger.PausedEvent,
  scriptUrlOf: (scriptId: CdpScriptId) => string | undefined,
): Promise<GuardedRequest> {
  const evaluated = async (
    callFrameId: string,
    expression: string,
    throwOnSideEffect: boolean,
  ): Promise<GuardedRequest | undefined> => {
    const answer = await cdp
      .requestQuietly('Debugger.evaluateOnCallFrame', {
        callFrameId,
        expression,
        throwOnSideEffect,
        returnByValue: true,
        silent: true,
      })
      // An answer that does not come leaves the request unknown; the pause is then judged by what the browser reports.
      .catch(() => undefined)
    return requestOf(answer?.result?.value)
  }
  const callers = event.callFrames
    .slice(1, GUARD_REQUEST_FRAME_LIMIT)
    .filter(({ url, location }) =>
      CALLER_SCRIPT.test(scriptUrlOf(location.scriptId) ?? url),
    )
  for (const { callFrameId } of callers) {
    const request = await evaluated(
      callFrameId,
      GUARD_FRAME_REQUEST_EXPRESSION,
      true,
    )
    if (request?.address !== undefined) return request
  }
  const paused = event.callFrames[0]
  if (!paused) return {}
  return (
    (await evaluated(
      paused.callFrameId,
      GUARD_STORE_REQUEST_EXPRESSION,
      false,
    )) ??
    requestOf(
      await valueOfEdgeStore(cdp, paused.callFrameId).catch(() => undefined),
    ) ??
    {}
  )
}
