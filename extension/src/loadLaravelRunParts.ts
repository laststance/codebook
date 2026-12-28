import type { LaravelRunParts } from './configuredBrowserRun/laravelRunParts'
import type { createLaravelRunParts } from './createLaravelRunParts'
import { loadPhpTestRunParts } from './phpTestRunParts'
import type { VscodeRustLldbDebugger } from './vscodeRustLldbDebugger'

/** What the editor window gives to the run of a Laravel page; PHP's debugger and its reader of values are loaded here. */
type LaravelRunWindow = Omit<
  Parameters<typeof createLaravelRunParts>[0],
  'debuggerParts' | 'readCodeLines'
> & {
  /** The window's access to its debug sessions. */
  adapterHost: ConstructorParameters<typeof VscodeRustLldbDebugger>[0]
}

/**
 * Loads PHP's debugger for the requests of a page and makes Laravel's side of one run.
 *
 * Why it exists: as for {@link loadPhpTestRunParts}, `createEnvironment` loads them only once a chat starts such a run, and a run of another adapter loads nothing of PHP.
 * Called by `createEnvironment` for each run with `adapter: "laravel-dev"`.
 * @param window - What the window gives ({@link LaravelRunWindow}).
 * @returns The parts, for the run's `laravel` option.
 * @example new ConfiguredBrowserRun({ ...options, laravel: await loadLaravelRunParts({ adapterHost, confirmRun, runClock }) })
 */
export async function loadLaravelRunParts({
  adapterHost,
  ...window
}: LaravelRunWindow): Promise<LaravelRunParts> {
  const [
    { createLaravelRunParts },
    { PhpRequestDebugServer },
    { VscodeRustLldbDebugger },
    { createReader, readCodeLines, readStop },
  ] = await Promise.all([
    import('./createLaravelRunParts.js'),
    import('./phpRequestDebugServer.js'),
    import('./vscodeRustLldbDebugger.js'),
    loadPhpTestRunParts(),
  ])
  return createLaravelRunParts({
    ...window,
    readCodeLines,
    debuggerParts: {
      debugger: new VscodeRustLldbDebugger(adapterHost),
      createDebugger: (target) => new PhpRequestDebugServer(target),
      createReader,
      readStop,
    },
  })
}
