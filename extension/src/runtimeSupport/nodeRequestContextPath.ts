import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The file URL of the compiled request-context preload a node or tsx server run imports before the repository's own loader (`src/runtimeSupport/nodeRequestContext.ts`), resolved beside this module; `--import` takes a URL.
 *
 * Why this module sits beside the preload: it is then in the same folder as the preload in both layouts, `dist/runtimeSupport/nodeRequestContextPath.js` beside `dist/runtimeSupport/nodeRequestContext.js` in the compiled tree, and `dist/extension.js` once the package bundles every module into one file and ships the preload as its own `dist/nodeRequestContext.js`. Read by {@link resolveNodeServerRunLaunch}.
 *
 * @example
 * ```ts
 * spawn(node, ['--inspect-brk=127.0.0.1:0', '--import', NODE_REQUEST_CONTEXT_PRELOAD, entry])
 * ```
 */
export const NODE_REQUEST_CONTEXT_PRELOAD = pathToFileURL(
  join(__dirname, 'nodeRequestContext.js'),
).href
