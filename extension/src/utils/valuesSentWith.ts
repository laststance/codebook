import type { Protocol } from 'devtools-protocol'

import { PHP_MASKED_COOKIE_MIN_CHARS } from '../constants'

/** The first lines of a form that is sent in parts (`multipart/form-data`); the first one stands between any two parts. */
const FORM_OF_PARTS = /^(--[^\r\n]+)\r\nContent-Disposition: form-data/i

/** Lists the values of `code=…&state=…`, decoded, and as it was sent where a long one is written otherwise: the code can read either. Called by {@link valuesSentWith} and {@link valuesOfForm}. @example valuesOfPairs('code=made%2Dup-code-0001') // => ['made-up-code-0001', 'made%2Dup-code-0001'] */
function valuesOfPairs(text: string): string[] {
  return text.split('&').flatMap((pair) => {
    const sent = pair.slice(pair.indexOf('=') + 1)
    const [value = ''] = new URLSearchParams(pair).values()
    const isWrittenOtherwise =
      value !== sent && value.length >= PHP_MASKED_COOKIE_MIN_CHARS
    return isWrittenOtherwise ? [value, sent] : [value]
  })
}

/**
 * Lists the values of a form's body, whichever way the form is sent.
 * Called by {@link valuesSentWith}, and by {@link ConfiguredBrowserRun} for a body that Chrome tells only when asked.
 * @param body - The body as text.
 * @returns The values, the empty ones left out.
 * @example valuesOfForm('code=made+up&state=') // => ['made up']
 */
export function valuesOfForm(body: string): string[] {
  const line = FORM_OF_PARTS.exec(body)?.[1]
  const values =
    line === undefined
      ? valuesOfPairs(body)
      : body.split(line).map(
          // The value stands behind the part's own headers and an empty line.
          (part) => /\r\n\r\n([^]*?)(?:\r\n)?$/.exec(part)?.[1] ?? '',
        )
  return values.filter((value) => value !== '')
}

/**
 * Lists the values that a request carries in its address and in its form: of `?code=…&state=…`, of `#access_token=…`, and of the fields a page posts.
 *
 * Why it exists: a sign-in service sends the visitor back with a code that stands for them, and the application's callback reads it under a name of its own.
 * Called by {@link AwaitedDocument} for each document request with which another site leads back.
 * @param request - The request as Chrome reports it; a long form is left out there and asked for apart.
 * @returns The values, decoded as a form's, and as sent where that differs; empty for a request that carries none.
 * @example valuesSentWith({ url: 'http://localhost:3000/callback?code=made-up-code-0001', postData: 'state=made+up' }) // => ['made-up-code-0001', 'made up']
 */
export function valuesSentWith({
  url,
  urlFragment = '',
  postData = '',
}: Pick<
  Protocol.Network.Request,
  'url' | 'urlFragment' | 'postData'
>): string[] {
  return [
    ...valuesOfForm(URL.parse(url)?.search.slice(1) ?? ''),
    // Chrome names the fragment apart from the address; some services answer with a token there.
    ...valuesOfForm(urlFragment.replace(/^#/, '')),
    ...valuesOfForm(postData),
  ]
}
