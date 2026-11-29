// Shared by the two preloads Codebook hands the learner's Bun: the inspector bootstrap of a `loader: "bun"` server (`../bunInspectorBootstrap.ts`) and the test bootstrap of an `adapter: "bun-test"` test (`../bunTestBootstrap.ts`).
// It runs inside the learner's Bun before the server's entry or the test file, so it imports only Node's built-in modules.
import * as inspector from 'node:inspector'
import { basename } from 'node:path'

/** The execArgv flags that load a module before the entry; each takes the module as its next argument or after `=`. */
const PRELOAD_FLAGS = new Set(['--preload', '--require', '-r', '--import'])

/**
 * Removes a bootstrap's own preload entries from `process.execArgv`, so a default `child_process.fork()` does not hand the bootstrap on to a child.
 *
 * Why it exists: Bun 1.4.5 passes the parent's `--preload` to a forked child; the child would open another inspector and wait for a debugger nobody answers. `bun test` starts with an empty `execArgv` (Bun 1.4.5), so there it removes nothing.
 * When it runs: once, in the launched process, after the bootstrap has run.
 * What calls it: {@link openInspectorAndWait}.
 *
 * @param bootstrapFileName - The file name the bootstrap is bundled as (`bunInspectorBootstrap.js`, `bunTestBootstrap.js`); only entries naming it are removed.
 * @example
 * ```ts
 * forgetOwnPreloadEntries('bunInspectorBootstrap.js') // execArgv ['--preload', '/x/bunInspectorBootstrap.js'] becomes []
 * ```
 */
function forgetOwnPreloadEntries(bootstrapFileName: string): void {
  const kept: string[] = []
  const argv = process.execArgv
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    const [flag, inlineValue] = arg.split(/=(.*)/s, 2)
    const isPreloadFlag = PRELOAD_FLAGS.has(flag!)
    // `--preload=<file>` form carries the module inline; the spaced form carries it in the next argument.
    const value = inlineValue ?? (isPreloadFlag ? argv[index + 1] : undefined)
    if (isPreloadFlag && value && basename(value) === bootstrapFileName) {
      if (inlineValue === undefined) index += 1
      continue
    }
    kept.push(arg)
  }
  argv.splice(0, argv.length, ...kept)
}

/**
 * Tells whether this process is the one the run launched, and marks it as such for its children.
 * Why it exists: Bun hands the preload on to a forked child (Bun 1.4.5); a child that inherited the marker naming another pid is no process a debugger attaches to, so its bootstrap does nothing.
 * Called by each bootstrap once, at preload, before it opens an inspector.
 * @param ownerVariable - The environment variable this bootstrap marks its process with; each bootstrap has its own, so a test run's marker never stops a server's bootstrap, nor the other way round.
 * @returns `false` in a forked helper; `true` in the launched process, whose pid the marker then names.
 * @example claimLaunchedProcess('CODEBOOK_BUN_INSPECTOR_PID') // => true in the launched server
 */
export function claimLaunchedProcess(ownerVariable: string): boolean {
  // A marker naming another process means this is a child of the launched process: stay out of its way.
  const owner = process.env[ownerVariable]
  if (owner !== undefined && owner !== String(process.pid)) return false
  process.env[ownerVariable] = String(process.pid)
  return true
}

/**
 * Opens Bun's Node-compatible inspector on a free loopback port, announces it in Node's words and holds the program until the native JavaScript debugger attaches.
 *
 * Why it exists: Bun's own `--inspect` speaks the WebKit inspector protocol, which VS Code's JavaScript debugger does not; only `node:inspector`'s `open()` serves the Chrome DevTools Protocol endpoint the debugger attaches to (Cycle 0152 probes E1-M1 and M2, and Cycle 0156's probe of `bun test`).
 * When it runs: once, at preload, before Bun loads the server's entry or the test file, and only in the launched process ({@link claimLaunchedProcess}). The debugger's `Runtime.runIfWaitingForDebugger` releases the wait; Bun offers no paused entry like Node's `--inspect-brk`.
 * What reads it: the run reads the announcement with `readNodeInspectorEndpoint`; Bun prints the same line itself, and the reader accepts the repeat.
 *
 * @param bootstrapFileName - The file name the calling bootstrap is bundled as, whose own preload entries are forgotten first ({@link forgetOwnPreloadEntries}).
 * @example
 * ```ts
 * openInspectorAndWait('bunInspectorBootstrap.js')
 * // stderr: Debugger listening on ws://127.0.0.1:52817/0f3c…
 * ```
 */
export function openInspectorAndWait(bootstrapFileName: string): void {
  forgetOwnPreloadEntries(bootstrapFileName)
  inspector.open(0, '127.0.0.1', false)
  const url = inspector.url()
  // Without an endpoint there is nothing to announce: the run then times out waiting for the announcement and names that failure.
  if (url) process.stderr.write(`Debugger listening on ${url}\n`)
  inspector.waitForDebugger()
}
