import { NEXT_DEFAULT_PAGE_EXTENSIONS } from '../constants'

/**
 * Gives the route pattern of a Next Pages API route file, or `undefined` when the file is none.
 *
 * Why it exists: a Pages API route stop is recognised from its file path alone, before any process starts, and the pause names the pattern (`/api/users/[id]`). Called by {@link ConfiguredBrowserRun} for the lexical collection of API-route stops and for the hit classification, beside {@link routeHandlerRouteOf} for the App Router's route handlers.
 * Pages has no route groups or private folders, so only the file name rules apply: `index` is the folder itself, and `[id]`, `[...slug]` and `[[...slug]]` stay in the pattern.
 * @param packageRelative - The stop file's path relative to the Next app's package root, with `/` separators.
 * @param pagesFolder - The app's Pages folder relative to the package root (`pages` or `src/pages`).
 * @param pageExtensions - The extensions the project's Next reads pages with ({@link ResolvedNextPackage.pageExtensions}).
 * @returns
 * - `{ route }` with a leading `/` for `<pages>/api.<ext>` and every file under `<pages>/api/` with one of these extensions
 * - `undefined` for a file outside `<pages>/api`, a file with another extension, and a path inside a `node_modules` folder
 * @example
 * pagesApiRouteOf('src/pages/api/items.ts', 'src/pages') // => { route: '/api/items' }
 * pagesApiRouteOf('pages/api/users/[id].js', 'pages') // => { route: '/api/users/[id]' }
 * pagesApiRouteOf('src/pages/api/index.tsx', 'src/pages') // => { route: '/api' }
 * pagesApiRouteOf('src/pages/index.tsx', 'src/pages') // => undefined
 */
export function pagesApiRouteOf(
  packageRelative: string,
  pagesFolder: string,
  pageExtensions: readonly string[] = NEXT_DEFAULT_PAGE_EXTENSIONS,
): { route: string } | undefined {
  const prefix = `${pagesFolder}/`
  if (!packageRelative.startsWith(prefix)) return undefined
  const segments = packageRelative.slice(prefix.length).split('/')
  const file = segments.pop() ?? ''
  // An extension can hold a dot (`page.ts`), so it is matched as a whole ending.
  const extension = pageExtensions.find((candidate) =>
    file.endsWith(`.${candidate}`),
  )
  if (extension === undefined || segments.includes('node_modules'))
    return undefined
  const stem = file.slice(0, -(extension.length + 1))
  // `api.<ext>` directly under the Pages folder is `/api`; everything else must sit under `api/`.
  const folders = [...segments, stem]
  if (folders[0] !== 'api') return undefined
  // `index` is the folder itself.
  if (folders.length > 1 && folders.at(-1) === 'index') folders.pop()
  return { route: `/${folders.join('/')}` }
}
