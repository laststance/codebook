/** Reads the route of a path as a lenient server does: without its query, percent-escapes, capitals and slashes at its end. */
function routeOf(path: string): string {
  const [route = ''] = path.split('?', 1)
  const trimmed = route.replace(/\/+$/, '')
  try {
    return decodeURIComponent(trimmed).toLowerCase()
  } catch {
    return trimmed.toLowerCase()
  }
}

/**
 * Says whether a path leads to the sign-in's route, however it is written.
 *
 * Why it exists: a value of an earlier answer can turn `/api/{{page}}` into the very route the run signed in at, and a request there would sign in a second time or out. The declaration is judged by the path it writes; this judges the path that goes out. Called by {@link fillCarriedValues}.
 * @param path - The path with its values.
 * @param signInPath - The declared route of the sign-in; `undefined` for a run without one.
 * @returns `false` for a run without a sign-in.
 * @example isSignInRoute('/api/Log%69n/?a=1', '/api/login') // => true
 */
export function isSignInRoute(
  path: string,
  signInPath: string | undefined,
): boolean {
  return signInPath !== undefined && routeOf(path) === routeOf(signInPath)
}
