import type {
  PreparedStop,
  RouteHandlerStop,
} from './configuredBrowserRunHelpers'
import { loadedServerPathsOf } from './loadedServerPathsOf'
import { moduleLoadedInOtherCase } from './moduleLoadedInOtherCase'

/**
 * Says that a stop's file was loaded under a name in other letters than the one its breakpoint stood in.
 *
 * Why it exists: on a file system without letter case `src/App.tsx` and `src/app.tsx` are one file and two modules, each with its own state, and a breakpoint stands in one of them only; without this sentence the stop reads as a line that did not run. Called by {@link otherPageCopyNote} and {@link otherServerCopyNote}.
 * @example otherCopyNote('src/app.tsx', '/repo/src/app.tsx', ['/repo/src/App.tsx']) // => ' The file was loaded as src/App.tsx, …'
 */
function otherCopyNote(
  declaredPath: string,
  watchedPath: string,
  loadedPaths: readonly string[],
): string {
  const loadedPath = loadedPaths.findLast((path) => path !== watchedPath)
  if (loadedPath === undefined) return ''
  // The names differ in letter case only, so the declared path's length cuts both at the repository's root.
  const [watched, loaded] = [watchedPath, loadedPath].map((path) =>
    path.slice(-declaredPath.length).replaceAll('\\', '/'),
  )
  return ` The file was loaded as ${loaded}, which is a module of its own: the breakpoint stood in ${watched} only, so the line may have run there. Write every import of the file as it is named on disk, then start again.`
}

/**
 * Names the copy of a page stop's file that the page loaded beside the one the stop's breakpoint stood in, for the texts of a page stop that was not reached ({@link ConfiguredBrowserRun}).
 * @param stop - The page stop.
 * @param scriptUrls - The addresses the page announced, by script.
 * @returns The sentences after a space, or an empty text when the page loaded no other copy.
 * @example otherPageCopyNote(stop, this.participants.browser.scriptUrls) // => ' The file was loaded as src/App.tsx, …'
 */
export function otherPageCopyNote(
  stop: Pick<PreparedStop, 'source' | 'bundle'>,
  scriptUrls: ReadonlyMap<string, string>,
): string {
  return otherCopyNote(
    stop.source.path,
    stop.bundle.sourcePath,
    [...scriptUrls.values()].flatMap(
      (url) => moduleLoadedInOtherCase(stop.bundle, url)?.path ?? [],
    ),
  )
}

/**
 * Names the copy of a server stop's file that the Vite dev server's process loaded beside the one the stop's breakpoint stood in, for the text of a server stop that was not reached ({@link ConfiguredBrowserRun}).
 * @param entry - The stop outside the page's modules.
 * @param scriptUrls - The addresses the server announced, by script.
 * @returns The sentences after a space, or an empty text for any other server and when it loaded no other copy.
 * @example otherServerCopyNote(entry, this.participants.server.scriptUrls) // => '' when src/db.ts was loaded as src/db.ts only
 */
export function otherServerCopyNote(
  entry: Pick<RouteHandlerStop, 'kind' | 'stop' | 'sourcePath'>,
  scriptUrls: ReadonlyMap<string, string>,
): string {
  if (entry.kind !== 'vite-server') return ''
  return otherCopyNote(
    entry.stop.source.path,
    entry.sourcePath,
    loadedServerPathsOf(scriptUrls.values(), entry.sourcePath),
  )
}
