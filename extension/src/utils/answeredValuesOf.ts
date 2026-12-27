import { isSecretHeaderName } from './secretShapes'
import { ownPropertyOf } from './tokenOfAnswer'

/** The value an answer holds at a property, as it was written there, or why it holds none that can go along, in words that never quote the answer. */
export type AnsweredValue =
  { text: string; isNumber: boolean } | { problem: string }

/** Says that a value is no plain one, for a value under a harmless name too; it follows `it carries the id of request 1's answer, and`. */
export const SECRET_VALUE_PROBLEM =
  'that value is a secret or looks like one: a token goes along with carries.token alone, which masks it'

/** Says that a value repeats a cookie. A token's way is no way for it: a cart's number is no token, and a header is not where the server looks for it. */
export const COOKIE_VALUE_PROBLEM =
  'that value is also a cookie the server set, which Codebook never shows, so it cannot stand in a path or in a body: carries.cookies sends it as the cookie it is'

/** A number of an answer with the digits it was written with: an id above 2^53 loses some as a JavaScript number. They are no property, so no declared field can name them. */
class WrittenNumber {
  readonly #digits: string

  constructor(digits: string) {
    this.#digits = digits
  }

  /** @returns The number as the answer writes it. */
  digits(): string {
    return this.#digits
  }
}

/** Keeps each number of a parsed JSON text as it was written. Passed to `JSON.parse`, which gives the source text of a scalar as its third argument. */
function keepWrittenNumber(
  _name: string,
  value: unknown,
  context?: { source?: string },
): unknown {
  return typeof value === 'number'
    ? new WrittenNumber(context?.source ?? String(value))
    : value
}

/** Says whether a record names its `value` as a secret beside it, as `{ "name": "api_token", "value": "…" }` does. @example isNamedAsSecret({ name: 'sid', value: 'x' }) // => true */
function isNamedAsSecret(record: unknown): boolean {
  return ['name', 'key'].some((label) => {
    const name = ownPropertyOf(record, label)
    return typeof name === 'string' && isSecretHeaderName(name)
  })
}

/** Reads the text at a property of a parsed answer; `undefined` for one that is neither text nor a number. */
function writtenTextOf(value: unknown): string | undefined {
  if (value instanceof WrittenNumber) return value.digits()
  return typeof value === 'string' ? value : undefined
}

/**
 * Reads one property of a parsed answer.
 * Called by {@link answeredValuesOf} for each declared field.
 * @param answer - The answer, its numbers kept as written.
 * @param field - The property, with dots for nested ones.
 * @returns The value, or why there is none.
 */
function valueAt(answer: unknown, field: string): AnsweredValue {
  const names = field.split('.')
  const last = names.pop() ?? ''
  const holder = names.reduce<unknown>(ownPropertyOf, answer)
  const value = ownPropertyOf(holder, last)
  if (value === undefined)
    return { problem: `its JSON has no property ${field}` }
  if (value === null) return { problem: `its ${field} is null` }
  const text = writtenTextOf(value)
  if (text === undefined)
    return { problem: `its ${field} is neither text nor a number` }
  if (text === '') return { problem: `its ${field} is empty` }
  if (last === 'value' && isNamedAsSecret(holder))
    return { problem: SECRET_VALUE_PROBLEM }
  return { text, isNumber: value instanceof WrittenNumber }
}

/**
 * Reads the values later requests take out of one JSON answer.
 *
 * Why it exists: the server makes the id of what a request creates, and the next request changes that very thing. The body is parsed once, whatever its size, and is not kept. One that is not valid UTF-8 gives no value: its broken characters would read as others, and the request would go to a thing the server never named. Called by {@link CarriedValues} with the whole body.
 * @param body - The body's bytes.
 * @param fields - The declared properties, with dots for nested ones (`items.0.id` for the first of a list).
 * @returns What the answer holds at each; a number with its own digits.
 * @example answeredValuesOf(Buffer.from('{"item":{"id":9007199254740993}}'), ['item.id']).get('item.id') // => { text: '9007199254740993', isNumber: true }
 */
export function answeredValuesOf(
  body: Buffer,
  fields: readonly string[],
): Map<string, AnsweredValue> {
  const nothing = (problem: string): Map<string, AnsweredValue> =>
    new Map(fields.map((field) => [field, { problem }]))
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return nothing('its body is not valid UTF-8')
  }
  let answer: unknown
  try {
    answer = JSON.parse(text, keepWrittenNumber)
  } catch {
    return nothing('its body is not JSON')
  }
  return new Map(fields.map((field) => [field, valueAt(answer, field)]))
}
