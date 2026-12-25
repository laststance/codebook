import type { MaskedSource } from './maskedSource'
import { tokenTextOf } from './sourceTokens'

/** The most tokens between the head of a block and its brace. */
const HEAD_TOKEN_LIMIT = 64
/** Words right before the brace of a block. */
const WORD_BEFORE_BLOCK =
  /^(?:else|try|finally|do|static|unsafe|loop|async|catch|defer|get|set|init|deinit|willSet|didSet)$/
/** Words whose statement ends with a block. An `enum` is none: its braces hold values. */
const BLOCK_HEAD =
  /^(?:function|func|fn|class|struct|impl|trait|protocol|extension|actor|namespace|module|mod|if|for|while|switch|match|guard|select|catch|when)$/

/** Words of a statement that lead to a value and not to a block. */
const LEADS_TO_VALUE = /^(?:return|throw|yield|new|case|default|=)$/

/** Judges one token on the way back from a brace. Called by {@link hasBlockHead}. @returns `true` for a word that begins a block, or the type a method returns; `false` where the statement leads to no block; `undefined` to go on. */
function headVerdictAt(
  { text, tokens }: MaskedSource,
  index: number,
): boolean | undefined {
  const kind = tokens.kinds[index]!
  const isOnTheLine = !text
    .slice(tokens.ends[index], tokens.starts[index + 1])
    .includes('\n')
  if (kind === 'semicolon' || kind === 'open' || !isOnTheLine) return false
  const token = tokenTextOf(text, tokens, index)
  if (kind === 'word' && BLOCK_HEAD.test(token)) return true
  // `getToken(id: string): Promise<string> {`: a type behind parameters.
  if (/^[:-]$/.test(token) && tokenTextOf(text, tokens, index - 1) === ')')
    return true
  return LEADS_TO_VALUE.test(token) ? false : undefined
}

/** Goes back from a brace to the head of its statement, on the line the head ends on. Called by {@link opensBlock}. */
function hasBlockHead(source: MaskedSource, brace: number): boolean {
  const { kinds, pairs } = source.tokens
  let index = brace - 1
  for (let walked = 0; walked < HEAD_TOKEN_LIMIT && index >= 0; walked++) {
    const verdict = headVerdictAt(source, index)
    if (verdict !== undefined) return verdict
    // A bracket that has no other end leads nowhere: the index gets below the first token.
    index = (kinds[index] === 'close' ? pairs[index]! : index) - 1
  }
  return false
}

/**
 * Tells whether a brace opens a block of statements, whose lines are judged by themselves, and no object, list or argument.
 *
 * Why it answers `false` when in doubt: what is taken for an object is hidden, so a wrong answer hides more.
 * Called by {@link codeLiteralRangesOf} for each brace that opens on a line with a name of a secret.
 *
 * @param source - The source.
 * @param brace - The brace's place in the token list.
 * @returns `true` for the body of a function, a class, a condition or a loop.
 * @example opensBlock(source, 4) // => true for `if (token) {`, false for `const session = {`
 */
export function opensBlock(source: MaskedSource, brace: number): boolean {
  const { text, tokens, isPython } = source
  // Python has no block in braces.
  if (isPython || tokenTextOf(text, tokens, brace) !== '{') return false
  const before = tokenTextOf(text, tokens, brace - 1)
  if (before === ')' || before === '=>' || WORD_BEFORE_BLOCK.test(before))
    return true
  // `[]string{`, `map[string]int{`, `[]struct{ … }{`: the values of a list in Go.
  if (before === '}' || tokenTextOf(text, tokens, brace - 2) === ']')
    return false
  return hasBlockHead(source, brace)
}
