import type { Protocol } from 'devtools-protocol'

import { percentDecodedText } from './percentDecodedText'
import { secretsOfPhpRequest } from './secretsOfPhpRequest'

/**
 * Lists the texts of a request, as the run's own browser sent it, that the run has to hide wherever they turn up: the cookies that went with it and the credentials of its headers.
 *
 * Why it exists: without a stop in PHP no debugger reads a request, and an error page of the application can quote the cookie of the learner's session. The browser tells each cookie it sends, `HttpOnly` ones too. They are judged by the rule for a request that PHP's debugger reads ({@link secretsOfPhpRequest}).
 * Called by {@link LaravelRun} for every request of the page.
 *
 * @param sent - What the browser reports beside the request.
 * @returns The texts, a cookie also as PHP decodes it; a cookie that the browser kept back is not among them.
 * @example secretsOfSentRequest({ associatedCookies: [{ blockedReasons: [], cookie: { value: 'made-up-session%3D' } }], headers: {} }) // => ['made-up-session%3D', 'made-up-session=']
 */
export function secretsOfSentRequest({
  associatedCookies,
  headers,
}: Pick<
  Protocol.Network.RequestWillBeSentExtraInfoEvent,
  'associatedCookies' | 'headers'
>): string[] {
  const cookies = associatedCookies
    .filter(({ blockedReasons }) => blockedReasons.length === 0)
    .flatMap(({ cookie: { value } }) => [value, percentDecodedText(value)])
  return secretsOfPhpRequest({
    sapi: 'cli-server',
    brought: {
      cookies: [...new Set(cookies)].map((text) => ({ names: [], text })),
      // Named as PHP names them, so one list of names judges both.
      headers: Object.entries(headers).map(([name, text]) => ({
        names: [`HTTP_${name.toUpperCase().replaceAll('-', '_')}`],
        text,
      })),
      members: [],
    },
  })
}
