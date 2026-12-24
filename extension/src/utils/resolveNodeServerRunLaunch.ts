import { NODE_REQUEST_CONTEXT_PRELOAD } from '../runtimeSupport/nodeRequestContextPath'

import {
  resolveNodeServerLaunch,
  type ResolvedNodeServerLaunch,
} from './resolveNodeServerLaunch'

/**
 * Resolves a node-server run's launch ({@link resolveNodeServerLaunch}) and adds Codebook's request-context preload to a node or tsx launch.
 * Why it exists: the run tells the declared request's own work from work the sign-in, a timer or a background job started by the request context the preload keeps in the server process (Issue 388, O1). A Bun launch's bootstrap keeps that context itself, and the script and API-server runs resolve their launches without it.
 * Called by the node-server run as its `resolveLaunch` ({@link createProductNodeServerRunDependencies}).
 * @param args - What {@link resolveNodeServerLaunch} takes: the opened repository's real root, the declaration's folder, entry, loader and Node options, the Bun lookup, and the external Node.
 * @returns The resolved launch, with `requestContextPreload` for a node or tsx loader.
 * @throws `NODE_SERVER_SOURCE_REFUSED` as {@link resolveNodeServerLaunch} does.
 * @example
 * await resolveNodeServerRunLaunch('/repo', { packageRoot: '.', entry: 'server.js', loader: 'node' })
 * // => { packageRoot: '/repo', entry: '/repo/server.js', loader: { kind: 'node' }, requestContextPreload: 'file:///…/dist/runtimeSupport/nodeRequestContext.js' }
 */
export async function resolveNodeServerRunLaunch(
  ...args: Parameters<typeof resolveNodeServerLaunch>
): Promise<ResolvedNodeServerLaunch> {
  const launch = await resolveNodeServerLaunch(...args)
  // Bun's bootstrap keeps the request context itself.
  return launch.loader.kind === 'bun'
    ? launch
    : { ...launch, requestContextPreload: NODE_REQUEST_CONTEXT_PRELOAD }
}
