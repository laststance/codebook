import { sep } from 'node:path'

import type { BundleSource } from '../repositoryBundle'

import { isSameFileInAnyCase } from './isSameFileInAnyCase'
import { isViteScriptOfModule } from './isViteScriptOfModule'

/** The name a page loaded a stop's file under: the file's path in the letters of the page's address, that address at the sealed origin, and the origin. */
export type LoadedModuleName = { path: string; url: string; origin: string }

/**
 * Finds the name a page loaded a stop's file under when its address differs from the sealed one in letter case.
 *
 * Why it exists: on macOS and Windows Vite serves `src/app.tsx` also as `/src/App.tsx` (a plugin guesses the name, an import is written that way). That module has its own text and map, and js-debug binds a breakpoint in it only under that very path, so the run seals and watches the file under the name the page uses. Called by {@link ConfiguredBrowserRun} for each script the page announces that is not the sealed one, and for the note on a stop that was not reached.
 * @param sealed - The stop's sealed address and the path its breakpoint is set under.
 * @param announcedUrl - The address the page announced.
 * @param isSameFile - Whether two paths lead to one existing file; only a test passes it.
 * @returns The name, or `undefined` for the sealed module itself, for any other module, and for another file whose name differs in letter case only.
 * @example moduleLoadedInOtherCase({ scriptUrl: 'http://127.0.0.1:3010/src/app.tsx', sourcePath: '/repo/src/app.tsx' }, 'http://localhost:3010/src/App.tsx') // => { path: '/repo/src/App.tsx', url: 'http://127.0.0.1:3010/src/App.tsx', origin: 'http://127.0.0.1:3010' } on macOS
 */
export function moduleLoadedInOtherCase(
  sealed: Pick<BundleSource, 'scriptUrl' | 'sourcePath'>,
  announcedUrl: string,
  isSameFile?: (first: string, second: string) => boolean,
): LoadedModuleName | undefined {
  try {
    const url = new URL(sealed.scriptUrl)
    const sealedName = decodeURIComponent(url.pathname)
    url.pathname = new URL(announcedUrl).pathname
    const loadedName = decodeURIComponent(url.pathname)
    const { sourcePath } = sealed
    if (
      loadedName === sealedName ||
      loadedName.toLowerCase() !== sealedName.toLowerCase() ||
      !isViteScriptOfModule(url.href, announcedUrl) ||
      // The module of a built library is no copy of the source file: its address does not name it.
      !sourcePath.endsWith(sealedName.replaceAll('/', sep))
    )
      return undefined
    const path =
      sourcePath.slice(0, -sealedName.length) + loadedName.replaceAll('/', sep)
    return isSameFileInAnyCase(path, sourcePath, isSameFile)
      ? { path, url: url.href, origin: url.origin }
      : undefined
  } catch {
    // An address that is no URL names no module of the dev server.
    return undefined
  }
}
