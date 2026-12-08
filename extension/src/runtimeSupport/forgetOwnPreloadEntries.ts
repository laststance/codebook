// Shared by every preload Codebook hands the learner's runtime: the Bun bootstraps (`bunInspectorPreload.ts`) and the baseline switch of a node or tsx launch (`baselineTierOff.ts`).
// It runs inside the learner's process before the application's code, so it imports only Node's built-in modules.
import { basename } from 'node:path'

/** The execArgv flags that load a module before the entry; each takes the module as its next argument or after `=`. */
const PRELOAD_FLAGS = new Set(['--preload', '--require', '-r', '--import'])

/**
 * Removes a preload's own entries from `process.execArgv`, so the application's code never reads them and a child started from `process.execArgv` does not inherit them.
 *
 * Why it exists: a child inherits what `process.execArgv` holds. Bun 1.4.5 passes the parent's `--preload` to a forked child, which would open another inspector and wait for a debugger nobody answers. Node code that builds a child's `NODE_OPTIONS` from `process.execArgv` splits the baseline switch's path at a space in the extension's folder, and the child stops before its first line (Cycle 0168, Issue 423). `bun test` starts with an empty `execArgv` (Bun 1.4.5), so there it removes nothing.
 * When it runs: once, in the launched process, after the preload has done its work.
 * What calls it: {@link openInspectorAndWait} for the Bun bootstraps, and the baseline switch (`baselineTierOff.ts`) once it has set its flag.
 *
 * @param preloadFileName - The file name the preload runs as (`bunInspectorBootstrap.js`, `bunTestBootstrap.js`, `baselineTierOff.js`); only entries naming it are removed.
 * @example
 * ```ts
 * forgetOwnPreloadEntries('baselineTierOff.js') // execArgv ['--require', '/x/baselineTierOff.js', '--import', '/x/tsx.mjs'] becomes ['--import', '/x/tsx.mjs']
 * ```
 */
export function forgetOwnPreloadEntries(preloadFileName: string): void {
  const kept: string[] = []
  const argv = process.execArgv
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    const [flag, inlineValue] = arg.split(/=(.*)/s, 2)
    const isPreloadFlag = PRELOAD_FLAGS.has(flag!)
    // `--preload=<file>` form carries the module inline; the spaced form carries it in the next argument.
    const value = inlineValue ?? (isPreloadFlag ? argv[index + 1] : undefined)
    if (isPreloadFlag && value && basename(value) === preloadFileName) {
      if (inlineValue === undefined) index += 1
      continue
    }
    kept.push(arg)
  }
  argv.splice(0, argv.length, ...kept)
}
