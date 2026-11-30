import { BUN_TEST_BOOTSTRAP } from '../bunTestBootstrapPath'

/** What an `adapter: "bun-test"` run adds to its `pwa-node` attach: the frames js-debug skips, and how it maps the source paths of Bun's inline source maps. */
type BunTestAttachOptions = {
  skipFiles: string[]
  sourceMapPathOverrides: Record<string, string>
}

/**
 * Builds the attach options of an `adapter: "bun-test"` run, as the Bun server route attaches, for the files it ran from.
 *
 * Why it exists: Bun's inline source maps name a file inside the folder `bun test` started in from that folder (`/src/lib.ts`), and any other file by its real absolute path. The first override maps the former into the working folder; the second keeps an absolute path of the repository as it is (`<root>/./…`), which the first would otherwise move below the working folder too: Cycle 0156 E1 runs 02 and 03 showed that only with it does a library file outside the working folder bind with hit ids. The test bootstrap's frames (its hold, and the callbacks of the test's timers it runs) are skipped as Node's internals are, so the Call Stack view greys them out and a step goes past them.
 * Called by `OwnedNodeTestRun` when it attaches the native debugger to a Bun test.
 * @param paths - The opened repository's real root and the real working folder of the run.
 * @param bootstrap - The test bootstrap the launch preloads ({@link BUN_TEST_BOOTSTRAP}).
 * @returns `skipFiles` (Node's internals and the bootstrap) and the two `sourceMapPathOverrides`.
 * @example
 * bunTestAttachOptions({ workspace: '/repo', workingFolder: '/repo/packages/app' })
 * // => { skipFiles: ['<node_internals>/**', '…/dist/bunTestBootstrap.js'], sourceMapPathOverrides: { '/*': '/repo/packages/app/*', '/repo/*': '/repo/./*' } }
 */
export function bunTestAttachOptions(
  paths: { workspace: string; workingFolder: string },
  bootstrap: string = BUN_TEST_BOOTSTRAP,
): BunTestAttachOptions {
  return {
    // Setting skipFiles replaces js-debug's default, so Node's internals are named again.
    skipFiles: ['<node_internals>/**', bootstrap],
    sourceMapPathOverrides: {
      '/*': `${paths.workingFolder}/*`,
      [`${paths.workspace}/*`]: `${paths.workspace}/./*`,
    },
  }
}
