/**
 * Extracts the final member name of a dotted (`Cart.addItem`) or Rust `::`-qualified (`ModuleGraph::build`) route identifier.
 *
 * Why it exists: Wiki Q&A route replies return both JavaScript/TypeScript dotted members and Rust `::` paths; one split tells which name a declaration has to have.
 * Called by {@link matchingLinesOf} and by `routeTermsOf` in `answerDeepWikiQuestion.ts`.
 *
 * @param term - A route identifier, with or without `.` or `::` qualifiers.
 * @returns The segment after the last `.` or `:`, or `term` itself when unqualified.
 *
 * @example
 * ```ts
 * routeTermLeafName('Cart.addItem') // => 'addItem'
 * routeTermLeafName('ModuleGraph::build') // => 'build'
 * routeTermLeafName('analyze') // => 'analyze'
 * ```
 */
export function routeTermLeafName(term: string): string {
  const splitAt = Math.max(term.lastIndexOf('.'), term.lastIndexOf(':'))
  return term.slice(splitAt + 1)
}
