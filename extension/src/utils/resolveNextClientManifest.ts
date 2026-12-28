import { appRouteSegmentsOf } from './appRouteSegmentsOf'
import { mostSpecificNextRouteOf } from './mostSpecificNextRouteOf'

/** The App page an entry path resolves to: its App paths manifest key and its generated client reference manifest. */
type NextClientManifest = {
  /** The App paths manifest key, e.g. `/login/page`. */
  key: string
  /** The client reference manifest, relative to the development build's folder ({@link ResolvedNextPackage.buildFolder}), e.g. `server/app/login/page_client-reference-manifest.js`. */
  path: string
}

/**
 * Finds the App page whose route matches an entry path in Next's generated App paths manifest, and that page's client reference manifest, without evaluating manifests or inventing a source route.
 * Called by {@link readNextRouteManifests} to know whether an App route serves the entry path, and by {@link servedNextPageOf}. The route is chosen by Next's segment precedence ({@link mostSpecificNextRouteOf}), the rule {@link resolveNextPagesRoute} applies to Pages routes, so `/a/[y]` beats `/[x]/b` for `/a/b`. Manifest data is untrusted: an entry is kept only for a key with a terminal `/page` ({@link appRouteSegmentsOf}) and a contained `app/…/page.js` value.
 * @param routes - The parsed `app-paths-manifest.json`: keys to compiled page paths.
 * @param entryPath - The configured entry path; its query, fragment and trailing slash are ignored and each segment is percent-decoded.
 * @returns The App page's manifest key and its client reference manifest.
 * @throws When no App page matches the entry path, or two match with equal precedence (a pair Next refuses when it builds).
 * @example
 * resolveNextClientManifest({ '/a/[y]/page': 'app/a/[y]/page.js', '/[x]/b/page': 'app/[x]/b/page.js' }, '/a/b')
 * // => { key: '/a/[y]/page', path: 'server/app/a/[y]/page_client-reference-manifest.js' }
 */
export function resolveNextClientManifest(
  routes: Record<string, string>,
  entryPath: string,
): NextClientManifest {
  const page = mostSpecificNextRouteOf(compiledAppPagesOf(routes), entryPath)
  if (!page)
    throw new Error(
      'Selected route has no unique compiled Next page. Check its path and redirects.',
    )
  return page
}

/**
 * Finds the App page that answered the entry path, also when the app answers it with a page of another route.
 *
 * Why the path alone does not say it: a middleware or a `rewrites` setting serves `/` from `/en`, or `/offers` from `/deals`, and the address stays as it was. Next empties the manifest when `next dev` starts and lists a page once it compiled it, so after Codebook's one request for the entry path the only page listed is the page that answered (measured with Next 13.5 to 16).
 * Called for an App run before its first input: by {@link readDevelopmentBundle} and {@link sealAppLibraryStop} for the page's code, and by {@link ConfiguredBrowserRun} for the route that a render is compared with.
 * @param routes - The parsed `app-paths-manifest.json`.
 * @param entryPath - The configured entry path.
 * @returns The page whose route matches the path, else the only page compiled so far.
 * @throws What {@link resolveNextClientManifest} says, when no route matches and more than one page is compiled, or none.
 * @example
 * servedNextPageOf({ '/[locale]/(site)/page': 'app/[locale]/(site)/page.js' }, '/').key // => '/[locale]/(site)/page'
 */
export function servedNextPageOf(
  routes: Record<string, string>,
  entryPath: string,
): NextClientManifest {
  return (
    mostSpecificNextRouteOf(compiledAppPagesOf(routes), entryPath) ??
    onlyCompiledAppPageOf(routes) ??
    resolveNextClientManifest(routes, entryPath)
  )
}

/**
 * Gives the one App page Next has compiled so far.
 * Called by {@link servedNextPageOf}, and by {@link readNextRouteManifests} in a project that has both routers.
 * @param routes - The parsed `app-paths-manifest.json`.
 * @returns The page; `undefined` when none or more than one is listed.
 * @example onlyCompiledAppPageOf({ '/deals/page': 'app/deals/page.js', '/_not-found/page': 'app/_not-found/page.js' })?.key // => '/deals/page'
 */
function onlyCompiledAppPageOf(
  routes: Record<string, string>,
): NextClientManifest | undefined {
  const own = ownAppPagesOf(routes)
  return own.length === 1 ? own[0] : undefined
}

/**
 * Lists the App pages Next has compiled so far that are the application's own.
 * Called by {@link onlyCompiledAppPageOf}, and by {@link readNextRouteManifests}, which takes a Pages page for the answer only while this list is empty.
 * @param routes - The parsed `app-paths-manifest.json`.
 * @returns The pages, without Next's own ones.
 * @example ownAppPagesOf({ '/_not-found/page': 'app/_not-found/page.js' }) // => []
 */
export function ownAppPagesOf(
  routes: Record<string, string>,
): NextClientManifest[] {
  // No app route starts with `_`; those pages are Next's own, such as `/_not-found`.
  return compiledAppPagesOf(routes)
    .filter(([route]) => !route.startsWith('/_'))
    .map(([, page]) => page)
}

/**
 * Lists the App pages of a manifest with their routes; called by every reader of this file.
 * @param routes - The parsed `app-paths-manifest.json`; untrusted: a key that names no page, or a value outside `app/…/page.js`, is never followed.
 * @returns Each page's route in URL form, without route groups, and its files.
 * @example compiledAppPagesOf({ '/(shop)/cart/page': 'app/(shop)/cart/page.js' })[0]![0] // => '/cart'
 */
function compiledAppPagesOf(
  routes: Record<string, string>,
): [route: string, page: NextClientManifest][] {
  return Object.entries(routes).flatMap(
    ([key, path]): [string, NextClientManifest][] => {
      const segments = appRouteSegmentsOf(key)
      if (!segments || !isSafeCompiledAppPagePath(path)) return []
      return [
        [
          `/${segments.join('/')}`,
          {
            key,
            path: `server/${path.slice(0, -'.js'.length)}_client-reference-manifest.js`,
          },
        ],
      ]
    },
  )
}

/**
 * Says whether an App paths manifest value is a compiled page Codebook may follow: under `app/`, ending in `/page.js`, without `..` or `.` segments or backslashes. Called by {@link compiledAppPagesOf} for every manifest entry.
 * @param compiledPath - A value of the App paths manifest.
 * @returns Whether the value is safe to keep.
 * @example
 * isSafeCompiledAppPagePath('app/login/page.js')            // => true
 * isSafeCompiledAppPagePath('app/../../elsewhere/page.js')  // => false
 */
function isSafeCompiledAppPagePath(compiledPath: string): boolean {
  return (
    compiledPath.startsWith('app/') &&
    compiledPath.endsWith('/page.js') &&
    !compiledPath.includes('\\') &&
    compiledPath
      .split('/')
      .every((segment) => segment !== '..' && segment !== '.')
  )
}
