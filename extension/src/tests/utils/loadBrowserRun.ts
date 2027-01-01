import { resolve } from 'node:path'

import type * as ConfiguredBrowserRunModule from '../../configuredBrowserRun'

import { loadModule } from './loadModule'

/** The compiled files of `configuredBrowserRun/` that the run loads. */
const PARTS = [
  'laravelRun',
  'laravelRunHost',
  'pagePauses',
  'pagePausesHost',
  'pageResumes',
  'pageResumesHost',
  'pauseBinding',
  'pauseBindingHost',
  'phpStopsHost',
  'runtimePauses',
  'runtimePausesHost',
  'stopBinding',
  'stopBindingHost',
]

/**
 * Loads the compiled browser run together with the parts cut out of it, so that a stand-in reaches the parts too.
 *
 * Why: a part names a sibling from its own folder (`../ownedRepositoryBreakpoint`), and outside the run's context it would load the real one, which needs an editor. Called by every test that drives a {@link ConfiguredBrowserRun} without an editor.
 *
 * @param dependencies - Stand-ins by the name the run requires them under (`./ownedRepositoryBreakpoint`).
 * @param globals - Extra globals of the run's context, as in {@link loadModule}.
 * @param sameContext - Further compiled files that run in the run's context, as in {@link loadModule}.
 * @returns The module's exports.
 * @example const { ConfiguredBrowserRun } = await loadBrowserRun({ vscode: {} })
 */
export function loadBrowserRun(
  dependencies: Record<string, unknown>,
  globals: Record<string, unknown> = {},
  sameContext: Record<string, string> = {},
): Promise<typeof ConfiguredBrowserRunModule> {
  const source = resolve(__dirname, '../..')
  const namedFromTheParts = Object.entries(dependencies)
    .filter(([name]) => name.startsWith('./'))
    .map(([name, standIn]) => [`.${name}`, standIn])
  return loadModule<typeof ConfiguredBrowserRunModule>(
    resolve(source, 'configuredBrowserRun.js'),
    { ...dependencies, ...Object.fromEntries(namedFromTheParts) },
    globals,
    {
      ...sameContext,
      ...Object.fromEntries(
        PARTS.map((part) => [
          `./configuredBrowserRun/${part}`,
          resolve(source, `configuredBrowserRun/${part}.js`),
        ]),
      ),
    },
  )
}
