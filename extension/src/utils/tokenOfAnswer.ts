import { NODE_SERVER_CARRIED_TOKEN_MIN_CHARS } from '../constants'

/** The token an answer holds, or why it holds none that can be sent, in words that never quote the answer. */
export type AnsweredToken = { token: string } | { problem: string }

/** Printable ASCII without a blank: what a header can carry as one word. */
const SENDABLE_TOKEN = /^[\x21-\x7e]+$/

/** Reads one own property of a parsed JSON value. @example ownPropertyOf({ a: 1 }, 'a') // => 1 */
function ownPropertyOf(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null
    ? Object.getOwnPropertyDescriptor(value, name)?.value
    : undefined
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
  let answer: unknown
  try {
    answer = JSON.parse(body.toString('utf8'))
  } catch {
    return { problem: 'its body is not JSON' }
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
    : { problem: `its ${field} holds characters no header can carry` }
}
