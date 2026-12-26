import { REPLAY_DEBUG_TRUNCATION_MARKER } from '../constants'

/** A text in quotation marks, which is a whole value whatever stands in it; its mark, and what stands between. */
const QUOTED = /^(["'`])(.*)\1$/s
/** A number or a name with a meaning of its own, which is no text without its quotation marks. */
const LITERAL =
  /^(?:-?[\d._]+(?:e[+-]?\d+)?n?|-?Infinity|NaN|true|false|null|undefined|nil|None)$/i
/** How a debugger or an inspection writes an object, a list, a function or an address: `{a: 1}`, `Cart {…}`, `Map(2) {…}`, `(2) [1, 2]`, `(3)`, `([0]="a")`, `Array(3)`, `2 values`, `size=2`, `ƒ open()`, `0x00006000`. Two of them can read alike and differ. */
const PREVIEW =
  /^\{|^[\w.$:<>]+(?:\(\d+\))? ?\{|^(?:\(\d+\) ?)?\[(?!not set\]$)|^\((?:\d+\)$|\[)|^\w*(?:Array|List|Map|Set)\(\d+\)|^\d+ (?:values?|elements?|key\/value pairs?)$|^size=\d+|^(?:ƒ|function|class)\b|^0x[\da-f]+/i
/** What a debugger writes for no value at all, with a type of the same name. */
const NO_VALUE = /^(?:undefined|null|nil|None)$/
/** How an object, a list or a collection with nothing in it reads: `{}`, `(0) []`, `Map(0) {size: 0}`, `0 values`. */
const EMPTY =
  /(?:\{\}|\[\])$|^\w+\(0\)|^0 (?:values|elements|key\/value pairs)$|^size=0$/
/** What a text can hold that one record writes as an escape and another one not. */
const WRITTEN_APART = /[\\"'`…$\n]/

/** Gives the quotation mark of a text and what stands between; nothing for a text without. @example quotedPartsOf("'open'") // => { mark: "'", inner: 'open' } */
export function quotedPartsOf(
  text: string,
): { mark: string; inner: string } | undefined {
  const [, mark, inner] = QUOTED.exec(text) ?? []
  return mark === undefined || inner === undefined ? undefined : { mark, inner }
}
/** Says whether a text is a number or a name with a meaning of its own. @example isLiteral('120') // => true */
export const isLiteral = (text: string): boolean => LITERAL.test(text)
/** Says whether a value has nothing inside it: a number, such a name or a quoted text. @example isPlainValue("'open'") // => true */
export const isPlainValue = (text: string): boolean =>
  isLiteral(text) || QUOTED.test(text)
/** Says whether a text is the preview of an object, a list or a function, or only the name of its type, which stands for an object whose content the recording keeps back. @example isPreview('Cart {…}', 'Cart') // => true */
export const isPreview = (text: string, type: string | undefined): boolean =>
  !QUOTED.test(text) &&
  (PREVIEW.test(text) || (text === type && !NO_VALUE.test(text)))
/** Says whether a preview shows that nothing is inside. @example isEmptyPreview('(0) []') // => true */
export const isEmptyPreview = (text: string): boolean => EMPTY.test(text)
/** Says whether a text was cut before it was recorded. @example isCutText('abc… [truncated]') // => true */
export const isCutText = (text: string): boolean =>
  text.endsWith(REPLAY_DEBUG_TRUNCATION_MARKER)
/** Gives what a text says without its quotation marks and their escapes: an inspection and the debugger's variables can write one text with different ones, and a test's inspection without any. Called by {@link compareReadings}. @example contentOf("'it\\'s on'") // => "it's on" */
export const contentOf = (text: string): string =>
  quotedPartsOf(text)?.inner.replace(/\\(["'`\\])/g, '$1') ?? text
/** Says whether every record writes a text the same way, but for its quotation marks: only then do two different ones prove two values. Called by {@link compareReadings}. @example isWrittenAlike('$HOME') // => false */
export const isWrittenAlike = (content: string): boolean =>
  !WRITTEN_APART.test(content)
