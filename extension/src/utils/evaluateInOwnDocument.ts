import { z } from 'zod'

import { PAGE_OF_NO_SITE_PATTERN } from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'

/** The address of a document, and the origin it acts with. */
const placeSchema = z.tuple([z.string(), z.string()])

/**
 * Whether a document is the application's, or an empty page or Chrome's own page about an error that no other site opened: a page takes its origin over to an empty one.
 * Called by {@link evaluateInOwnDocument}.
 * @example isHome(['about:blank', 'https://sign-in.example.test'], isOwned) // => false
 */
function isHome(
  [address, origin]: z.infer<typeof placeSchema>,
  isOwned: (origin: string) => boolean,
): boolean {
  if (PAGE_OF_NO_SITE_PATTERN.test(address))
    return origin === 'null' || isOwned(origin)
  // The address decides, since a page can give itself another "origin".
  return isOwned(URL.parse(address)?.origin ?? '')
}

/**
 * Evaluates an expression in the page's document that stands now, once it was seen to be the application's.
 *
 * Why it exists: an expression can hold what the learner typed, and the page can leave for another site between any look at it and the evaluation. A handle of the document dies with it, so the expression then reaches no page at all.
 * Called by the {@link SecretFrameGate} of {@link ConfiguredBrowserRun} for each observer it installs.
 * @param cdp - The page's channel; asked quietly, since the journal keeps no such expression.
 * @param question - The expression, how long each answer may take, the address its script gets, and which origins are the application's.
 * @returns The expression's JSON value; `undefined` when the page shows another site.
 * @throws When the page does not answer in time or its document went meanwhile.
 * @example await evaluateInOwnDocument(cdp, { expression: '1 + 1', timeoutMs: 1_000, sourceUrl: 'codebook.js', isOwned }) // => 2
 */
export async function evaluateInOwnDocument(
  cdp: Pick<Cdp, 'requestQuietly'>,
  {
    expression,
    timeoutMs,
    sourceUrl,
    isOwned,
  }: {
    expression: string
    timeoutMs: number
    sourceUrl: string
    isOwned(origin: string): boolean
  },
): Promise<unknown> {
  const { result: document } = await cdp.requestQuietly(
    'Runtime.evaluate',
    { expression: `globalThis\n//# sourceURL=${sourceUrl}` },
    timeoutMs,
  )
  const askDocument = async (body: string): Promise<unknown> => {
    const answer = await cdp.requestQuietly(
      'Runtime.callFunctionOn',
      {
        objectId: document.objectId,
        // Chrome puts the text between parentheses: the line of the address has to end before the closing one.
        functionDeclaration: `function(){return (${body})}\n//# sourceURL=${sourceUrl}\n`,
        returnByValue: true,
      },
      timeoutMs,
    )
    if (answer.exceptionDetails)
      throw new Error('The page did not evaluate the expression')
    return answer.result.value
  }
  try {
    const place = placeSchema.parse(
      await askDocument('[location.href, self.origin]'),
    )
    if (!isHome(place, isOwned)) return undefined
    return await askDocument(expression)
  } finally {
    // The handle keeps nothing of the page alive; one that died with its document needs no release.
    if (document.objectId !== undefined)
      void cdp
        .requestQuietly('Runtime.releaseObject', {
          objectId: document.objectId,
        })
        .catch(() => undefined)
  }
}
