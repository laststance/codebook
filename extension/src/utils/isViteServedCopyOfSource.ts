import { join } from 'node:path'

import { isSameFileInAnyCase } from './isSameFileInAnyCase'

/**
 * Where a source file lies: its path from the app's folder (`undefined` for a file outside it) and from the repository root, and both folders.
 * Made by {@link ConfiguredBrowserRun} for a stop in the Vite dev server's process.
 * @example { inApp: 'src/App.tsx', inRepository: 'apps/web/src/App.tsx', appFolder: '/repo/apps/web', repositoryFolder: '/repo' }
 */
type ServedSourcePlace = {
  inApp: string | undefined
  inRepository: string
  appFolder: string
  repositoryFolder: string
}

/**
 * Tells whether a script of the page is a source file as the Vite dev server serves it to the page.
 *
 * Why it exists: the editor sets a server stop's breakpoint in the page too, and a file with a server function is also a module of the page, so a page pause in that file may be the server stop's breakpoint, which the run resumes. Called by the run for a page pause of a run with a stop in the Vite dev server's process ({@link ConfiguredBrowserRun}).
 * @param scriptUrl - The address the page announced for the script; `undefined` for one it never announced.
 * @param place - Where the file lies.
 * @param isSameFile - Whether two paths lead to one existing file; only a test passes it.
 * @returns `true` for the file's own address, whatever its query, and for its `/@fs/` address when it lies outside the app; also when the page wrote the name in another letter case and the file system leads both names to that file.
 * @example
 * isViteServedCopyOfSource('http://localhost:5173/src/routes/[id]/+page.svelte?t=1', { inApp: 'src/routes/[id]/+page.svelte', inRepository: 'src/routes/[id]/+page.svelte', appFolder: '/repo', repositoryFolder: '/repo' }) // => true
 */
export function isViteServedCopyOfSource(
  scriptUrl: string | undefined,
  place: ServedSourcePlace,
  isSameFile?: (first: string, second: string) => boolean,
): boolean {
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(scriptUrl ?? '').pathname)
  } catch {
    // No address, or one that names no file.
    return false
  }
  const { inApp, inRepository, appFolder, repositoryFolder } = place
  // A file outside the app has no address of its own here; `/` is the page's document.
  if (inApp !== undefined && pathname === `/${inApp}`) return true
  const isAbsolute = pathname.startsWith('/@fs/')
  if (isAbsolute && pathname.endsWith(`/${inRepository}`)) return true
  return isSameFileInAnyCase(
    isAbsolute ? pathname.slice('/@fs'.length) : join(appFolder, pathname),
    join(repositoryFolder, inRepository),
    isSameFile,
  )
}
