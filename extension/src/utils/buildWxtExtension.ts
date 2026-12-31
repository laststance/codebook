import { readdir, realpath, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { assertWxtBuildSupported } from './assertWxtBuildSupported'
import { buildProcessEnvironment } from './buildProcessEnvironment'
import { createExtensionBuildError } from './createExtensionBuildError'
import type { WxtBuildInput, WxtBuildResult } from './extensionBuildTypes'
import { pathWithNodeFirst } from './pathWithNodeFirst'
import { readScriptPackage } from './readScriptPackage'
import { readWxtBuildResultFile } from './readWxtBuildResultFile'
import { runExtensionBuild } from './runExtensionBuild'
import { WXT_BUILD_SCRIPT } from './wxtBuildScript'

/**
 * Finds the folder of WXT's output that Chrome loads: the one that holds a manifest.json. WXT names it after the browser, the manifest version and the mode, and its lines differ in when the mode is part of the name.
 * @returns The folder; `undefined` when none of them holds a manifest.
 */
async function findBuiltFolder(outDir: string): Promise<string | undefined> {
  for (const name of (await readdir(outDir).catch(() => [])).sort()) {
    const isBuilt = await stat(join(outDir, name, 'manifest.json')).then(
      (entry) => entry.isFile(),
      () => false,
    )
    if (isBuilt) return join(outDir, name)
  }
  return undefined
}

/**
 * Builds a WXT project with the project's own WXT `build()` and source maps into the run's private folder, so the build can be loaded as an unpacked extension.
 *
 * Refuses before any process when the project cannot be built, then builds through {@link runExtensionBuild}, which compares the tracked files on every way the build ends.
 * Called by the `extensionSource` boundary of a `wxt-build` run.
 *
 * @param input - Roots, the private folder, the external Node, the cancellation and optional injected clock and spawner.
 * @returns
 * - `built` with the load root (the folder below `<private folder>/wxt-build` that holds the manifest), the WXT version and the duration
 * - `cancelled` when the signal ended the build and the tracked files are verified unchanged
 * @throws `StudyError` `EXTENSION_BUILD_UNSUPPORTED` before any process (see {@link assertWxtBuildSupported}), or `EXTENSION_BUILD_FAILED` with reason `tracked-file-changed`, `tracked-files-unverified`, `timeout`, `build-error` or `no-output`.
 * @example
 * const result = await buildWxtExtension({ repositoryRoot: '/repo', projectRoot: '/repo/ext', privateFolder: '/tmp/run', node, signal })
 * // => { kind: 'built', loadRoot: '/tmp/run/wxt-build/chrome-mv3-dev', wxtVersion: '0.21.4', durationMs: 8123 }
 */
export async function buildWxtExtension(
  input: WxtBuildInput,
): Promise<WxtBuildResult> {
  const wxtVersion = await assertWxtBuildSupported(input)
  // Vite writes each map's `sources` relative to the output folder string it is given, and the map reader works on real paths: a folder reached through a link (/tmp on macOS) would make every relative source resolve elsewhere.
  const privateFolder = await realpath(input.privateFolder).catch(
    () => input.privateFolder,
  )
  const outDir = join(privateFolder, 'wxt-build')
  const resultFile = join(privateFolder, 'wxt-build-result.json')
  await rm(resultFile, { force: true })
  const { variables } = await readScriptPackage(input.projectRoot)
  const run = await runExtensionBuild({
    repositoryRoot: input.repositoryRoot,
    comparedFolder: input.projectRoot,
    processes: [
      {
        executable: input.node?.executable ?? '',
        arguments: [
          '--input-type=module',
          '--eval',
          WXT_BUILD_SCRIPT,
          input.projectRoot,
          outDir,
          resultFile,
        ],
        cwd: input.projectRoot,
        // The project's config runs here, and it may read what `npm run build` would tell it.
        environment: buildProcessEnvironment(process.env, {
          ...variables,
          PATH: pathWithNodeFirst(
            input.node?.executable,
            process.env.PATH ?? '',
          ),
        }),
      },
    ],
    name: 'The WXT build',
    details: { wxtVersion, nodeVersion: input.node?.version },
    signal: input.signal,
    clock: input.clock,
    spawner: input.spawner,
  })
  if (run.kind === 'cancelled') return run
  const { end, durationMs } = run
  const result = await readWxtBuildResultFile(resultFile)
  if (!result?.ok)
    throw createExtensionBuildError(
      'EXTENSION_BUILD_FAILED',
      'build-error',
      `WXT ended with an error. Last output lines:\n${end.outputLines.join('\n')}`,
      {
        wxtVersion,
        nodeVersion: input.node?.version,
        exitCode: end.exit?.code ?? null,
        signal: end.exit?.signal ?? null,
      },
    )
  const loadRoot = await findBuiltFolder(outDir)
  if (loadRoot === undefined)
    throw createExtensionBuildError(
      'EXTENSION_BUILD_FAILED',
      'no-output',
      `WXT ${result.wxtVersion} finished without a folder that holds a manifest.json in its output.`,
      { wxtVersion: result.wxtVersion },
    )
  return { kind: 'built', loadRoot, wxtVersion, durationMs }
}
