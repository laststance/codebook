import { realpath } from 'node:fs/promises'
import { join, posix, sep } from 'node:path'

import type { ChromeExtensionConfiguration } from '../chromeExtensionConfigSchemas'
import type {
  ResolvedExtensionServer,
  ResolvedExtensionServerStop,
} from '../chromeExtensionContracts'
import { EXTENSION_SERVER_CONTEXT } from '../constants'
import { StudyError } from '../errors'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { assertNoDuplicateResolvedStops } from './assertNoDuplicateResolvedStops'
import { isInsideFolder } from './isInsideFolder'
import { readFileOrRefuse } from './readFileOrRefuse'
import { resolveExtensionFile } from './resolveExtensionFile'
import { splitSourceLines } from './splitSourceLines'

/**
 * Finds the extension's own server and the stops in it, before anything of a run starts.
 *
 * Its stops never go through the search for the extension's sources, since Chrome loads none of them. Called by {@link OwnedChromeExtensionRun} before a build, so a wrong path costs no build.
 * @param repositoryRoot - The opened repository's folder.
 * @param configuration - The run's declaration.
 * @returns The server with its stops, each with the text of its file; `undefined` for a declaration without `apiServer`.
 * @throws `INVALID_CONFIGURATION` for a stop outside the server's folder, in an installed package, or on a line without code.
 * @example
 * (await resolveExtensionServer('/repo', { ...configuration, apiServer: { packageRoot: 'server', entry: 'index.js', port: 4100 } }))?.stops[0]?.path // => 'server/routes.js'
 */
export async function resolveExtensionServer(
  repositoryRoot: string,
  { apiServer, stops }: ChromeExtensionConfiguration,
): Promise<ResolvedExtensionServer | undefined> {
  if (apiServer === undefined) return undefined
  const canonicalRepository = await realpath(repositoryRoot)
  // A folder that is not there is refused with the server's entry; no stop can lie in it.
  const packageFolder = await realpath(
    join(canonicalRepository, apiServer.packageRoot),
  ).catch(() => undefined)
  const resolved: ResolvedExtensionServerStop[] = []
  for (const [position, stop] of stops.entries()) {
    if (stop.context !== EXTENSION_SERVER_CONTEXT) continue
    const field = `configuration.stops[${position}]`
    const absolutePath = await resolveExtensionFile({
      extensionRoot: canonicalRepository,
      relativePath: stop.path,
      field: `${field}.path`,
      code: 'INVALID_CONFIGURATION',
      rootLabel: 'repository',
    })
    const isOfServer =
      packageFolder !== undefined &&
      isInsideFolder(packageFolder, absolutePath) &&
      !absolutePath.split(sep).includes('node_modules')
    if (!isOfServer)
      throw new StudyError(
        'INVALID_CONFIGURATION',
        `${field}.path must be a file of the server: inside apiServer.packageRoot (${apiServer.packageRoot}), relative to the repository, and in no installed package.`,
      )
    const bytes = await readFileOrRefuse(
      absolutePath,
      stop.path,
      `${field}.path`,
    )
    const text = bytes.toString('utf8')
    const line = splitSourceLines(text)[stop.line - 1]
    if (line === undefined || line.trim() === '')
      throw new StudyError(
        'INVALID_CONFIGURATION',
        `${field}.line ${line === undefined ? 'is past the end of' : 'is an empty line of'} ${stop.path}.`,
      )
    resolved.push({
      index: position + 1,
      path: posix.normalize(stop.path),
      absolutePath,
      line: stop.line,
      context: EXTENSION_SERVER_CONTEXT,
      ...(stop.afterClick === undefined ? {} : { afterClick: stop.afterClick }),
      sha256: sha256(bytes),
      text,
    })
  }
  // A link or another spelling can lead to a line that is declared already.
  assertNoDuplicateResolvedStops(resolved)
  return { declaration: apiServer, stops: resolved }
}
