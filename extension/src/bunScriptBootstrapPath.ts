import { join } from 'node:path'

/**
 * The compiled ESM bootstrap a `loader: "bun"` `node-script` launch preloads into the learner's Bun (`src/bunScriptBootstrap.mts` -> `dist/bunScriptBootstrap.mjs`), resolved beside this module.
 *
 * Why this module sits at the top of `src`: it resolves into the same `dist/` folder in both layouts (`dist/bunScriptBootstrapPath.js` beside `dist/bunScriptBootstrap.mjs` in development, and `dist/extension.js` beside `dist/bunScriptBootstrap.mjs` in the packaged VSIX). Read by `nodeScriptRunDependencies` (when script bootstrap is selected), `vscodeNodeServerDebugger` (`skipFiles`), and `ownedNodeScriptRun` (masking).
 *
 * @example
 * ```ts
 * spawn(bun.executable, ['--no-install', '--preload', BUN_SCRIPT_BOOTSTRAP, entry, ...args])
 * ```
 */
export const BUN_SCRIPT_BOOTSTRAP = join(__dirname, 'bunScriptBootstrap.mjs')
