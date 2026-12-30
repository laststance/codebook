import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The file URL of the compiled preload that the server of a Chrome extension run imports before the repository's own loader (`src/runtimeSupport/servedRequest.ts`), resolved beside this module; `--import` takes a URL.
 *
 * Why this module sits beside the preload: it is then in the same folder as the preload in both layouts, `dist/runtimeSupport/servedRequestPath.js` beside `dist/runtimeSupport/servedRequest.js` in the compiled tree, and `dist/extension.js` once the package bundles every module into one file and ships the preload as its own `dist/servedRequest.js`. Given to {@link OwnedApiServer.check} by {@link ExtensionApiServer}.
 *
 * @example
 * ```ts
 * spawn(node, ['--inspect-brk=127.0.0.1:0', '--import', SERVED_REQUEST_PRELOAD, entry])
 * ```
 */
export const SERVED_REQUEST_PRELOAD = pathToFileURL(
  join(__dirname, 'servedRequest.js'),
).href
