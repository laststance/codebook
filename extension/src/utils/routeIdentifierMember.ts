/**
 * Extracts the final member name of a dotted (`QueryClient.fetchQuery`) or Rust `::`-qualified (`ModuleGraph::build`) route identifier.
 *
 * Why it exists: Wiki Q&A route replies return both JavaScript/TypeScript dotted members and Rust `::` paths; sharing one leaf-name split keeps `routeTermsOf` and `declaresPriorityTerm` consistent.
 * Called by {@link declaresPriorityTerm} and `routeTermsOf` in `answerDeepWikiQuestion.ts`.
 *
 * @param term - A route identifier, with or without `.` or `::` qualifiers.
 * @returns The segment after the last `.` or `:`, or `term` itself when unqualified.
 *
 * @example
 * ```ts
 * routeTermLeafName('QueryClient.fetchQuery') // => 'fetchQuery'
 * routeTermLeafName('ModuleGraph::build') // => 'build'
 * routeTermLeafName('analyze') // => 'analyze'
 * ```
 */
export function routeTermLeafName(term: string): string {
  const splitAt = Math.max(term.lastIndexOf('.'), term.lastIndexOf(':'))
  return term.slice(splitAt + 1)
}

/**
 * Tells whether `qualified` names `member` as its trailing `.member` or `::member` segment.
 *
 * Why it exists: `scoreLine` and `distinctRouteIdentifierCount` avoid double-counting a member term that was derived from a qualified parent identifier in the same route reply.
 * Called by `scoreLine` in `selectWikiSourceLines.ts` and `distinctRouteIdentifierCount` in `anchorClusters.ts`.
 *
 * @param qualified - Another route identifier from the same route reply.
 * @param member - The candidate member identifier being checked.
 * @returns `true` when `qualified` differs from `member` and ends with `.${member}` or `::${member}`.
 *
 * @example
 * ```ts
 * isQualifiedRouteMember('modulegraph::build', 'build') // => true
 * isQualifiedRouteMember('chrome.bookmarks.create', 'create') // => true
 * isQualifiedRouteMember('build', 'build') // => false
 * ```
 */
export function isQualifiedRouteMember(
  qualified: string,
  member: string,
): boolean {
  return (
    qualified !== member &&
    (qualified.endsWith(`.${member}`) || qualified.endsWith(`::${member}`))
  )
}
