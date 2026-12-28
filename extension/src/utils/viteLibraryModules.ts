import { VITE_LAUNCHER_MESSAGES } from '../constants'
import type { DevelopmentApp } from '../developmentServerAdapter'
import type {
  ViteLibraryModulesCommand,
  ViteLibraryModulesReport,
} from '../viteLauncherProtocol'

import { sendSerializedLauncherRequest } from './serializeLauncherRequests'

/** What one walk of Vite's client module graph found for one library folder (the report without its protocol fields). */
export type ViteLibraryModules = Omit<
  ViteLibraryModulesReport,
  'type' | 'requestId'
>

/**
 * Asks the owned Vite launcher which modules of one library folder Vite's client graph reaches from the entry modules, and waits for that answer.
 *
 * Why it exists: a browser stop in a workspace library that a nested Vite app imports is sealed against the one served module whose map names the stop's file; Vite's own graph (inside the launcher) lists the candidates with the browser's resolution, before the browser opens. Called by the Vite adapter once per page generation of a run with a library stop.
 *
 * Requests on one launcher are serialized ({@link sendSerializedLauncherRequest}): this one is sent only after the previous request's answer arrived, so concurrent callers never take each other's answers.
 *
 * @param app - The started Vite launcher process (listening).
 * @param request - The entry module URLs of the served `index.html`, the library folder's real path and the real paths of the files that hold the stops.
 * @param timeoutMs - The longest the answer may take; the launcher bounds the walk itself at {@link VITE_LIBRARY_WALK_DEADLINE_MS}.
 * @param signal - Ends the wait when the run is cancelled.
 * @returns The library's served module URLs, whether an optimized dependency holds the library, and the bound that ended the walk early, if any.
 * @throws When the launcher exits, the answer times out, an answer has no known shape, or the run is cancelled.
 * @example
 * await requestViteLibraryModules(app, { entries: ['/src/main.tsx'], libraryFolder: '/repo/packages/core', stopFiles: ['/repo/packages/core/src/a.ts'] }, 20_000, signal)
 * // => { modules: ['/@fs/repo/packages/core/src/a.ts'], optimizedLibrary: false }
 */
export async function requestViteLibraryModules(
  app: Pick<DevelopmentApp, 'send' | 'nextMessage'>,
  request: Pick<
    ViteLibraryModulesCommand,
    'entries' | 'libraryFolder' | 'stopFiles'
  >,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ViteLibraryModules> {
  return sendSerializedLauncherRequest(
    app,
    (requestId) => ({
      type: VITE_LAUNCHER_MESSAGES.libraryModules,
      requestId,
      entries: request.entries,
      libraryFolder: request.libraryFolder,
      ...(request.stopFiles ? { stopFiles: request.stopFiles } : {}),
    }),
    (report, requestId) =>
      report.type === VITE_LAUNCHER_MESSAGES.libraryModulesResult &&
      report.requestId === requestId
        ? {
            modules: report.modules,
            optimizedLibrary: report.optimizedLibrary,
            ...(report.bound === undefined ? {} : { bound: report.bound }),
          }
        : undefined,
    timeoutMs,
    signal,
  )
}
