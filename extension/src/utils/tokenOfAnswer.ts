import { NODE_SERVER_CARRIED_TOKEN_MIN_CHARS } from '../constants'

/** The token an answer holds, or why it holds none that can be sent, in words that never quote the answer. `unsendable` holds, for the mask alone, the texts at the named property that no request can carry. */
export type AnsweredToken =
  { token: string } | { problem: string; unsendable?: string[] }

/** Printable ASCII without a blank: what a header can carry as one word. */
const SENDABLE_TOKEN = /^[\x21-\x7e]+$/

/** One text property of JSON as it is written, also in a body that ends in the middle: its name and its value, both with their escapes. */
const WRITTEN_TEXT_PROPERTY =
  /"((?:[^"\\]|\\.){1,128})"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)/g

/** Reads one own property of a parsed JSON value; shared with {@link answeredValuesOf}. @example ownPropertyOf({ a: 1 }, 'a') // => 1 */
export function ownPropertyOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? Object.getOwnPropertyDescriptor(value, name)?.value
    : undefined
}

/**
 * Finds the texts a body that is no whole JSON writes under the last name of a property.
 *
 * Why it exists: an answer longer than Codebook reads, or one of several JSON lines, still begins with the token the chat named, and its beginning is shown. Called by {@link tokenOfAnswer}.
 * @param body - The body's text.
 * @param field - The declared property.
 * @returns The texts long enough to be masked, as they are written.
 * @example writtenTextsOf('{"token":"abcdefgh12","items":[', 'data.token') // => ['abcdefgh12']
 */
function writtenTextsOf(body: string, field: string): string[] {
  const name = field.split('.').at(-1)
  return [...body.matchAll(WRITTEN_TEXT_PROPERTY)].flatMap(
    ([, written, text = '']) =>
      written === name && text.length >= NODE_SERVER_CARRIED_TOKEN_MIN_CHARS
        ? [text]
        : [],
  )
}

/**
 * Reads the token a later request carries out of a JSON answer.
 *
 * Why it exists: an API that signs a client in with a token answers it in its body, and the next request needs it; Codebook reads it here, keeps it in memory and masks it before anything of the answer is shown. Called by {@link CarriedValues} with the whole body, before it is shaped for display.
 * @param body - The body's bytes.
 * @param field - The declared property, with dots for nested ones.
 * @returns The token, or the reason there is none. A token shorter than {@link NODE_SERVER_CARRIED_TOKEN_MIN_CHARS} characters is refused, because masking it would hide ordinary words.
 * @example tokenOfAnswer(Buffer.from('{"data":{"token":"abcdefgh12"}}'), 'data.token') // => { token: 'abcdefgh12' }
 * @example tokenOfAnswer(Buffer.from('{"error":"no"}'), 'token') // => { problem: 'its JSON has no property token' }
 */
export function tokenOfAnswer(body: Buffer, field: string): AnsweredToken {
  const text = body.toString('utf8')
  let answer: unknown
  try {
    answer = JSON.parse(text)
  } catch {
    return {
      problem: 'its body is not JSON',
      unsendable: writtenTextsOf(text, field),
    }
  }
  const value = field.split('.').reduce(ownPropertyOf, answer)
  if (value === undefined || value === null)
    return { problem: `its JSON has no property ${field}` }
  if (typeof value !== 'string') return { problem: `its ${field} is no text` }
  if (value.length < NODE_SERVER_CARRIED_TOKEN_MIN_CHARS)
    return {
      problem: `its ${field} is shorter than ${NODE_SERVER_CARRIED_TOKEN_MIN_CHARS} characters, too short to be masked`,
    }
  return SENDABLE_TOKEN.test(value)
    ? { token: value }
    : {
        problem: `its ${field} holds characters no header can carry`,
        unsendable: [value],
      }
}
