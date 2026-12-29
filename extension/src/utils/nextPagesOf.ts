import { join } from 'node:path'

import {
  NEXT_DEFAULT_PAGE_EXTENSIONS,
  NEXT_PAGE_FILE_LIMIT,
} from '../constants'

import { filesBelow } from './filesBelow'
import { findNextRouteFolder, type NextRouterName } from './findNextRouteFolder'

/** A page of a Next application: the address its file answers, and the router that serves it. */
export type NextPage = {
  /** The page's address with the names of its variable parts, e.g. `/orders/[id]`. */
  route: string
  router: NextRouterName
}

/** The files of `pages/` that Next serves at no address of their own. */
const PAGES_WITHOUT_ADDRESS: ReadonlySet<string> = new Set([
  '_app',
  '_document',
  '_error',
])

/** Whether a folder below `app/` leads to no page of its own address: a private folder, an intercepting route or packages. Called by {@link routesOf}. @example isWithoutAddress('shop/_parts') // => true */
function isWithoutAddress(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return (
    name === 'node_modules' || name.startsWith('_') || /^\(\.{1,3}\)/.test(name)
  )
}

/** Cuts a file's page extension; nothing for a file that is none of the project's page files. @example stemOf('page.tsx', ['tsx']) // => 'page' */
function stemOf(
  path: string,
  pageExtensions: readonly string[],
): string | undefined {
  // `page.tsx` beside `tsx`: Next cuts the longest one that fits.
  const [extension] = pageExtensions
    .filter((candidate) => path.endsWith(`.${candidate}`))
    .sort((one, other) => other.length - one.length)
  return extension && path.slice(0, -extension.length - 1)
}

/** Whether a folder's name is no part of the address: a route group, or a slot whose page stands at the address of its folder. @example isLeftOut('@list') // => true */
function isLeftOut(segment: string): boolean {
  return (
    segment.startsWith('@') ||
    (segment.startsWith('(') && segment.endsWith(')'))
  )
}

/** The address of a file below `app/`; nothing for another file than a page. @example appRouteOf('(shop)/orders/@list/page') // => '/orders' */
function appRouteOf(stem: string): string | undefined {
  const segments = stem.split('/')
  if (segments.pop() !== 'page') return undefined
  return `/${segments
    .filter((segment) => !isLeftOut(segment))
    // A folder that is public although its address begins with an underscore is written with the escape.
    .map((segment) => segment.replace(/^%5F/i, '_'))
    .join('/')}`
}

/** The address of a file below `pages/`; nothing for an API route and for the files that wrap every page. @example pagesRouteOf('orders/index') // => '/orders' */
function pagesRouteOf(stem: string): string | undefined {
  if (stem === 'api' || PAGES_WITHOUT_ADDRESS.has(stem)) return undefined
  const segments = stem.split('/')
  if (segments.at(-1) === 'index') segments.pop()
  return `/${segments.join('/')}`
}

/** The addresses of the pages one router reads, one per page file and in no order. Called by {@link nextPagesOf}. */
async function* routesOf(
  workspace: string,
  router: NextRouterName,
  pageExtensions: readonly string[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const folder = await findNextRouteFolder(workspace, router)
  if (!folder) return
  const [routeOf, skipsFolder] =
    router === 'app'
      ? [appRouteOf, isWithoutAddress]
      : [pagesRouteOf, (path: string): boolean => path === 'api']
  for await (const { path, isFolder } of filesBelow(
    join(workspace, folder),
    skipsFolder,
    signal,
  )) {
    const stem = isFolder ? undefined : stemOf(path, pageExtensions)
    const route = stem && routeOf(stem)
    if (route) yield route
  }
}

/**
 * Lists the pages of a Next application from its files, before Next has built any of them.
 *
 * Why it exists: Next compiles a page when it is first asked for, so its manifests name only pages somebody opened; a stop or an operation of a later page is checked against the files before the run starts.
 * Called by {@link ConfiguredBrowserRun} for a configuration that declares `page`.
 * @param workspace - The package root (the Next project root).
 * @param pageExtensions - The extensions the project's Next reads pages with ({@link ResolvedNextPackage.pageExtensions}).
 * @param signal - Ends the search.
 * @returns Every page with an address of its own, sorted by it; `undefined` when the application has more page files than {@link NEXT_PAGE_FILE_LIMIT}, so that nobody takes a cut list for the whole one.
 * @throws The signal's reason once it is aborted.
 * @example await nextPagesOf('/repo') // => [{ route: '/', router: 'app' }, { route: '/orders/[id]', router: 'app' }]
 */
export async function nextPagesOf(
  workspace: string,
  pageExtensions: readonly string[] = NEXT_DEFAULT_PAGE_EXTENSIONS,
  signal?: AbortSignal,
): Promise<NextPage[] | undefined> {
  // Several files can stand at one address: the page and the pages of its slots.
  const pages = new Map<string, NextPage>()
  for (const router of ['app', 'pages'] as const)
    for await (const route of routesOf(
      workspace,
      router,
      pageExtensions,
      signal,
    )) {
      pages.set(`${router} ${route}`, { route, router })
      if (pages.size > NEXT_PAGE_FILE_LIMIT) return undefined
    }
  return [...pages.values()].sort((one, other) =>
    one.route < other.route ? -1 : 1,
  )
}
