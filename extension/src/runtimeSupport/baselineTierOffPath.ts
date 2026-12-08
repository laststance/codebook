import { join } from 'node:path'

/**
 * The path of Codebook's compiled baseline switch (`src/runtimeSupport/baselineTierOff.ts`), the preload a node or tsx launch requires before every other module, resolved beside this module; `--require` takes a path, not a URL. The switch erases its own trace once it has set its flag: the path is gone from `process.execArgv`, its module from `require.cache` and its resolutions from `Module._pathCache` before the application's code runs. The process's command line keeps the path, so the launch's output capture masks it (`launchNodeServer`).
 *
 * Why this module sits beside the preload: it is then in the same folder as the preload in both layouts, `dist/runtimeSupport/baselineTierOffPath.js` beside `dist/runtimeSupport/baselineTierOff.js` in the compiled tree, and `dist/extension.js` once the package bundles every module into one file and ships the preload as its own `dist/baselineTierOff.js`. Read by {@link launchCommandOf}.
 *
 * @example
 * ```ts
 * spawn(node, ['--inspect-brk=127.0.0.1:0', '--require', BASELINE_TIER_OFF_PRELOAD, entry])
 * ```
 */
export const BASELINE_TIER_OFF_PRELOAD = join(__dirname, 'baselineTierOff.js')
