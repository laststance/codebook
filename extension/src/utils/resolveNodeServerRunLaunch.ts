import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'
import { NODE_REQUEST_CONTEXT_PRELOAD } from '../runtimeSupport/nodeRequestContextPath'

import {
  resolveNodeServerLaunch,
  type ResolvedNodeServerLaunch,
} from './resolveNodeServerLaunch'

/** What {@link resolveNodeServerLaunch} takes after the repository and the declaration. */
type LaunchLookups =
  Parameters<typeof resolveNodeServerLaunch> extends [
    unknown,
    unknown,
    ...infer Lookups,
  ]
    ? Lookups
    : never

/**
 * Resolves a node-server run's launch ({@link resolveNodeServerLaunch}), adds its declared environment variables, and adds Codebook's request-context preload to a node or tsx launch.
 * Why it exists: the run tells the declared request's own work from work the sign-in, a timer or a background job started by the request context the preload keeps in the server process (Issue 388, O1). A Bun launch's bootstrap keeps that context itself, and the script and API-server runs resolve their launches without it.
 * Called by the node-server run as its `resolveLaunch` ({@link createProductNodeServerRunDependencies}).
 * @param workspace - The opened repository's real root.
 * @param configuration - The declaration's folder, entry, loader, Node options and environment variables.
 * @param lookups - What {@link resolveNodeServerLaunch} takes after them: the Bun lookup, its bootstrap and the external Node.
 * @returns The resolved launch, with `environment` when the declaration has `env`, and `requestContextPreload` for a node or tsx loader.
 * @throws `NODE_SERVER_SOURCE_REFUSED` as {@link resolveNodeServerLaunch} does.
 * @example
 * await resolveNodeServerRunLaunch('/repo', { packageRoot: '.', entry: 'server.js', loader: 'node' })
 * // => { packageRoot: '/repo', entry: '/repo/server.js', loader: { kind: 'node' }, requestContextPreload: 'file:///…/dist/runtimeSupport/nodeRequestContext.js' }
 */
export async function resolveNodeServerRunLaunch(
  workspace: string,
  configuration: Parameters<typeof resolveNodeServerLaunch>[1] &
    Pick<NodeServerConfiguration, 'env'>,
  ...lookups: LaunchLookups
): Promise<ResolvedNodeServerLaunch> {
  const launch = await resolveNodeServerLaunch(
    workspace,
    configuration,
    ...lookups,
  )
  const { env } = configuration
  return {
    ...launch,
    ...(env === undefined ? {} : { environment: env }),
    // Bun's bootstrap keeps the request context itself.
    ...(launch.loader.kind === 'bun'
      ? {}
      : { requestContextPreload: NODE_REQUEST_CONTEXT_PRELOAD }),
  }
}
