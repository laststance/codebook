import type { RouteHandlerStop } from './configuredBrowserRunHelpers'
import { isSameFileInAnyCase } from './isSameFileInAnyCase'
import { viteServerScriptPathOf } from './viteServerScriptPathOf'

/**
 * Lists the paths the Vite dev server's process loaded a file under, in the letters it used.
 *
 * Why it exists: Vite's module runner names a module by the path it was asked for, so on a file system without letter case `src/db.ts` may run as `src/Db.ts`, and js-debug binds a breakpoint in it only under that very path. Called by {@link watchedServerPathOf} and {@link otherServerCopyNote}.
 * @param scriptUrls - The addresses the server announced, in order.
 * @param sourcePath - The path of the declared stop's file.
 * @param isSameFile - Whether two paths lead to one existing file; only a test passes it.
 * @returns One path for each loaded script of that file, the last one loaded last; empty while the server has loaded none.
 * @example loadedServerPathsOf(['/repo/src/Db.ts?split'], '/repo/src/db.ts') // => ['/repo/src/Db.ts'] on macOS
 */
export function loadedServerPathsOf(
  scriptUrls: Iterable<string>,
  sourcePath: string,
  isSameFile?: (first: string, second: string) => boolean,
): string[] {
  return [...scriptUrls].flatMap((scriptUrl) => {
    try {
      const path = viteServerScriptPathOf(scriptUrl)
      return isSameFileInAnyCase(path, sourcePath, isSameFile) ? [path] : []
    } catch {
      // A file address that names no path of this machine is no script of the stop's file.
      return []
    }
  })
}

/**
 * Gives the path a server stop's breakpoint is set under: for a stop in the Vite dev server's process the name the server loaded the file by last, the only one js-debug binds a breakpoint in it by.
 * Called by {@link ConfiguredBrowserRun} just before the input of the stop's operation.
 * @param entry - The stop outside the page's modules.
 * @param scriptUrls - The addresses the server announced, by script.
 * @returns That name, or the stop's own path for any other server and before the server loaded the file.
 * @example watchedServerPathOf(entry, this.participants.server.scriptUrls) // => '/repo/src/Db.ts' for a stop in src/db.ts that macOS loaded as src/Db.ts
 */
export function watchedServerPathOf(
  entry: Pick<RouteHandlerStop, 'kind' | 'sourcePath'>,
  scriptUrls: ReadonlyMap<string, string>,
): string {
  if (entry.kind !== 'vite-server') return entry.sourcePath
  const loadedPaths = loadedServerPathsOf(scriptUrls.values(), entry.sourcePath)
  return loadedPaths.at(-1) ?? entry.sourcePath
}
