import { realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import {
  EXTENSION_BUILD_SCRIPT_NAMES_LIMIT,
  MIN_NODE_MAJOR_VERSION,
} from '../constants'
import type { StudyError } from '../errors'

import { libraryBuildPath } from './assertLibraryRouteSupported'
import { buildProcessEnvironment } from './buildProcessEnvironment'
import type { BuildSpawnRequest } from './buildProcessTypes'
import { createExtensionBuildError } from './createExtensionBuildError'
import type {
  ProjectBuildInput,
  ProjectBuildResult,
} from './extensionBuildTypes'
import { isInsideFolder } from './isInsideFolder'
import { readScriptPackage } from './readScriptPackage'
import { runExtensionBuild } from './runExtensionBuild'

/** Words the refusal of a script that package.json does not declare, with the scripts it does. */
function scriptMissing(
  script: string,
  scripts: Readonly<Record<string, string>>,
): StudyError {
  const names = Object.keys(scripts)
  const listed = names.slice(0, EXTENSION_BUILD_SCRIPT_NAMES_LIMIT)
  const known =
    names.length === 0
      ? 'extensionRoot has no package.json with scripts'
      : `its scripts are ${listed.join(', ')}${names.length > listed.length ? ` and ${names.length - listed.length} more` : ''}`
  return createExtensionBuildError(
    'EXTENSION_BUILD_UNSUPPORTED',
    'script-missing',
    `The package.json of extensionRoot declares no script "${script}"; ${known}.`,
    { script, scripts: listed },
  )
}

/** The scripts one build runs, as a package manager runs them: `pre<script>` and `post<script>` stand around it when the project declares them. */
function scriptSequence(
  script: string,
  scripts: Readonly<Record<string, string>>,
): string[] {
  return [`pre${script}`, script, `post${script}`].filter(
    (name) => name === script || scripts[name] !== undefined,
  )
}

/** The external Node's executable, once its version is known to have `--run`; throws the `node-version` refusal otherwise. */
function requireBuildNode({ node }: ProjectBuildInput): string {
  const nodeMajor = Number(node?.version.split('.')[0])
  if (node !== undefined && nodeMajor >= MIN_NODE_MAJOR_VERSION)
    return node.executable
  const nodeVersion = node?.version ?? 'none'
  throw createExtensionBuildError(
    'EXTENSION_BUILD_UNSUPPORTED',
    'node-version',
    `The build script needs an external Node ${MIN_NODE_MAJOR_VERSION} or later; it is ${nodeVersion}.`,
    { nodeVersion },
  )
}

/**
 * Checks what can be known before the build script starts and gives the processes to run.
 * Each script runs through Node's own `--run`, which puts the project's `node_modules/.bin` on the PATH, so it works for a project of any package manager without starting one; it gets the variables a package manager would set, since a manifest often takes its version from them.
 * @throws `StudyError` `EXTENSION_BUILD_UNSUPPORTED` with reason `node-version` or `script-missing`; nothing started.
 */
async function buildProcessesOf(
  input: ProjectBuildInput,
  script: string,
): Promise<Omit<BuildSpawnRequest, 'onOutput'>[]> {
  const executable = requireBuildNode(input)
  const { scripts, variables } = await readScriptPackage(input.projectRoot)
  if (!Object.hasOwn(scripts, script)) throw scriptMissing(script, scripts)
  const environmentOf = (name: string): NodeJS.ProcessEnv =>
    buildProcessEnvironment(process.env, {
      ...variables,
      npm_command: 'run-script',
      npm_lifecycle_event: name,
      npm_lifecycle_script: scripts[name] ?? '',
      npm_node_execpath: executable,
      NODE: executable,
      INIT_CWD: input.projectRoot,
      PATH: libraryBuildPath(executable, process.env.PATH ?? ''),
    })
  return scriptSequence(script, scripts).map((name) => ({
    executable,
    arguments: [
      '--run',
      name,
      ...(name === script && input.build.arguments?.length
        ? ['--', ...input.build.arguments]
        : []),
    ],
    cwd: input.projectRoot,
    environment: environmentOf(name),
  }))
}

/**
 * Resolves the declared folder to the one Chrome loads.
 * @throws `StudyError` `EXTENSION_BUILD_FAILED` `no-output` when the folder is not there or holds no manifest.json.
 */
async function findLoadRoot(input: ProjectBuildInput): Promise<string> {
  const { folder, script } = input.build
  const loadRoot = await realpath(resolve(input.projectRoot, folder)).catch(
    () => undefined,
  )
  const isBuilt =
    loadRoot !== undefined &&
    (await stat(join(loadRoot, 'manifest.json')).then(
      (entry) => entry.isFile(),
      () => false,
    ))
  if (!isBuilt)
    throw createExtensionBuildError(
      'EXTENSION_BUILD_FAILED',
      'no-output',
      script === undefined
        ? `${folder} holds no manifest.json. Build the project first, or name the build script in build.script.`
        : `The script ${script} finished, and ${folder} holds no manifest.json. Name the folder the build writes, relative to extensionRoot.`,
      { folder },
    )
  return loadRoot
}

/**
 * Builds an extension with a script of the project's own package.json, whatever bundler it starts, and gives the folder it wrote; without a script, the folder is taken as the last build left it.
 *
 * Refuses before any process what can be known by then, and builds through {@link runExtensionBuild}, which compares the repository's tracked files on every way the build ends.
 * Called by the `extensionSource` boundary of a `project-build` run. The build runs in the project's own folder, because the maps name the sources relative to where the build wrote them.
 *
 * @param input - Roots, the declared build, the external Node, the cancellation and optional injected clock and spawner.
 * @returns
 * - `built` with the folder's real path and the duration (0 without a script)
 * - `cancelled` when the signal ended the build and the tracked files are verified unchanged
 * @throws `StudyError` `EXTENSION_BUILD_UNSUPPORTED` with reason `folder-outside-repository`, `node-version` or `script-missing` (nothing started), or `EXTENSION_BUILD_FAILED` with reason `tracked-file-changed`, `tracked-files-unverified`, `timeout`, `build-error` or `no-output`.
 * @example
 * await buildProjectExtension({ repositoryRoot: '/repo', projectRoot: '/repo/ext', build: { folder: 'dist', script: 'build', arguments: ['--sourcemap'] }, node, signal })
 * // => { kind: 'built', loadRoot: '/repo/ext/dist', durationMs: 2310 }
 */
export async function buildProjectExtension(
  input: ProjectBuildInput,
): Promise<ProjectBuildResult> {
  const { repositoryRoot, projectRoot, build } = input
  const isInRepository = (path: string): boolean =>
    path === repositoryRoot || isInsideFolder(repositoryRoot, path)
  const outside = createExtensionBuildError(
    'EXTENSION_BUILD_UNSUPPORTED',
    'folder-outside-repository',
    'configuration.build.folder must stay inside the repository.',
    { folder: build.folder },
  )
  if (!isInRepository(resolve(projectRoot, build.folder))) throw outside
  let durationMs = 0
  if (build.script !== undefined) {
    const run = await runExtensionBuild({
      repositoryRoot,
      comparedFolder: repositoryRoot,
      processes: await buildProcessesOf(input, build.script),
      name: `The build script ${build.script}`,
      details: { script: build.script, nodeVersion: input.node?.version },
      signal: input.signal,
      clock: input.clock,
      spawner: input.spawner,
    })
    if (run.kind === 'cancelled') return run
    if (run.end.exit?.code !== 0)
      throw createExtensionBuildError(
        'EXTENSION_BUILD_FAILED',
        'build-error',
        `The build script ${build.script} ended with an error. Last output lines:\n${run.end.outputLines.join('\n')}`,
        {
          script: build.script,
          nodeVersion: input.node?.version,
          exitCode: run.end.exit?.code ?? null,
          signal: run.end.exit?.signal ?? null,
        },
      )
    durationMs = run.durationMs
  }
  const loadRoot = await findLoadRoot(input)
  // The build may have made the folder a link that leaves the repository.
  if (!isInRepository(loadRoot)) throw outside
  return { kind: 'built', loadRoot, durationMs }
}
