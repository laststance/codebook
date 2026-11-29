import { join } from 'node:path'

/**
 * The compiled bootstrap an `adapter: "bun-test"` launch preloads into the learner's `bun test` (`src/bunTestBootstrap.ts`), resolved beside this module.
 *
 * Why this module sits at the top of `src`: it is then in the same folder as the bootstrap in both layouts, `dist/bunTestBootstrapPath.js` beside `dist/bunTestBootstrap.js` in the compiled tree, and `dist/extension.js` once the package bundles every module into one file and ships the bootstrap as its own `dist/bunTestBootstrap.js`. A path computed from a module in `src/utils` would leave `dist` in the bundle. Read by `prepareBunTestLaunch` for the launch's `--preload`, and by {@link bunTestAttachOptions} for the debugger's `skipFiles`.
 *
 * @example
 * ```ts
 * spawn(bun.executable, ['test', '--no-install', '--preload', BUN_TEST_BOOTSTRAP, …])
 * ```
 */
export const BUN_TEST_BOOTSTRAP = join(__dirname, 'bunTestBootstrap.js')
