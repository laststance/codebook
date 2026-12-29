import type { Protocol } from 'devtools-protocol'
import { z } from 'zod'

import {
  GUARD_FRAME_REQUEST_EXPRESSION,
  GUARD_REQUEST_FRAME_LIMIT,
  GUARD_STORE_REQUEST_EXPRESSION,
} from '../constants'
import type { CdpScriptId } from '../domainTypes'
import type { Cdp } from '../runtimeSupport/cdp'
import type { GuardedRequest } from '../utils/guardHitVerdictOf'
import { pageAddressOfData } from '../utils/pageAddressOfData'

/** Where Next keeps the code that hands a request to the project's proxy, in every version and on both of its runtimes. */
const NEXT_SCRIPT = /\/next\/dist\//

const guardedRequestSchema = z.object({
  address: z.string().optional(),
  isPrefetch: z.boolean().optional(),
  destination: z.string().optional(),
  cookies: z.string().optional(),
})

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
 * @example await readGuardedRequest(cdp, held.event, (id) => urls.get(id)) // => { address: 'http://localhost:3000/orders', isPrefetch: false, destination: 'document', cookies: 'sid=…' }
 */
export async function readGuardedRequest(
  cdp: Pick<Cdp, 'requestQuietly'>,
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
    const request = guardedRequestSchema.safeParse(answer?.result?.value).data
    return request?.address === undefined
      ? request
      : { ...request, address: pageAddressOfData(request.address) }
  }
  const callers = event.callFrames
    .slice(1, GUARD_REQUEST_FRAME_LIMIT)
    .filter(({ url, location }) =>
      NEXT_SCRIPT.test(scriptUrlOf(location.scriptId) ?? url),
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
    )) ?? {}
  )
}
