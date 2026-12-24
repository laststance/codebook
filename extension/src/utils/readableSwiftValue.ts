import { isLldbErrorValue } from './isLldbErrorValue'

/** LLDB's text of a Swift `Bool`: the stored number, then the word; also as the payload of an optional. */
const NUMBERED_BOOL = /^(some )?[01] (true|false)$/
/** A value whose text is a string: nothing inside its quotes is LLDB's. */
const QUOTED_VALUE = /^(?:some )?"/
/** The place of a value in memory after its type's name (`main.Price @ 0x16fdff0e8`), or an address on its own: a class instance, a pointer, or the pointer LLDB puts before an `NSNumber`'s or a closure's text. A quoted text comes first, so an address inside it is the program's. */
const TEXT_OR_ADDRESS =
  /("(?:[^"\\]|\\.)*")| @ 0x[0-9a-f]+|\b0x[0-9a-f]{6,}\b/gis
/** An address that points nowhere. */
const NULL_ADDRESS = /^0x0+$/i
/** The program's name before a symbol: ``price-tests`closure #1 …``. */
const PROGRAM_PREFIX = /(^|\s)[^\s`"]+`(?=\S)/g

/**
 * Gives LLDB's text of a Swift value as the language writes it, the same in every run: `nil`, `true` and `false` instead of `nil nil`, `1 true` and `0 false`, and no address. Where nothing else is left (a class instance, a pointer) the type stands.
 *
 * Why it exists: an address says nothing about the program and differs at every run, so two replays of one test would read differently.
 * Called by {@link InlineLldbDebugAdapter} for each value it hands to the editor in a `swift-test` session, so the Variables view, the chat's facts and the replay hold one text.
 *
 * @param value - LLDB's text.
 * @param type - The value's type, as LLDB names it.
 * @returns The text to show. A quoted string and an LLDB error stay as they are.
 * @example readableSwiftValue('nil nil', 'Price?') // => 'nil'
 * @example readableSwiftValue('0 false', 'Bool') // => 'false'
 * @example readableSwiftValue('main.Price @ 0x16fdff0e8', 'main.Price') // => 'main.Price'
 * @example readableSwiftValue('0x000000010088a5a0', 'main.Report') // => 'main.Report'
 * @example readableSwiftValue('0x8e7235bc138f38ed Int64(112)', 'NSNumber') // => 'Int64(112)'
 */
export function readableSwiftValue(
  value: string,
  type: string | undefined,
): string {
  if (value === 'nil nil') return 'nil'
  if (NULL_ADDRESS.test(value)) return 'nil'
  if (QUOTED_VALUE.test(value) || isLldbErrorValue(value)) return value
  const bool = NUMBERED_BOOL.exec(value)
  if (bool) return `${bool[1] ?? ''}${bool[2]}`
  const text = value
    .replace(TEXT_OR_ADDRESS, (_whole, quoted?: string) => quoted ?? '')
    .replace(PROGRAM_PREFIX, '$1')
    .replace(/ {2,}/g, ' ')
    .trim()
  return text || type || 'object'
}
