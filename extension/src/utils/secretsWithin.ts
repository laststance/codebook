import { PHP_MASKED_COOKIE_MIN_CHARS } from '../constants'

import { percentDecodedText } from './percentDecodedText'

/** What separates the parts of a cookie: `payload.signature`, `token|hash`, `s:value`, `id=value&…`. The characters of Base64 stay together, and so does what is percent-encoded. */
const PART_SEPARATORS = /[^\w+/%-]+/

/**
 * Lists what a run has to hide of the cookies, or of what a sign-in service sent back: each text as it was sent, and everything the code can take out of it, at any depth.
 *
 * Why it exists: the code that reads a session's cookie takes it apart (`const [payload, signature] = cookie.split('.')`), and a debugger shows the parts under names that say nothing. Together they are the cookie again.
 * Called by {@link SessionCookies} before a pause of the server is shown.
 * @param sent - The texts, as the request or the browser holds them.
 * @param isPageAddress - Whether a text only names a page of the application, which stays readable.
 * @returns Every such text of {@link PHP_MASKED_COOKIE_MIN_CHARS} characters or more, once; a shorter one, such as a theme, is an ordinary word.
 * @example secretsWithin(['made-up-payload-01.made-up-signature', 'dark'], () => false) // => ['made-up-payload-01.made-up-signature', 'made-up-payload-01', 'made-up-signature']
 */
export function secretsWithin(
  sent: readonly string[],
  isPageAddress: (text: string) => boolean,
): string[] {
  const found = new Set<string>()
  // Ends by itself: whatever is taken out of a text is shorter than the text. One that was looked at has nothing new: an address that holds an address gives the inner one twice.
  const lookInto = (text: string): void => {
    if (text.length < PHP_MASKED_COOKIE_MIN_CHARS || found.has(text)) return
    if (isPageAddress(text)) return
    found.add(text)
    partsOf(text).forEach(lookInto)
  }
  sent.forEach(lookInto)
  return [...found]
}

/**
 * Lists what the code may take out of a text: the text decoded, and the values of an address, of JSON, or between separators.
 * Called by {@link secretsWithin} for a cookie and for each part of it.
 * @example partsOf('made-up%2Dpayload.made-up') // => ['made-up-payload.made-up', 'made-up%2Dpayload', 'made-up']
 */
function partsOf(text: string): string[] {
  const decoded = percentDecodedText(text)
  const parts = valuesOfAddress(text) ?? textsOfJson(text)
  return [
    decoded,
    ...partsOfBase64Cookie(text),
    // Cut like a cookie, an address or JSON would give half an address.
    ...(parts ?? text.split(PART_SEPARATORS)),
  ].filter((part) => part.length < text.length)
}

/** Gives what follows the mark of a cookie that says it is Base64, as Supabase's session is written (`base64-eyJhY2Nlc3N…`), as it stands and decoded; nothing for every other text. Called by {@link partsOf}. @example partsOfBase64Cookie('base64-eyJhIjoxfQ') // => ['eyJhIjoxfQ', '{"a":1}'] */
function partsOfBase64Cookie(text: string): string[] {
  const [, encoded] = /^base64-([\w+/-]+=*)$/.exec(text) ?? []
  if (encoded === undefined) return []
  try {
    const bytes = Buffer.from(encoded, 'base64')
    return [encoded, new TextDecoder('utf-8', { fatal: true }).decode(bytes)]
  } catch {
    // Bytes that are no text.
    return [encoded]
  }
}

/** Lists what an address holds beside its place, as it is written and decoded: a name, a password, the values of its query and its fragment; its path is no secret. `undefined` for every other text. Called by {@link partsOf}. @example valuesOfAddress('http://localhost:3000/in?code=made%26up') // => ['', '', '', 'made%26up', 'made&up'] */
function valuesOfAddress(text: string): string[] | undefined {
  const address = /^https?:/i.test(text) ? URL.parse(text) : null
  if (!address) return undefined
  const written = address.search
    .slice(1)
    .split('&')
    .map((pair) => pair.slice(pair.indexOf('=') + 1))
  return [
    address.username,
    address.password,
    address.hash.slice(1),
    ...written,
    ...address.searchParams.values(),
  ]
}

/** Lists the texts that an object or a list written as JSON holds, at any depth; `undefined` for every other text. Called by {@link partsOf}. @example textsOfJson('{"id":"made-up","n":[1,"two"]}') // => ['made-up', 'two'] */
function textsOfJson(text: string): string[] | undefined {
  if (!/^[[{]/.test(text)) return undefined
  const texts: string[] = []
  try {
    JSON.parse(text, (_key, value: unknown) => {
      if (typeof value === 'string') texts.push(value)
      return value
    })
  } catch {
    // No JSON after all.
    return undefined
  }
  return texts
}
