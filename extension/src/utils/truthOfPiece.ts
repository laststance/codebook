import { textRegionsOf } from './textRegionsOf'

/** A name with its members, indexes and calls: what `!` turns round as a whole. */
const OPERAND = /^[\w$]+(?:\??\.[\w$]+|\[[^\][]*\]|\([^()]*\))*$/
/** The negations an expression begins with. */
const LEADING_NEGATIONS = /^(?:(?:!(?!=)|not\s)\s*)+/

/**
 * Writes an expression with single spaces between the words of its code and each text, comment and regular expression as one word that stands for its characters.
 * So the white space of a text is kept apart from that of the code, and no bracket or sign in a text is read as code.
 * Called by {@link truthOfPiece} for both expressions.
 * @example withTextsAsWords("kind  === 'a'", 'src/a.ts') // => 'kind === $text276127'
 */
function withTextsAsWords(expression: string, path: string): string {
  let written = ''
  let readUpTo = 0
  const addCode = (end: number): void => {
    written += expression.slice(readUpTo, end).replace(/\s+/g, ' ')
  }
  for (const { start, end } of textRegionsOf(expression, path)) {
    addCode(start)
    written += `$text${Buffer.from(expression.slice(start, end)).toString('hex')}`
    readUpTo = end
  }
  addCode(expression.length)
  return written
}

/** Whether brackets around an expression close behind its last character, so they hold all of it. Called by {@link withoutNegation}. @example isWrapped('(a) && (b)') // => false */
function isWrapped(expression: string): boolean {
  if (!expression.startsWith('(') || !expression.endsWith(')')) return false
  let depth = 0
  for (const [index, character] of [...expression].entries()) {
    if (character === '(') depth++
    if (character === ')') depth--
    if (depth === 0 && index < expression.length - 1) return false
  }
  return depth === 0
}

/** Whether an expression is one operand, or one pair of brackets around all of it, so a negation before it holds for the whole. Called by {@link withoutNegation}. @example isOneOperand('a || b') // => false */
const isOneOperand = (expression: string): boolean =>
  OPERAND.test(expression) || isWrapped(expression)

/** Takes the brackets around an expression and the negations before it off, as long as each holds for all of it. Called by {@link truthOfPiece}. @returns What is left and whether it is turned round. @example withoutNegation('!(!user)') // => { expression: 'user', isNegated: false } */
function withoutNegation(written: string): {
  expression: string
  isNegated: boolean
} {
  let expression = written.trim()
  let isNegated = false
  for (;;) {
    if (isWrapped(expression)) {
      expression = expression.slice(1, -1).trim()
      continue
    }
    const operand = /^(?:!|not\s+)(?!=)\s*(.+)$/s.exec(expression)?.[1]?.trim()
    // `!!a || b` turns only `a` round, so what stands behind all negations decides.
    if (
      operand === undefined ||
      !isOneOperand(operand.replace(LEADING_NEGATIONS, ''))
    )
      return { expression, isNegated }
    expression = operand
    isNegated = !isNegated
  }
}

/**
 * Tells whether a piece of source is true or false when a condition holds, in the one case that needs no understanding: both are the same expression, or one is the other turned round.
 *
 * Why: a Decision Table cites a piece for each condition; a row that cites the return behind that very condition can then be checked for its yes and no.
 * Called by {@link sourceFlowOf} for a line that holds a condition and its return.
 *
 * @param piece - The piece a condition of the table cites.
 * @param condition - The condition of the line, as the source writes it.
 * @param options.holds - Whether the line returns when the condition holds; `false` for Swift's `guard`.
 * @param options.path - The source's path, whose extension tells how it writes texts and comments.
 * @returns
 * - `true` or `false`: what the piece has to be for the line to return
 * - `undefined`: the piece is another expression
 * @example
 * const options = { holds: true, path: 'src/a.ts' }
 * truthOfPiece('user', '!user', options)      // => false
 * truthOfPiece('!user', '(!user)', options)   // => true
 * truthOfPiece('user', 'user && ok', options) // => undefined
 */
export function truthOfPiece(
  piece: string,
  condition: string,
  { holds, path }: { holds: boolean; path: string },
): boolean | undefined {
  const named = withoutNegation(withTextsAsWords(piece, path))
  const needed = withoutNegation(withTextsAsWords(condition, path))
  return named.expression === needed.expression
    ? (holds !== needed.isNegated) !== named.isNegated
    : undefined
}
