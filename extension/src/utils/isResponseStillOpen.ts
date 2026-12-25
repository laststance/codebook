import { NODE_SERVER_RESPONSE_READ_LIMIT_BYTES } from '../constants'

import { OPEN_BODY_END } from './shapeOpenBody'

/**
 * Says whether a recorded response had not ended when Codebook recorded it: a stream, or a run stopped in the middle of the body.
 *
 * Why it exists: a journal that names requests says so itself (`stillOpen`). The older formats have no such field, and a plain request keeps them: there a cut read with fewer bytes than {@link NODE_SERVER_RESPONSE_READ_LIMIT_BYTES} is one the server had not finished, and at exactly the limit the words Codebook ends the shown body with tell the two apart. So a Codebook that does not know streams still opens the replay. Called by the replay, the summary and the resources of a server history.
 * @param response - The recorded response.
 * @returns `true` for a response that was still open.
 * @example isResponseStillOpen({ readCut: true, bodyBytes: 120, body: 'data: 1 (still open)' }) // => true
 * @example isResponseStillOpen({ readCut: true, bodyBytes: 1_048_576, body: 'aaa … at least 1040384 more bytes (cut at 1 MiB)' }) // => false
 */
export function isResponseStillOpen(response: {
  readCut: boolean
  bodyBytes: number
  body: string
  stillOpen?: boolean | undefined
}): boolean {
  return (
    response.stillOpen === true ||
    (response.readCut &&
      (response.bodyBytes < NODE_SERVER_RESPONSE_READ_LIMIT_BYTES ||
        response.body.endsWith(OPEN_BODY_END)))
  )
}
