/**
 * Gives the text of a request URL after its origin as it was sent: the path, the query and the fragment, an empty query's `?` and an empty fragment's `#` included, never a user name or a password.
 *
 * Why it exists: a value the page put raw into a path may run on into the query or the fragment, so the path is also compared within the text around it. Called by {@link maskPathFromLearnerSecret}, which looks for a learner secret in it, and by {@link keptRequestPathOf}, which shows it, alone and after the origin, to each of the run's masks.
 * @param url - The parsed request URL (its user name and password are left out).
 * @returns The path, the query and the fragment.
 * @example
 * pathQueryAndFragmentOf(new URL('http://app.test/a/b?x=1#top')) // => '/a/b?x=1#top'
 * pathQueryAndFragmentOf(new URL('http://app.test/a?')) // => '/a?'
 */
export function pathQueryAndFragmentOf(url: URL): string {
  const withoutCredentials = new URL(url.href)
  withoutCredentials.username = ''
  withoutCredentials.password = ''
  return withoutCredentials.href.slice(withoutCredentials.origin.length)
}
