import { delimiter, dirname, isAbsolute, join } from 'node:path'

import { realPathOf } from './realPathOf'

/** The file name of Node's program. */
const NODE_PROGRAM = process.platform === 'win32' ? 'node.exe' : 'node'

/** Gives the program that the bare name `node` starts under a `PATH`, by its real path; nothing behind a relative folder (an empty one is the present folder), which another process looks up from where it stands. @example firstNodeOn('/node/bin:/usr/bin') // => '/node/bin/node' */
function firstNodeOn(pathText: string): string | undefined {
  for (const folder of pathText.split(delimiter)) {
    if (!isAbsolute(folder)) return undefined
    const program = realPathOf(join(folder, NODE_PROGRAM))
    if (program !== undefined) return program
  }
  return undefined
}

/**
 * Builds the `PATH` of a process that runs the project's own code: the host's, with the folder of the Node that Codebook starts it with in front where the bare name `node` would start another one.
 *
 * Why it exists: what the project starts by the bare name `node` (Turbopack for PostCSS and for loaders, a package's build script) has to be the Node that runs the project, also where `codebook.nodeExecutable` names one that is not on the `PATH`, or an older `node` stands there first.
 * Called for the builds of a library and of a project's extension, and by {@link withNodeFirst}.
 * @param nodeExecutable - The external Node's path, if resolved.
 * @param hostPath - The host's `PATH`.
 * @returns The `PATH` text; the host's own where its first `node` is that Node already, so that no other program is found elsewhere than before.
 * @example
 * pathWithNodeFirst('/node/bin/node', '/usr/bin') // => '/node/bin:/usr/bin'
 */
export function pathWithNodeFirst(
  nodeExecutable: string | undefined,
  hostPath: string,
): string {
  if (nodeExecutable === undefined) return hostPath
  if (firstNodeOn(hostPath) === (realPathOf(nodeExecutable) ?? nodeExecutable))
    return hostPath
  const nodeFolder = dirname(nodeExecutable)
  return hostPath === '' ? nodeFolder : `${nodeFolder}${delimiter}${hostPath}`
}

/**
 * Gives an environment in whose `PATH` the bare name `node` starts the Node that runs the process; every other variable stays as it is.
 * Called at each start of a project's server, test or configuration with the external Node. Windows writes the variable's name in any letter case, `Path` most of the time.
 * @example withNodeFirst({ PATH: '/usr/bin', HOME: '/home/a' }, '/node/bin/node') // => { PATH: '/node/bin:/usr/bin', HOME: '/home/a' }
 */
export function withNodeFirst(
  environment: NodeJS.ProcessEnv,
  nodeExecutable: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const name =
    (platform === 'win32' &&
      Object.keys(environment).find((key) => key.toUpperCase() === 'PATH')) ||
    'PATH'
  return {
    ...environment,
    [name]: pathWithNodeFirst(nodeExecutable, environment[name] ?? ''),
  }
}
