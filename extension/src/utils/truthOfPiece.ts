/** A name with its members, indexes and calls: what `!` turns round as a whole. */
const OPERAND = /^[\w$]+(?:\??\.[\w$]+|\[[^\][]*\]|\([^()]*\))*$/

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
    const isWhole =
      operand !== undefined &&
      (OPERAND.test(operand) ||
        isWrapped(operand) ||
        /^(?:!|not\s)/.test(operand))
    if (!isWhole) return { expression, isNegated }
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
 * @param holds - Whether the line returns when the condition holds; `false` for Swift's `guard`.
 * @returns
 * - `true` or `false`: what the piece has to be for the line to return
 * - `undefined`: the piece is another expression
 * @example
 * truthOfPiece('user', '!user', true)      // => false
 * truthOfPiece('!user', '(!user)', true)   // => true
 * truthOfPiece('user', 'user && ok', true) // => undefined
 */
export function truthOfPiece(
  piece: string,
  condition: string,
  holds: boolean,
): boolean | undefined {
  const named = withoutNegation(piece.replace(/\s+/g, ' '))
  const needed = withoutNegation(condition.replace(/\s+/g, ' '))
  return named.expression === needed.expression
    ? (holds !== needed.isNegated) !== named.isNegated
    : undefined
}
