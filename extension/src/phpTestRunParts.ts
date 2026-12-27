import type { PhpTestRunParts } from './ownedPhpTestRun'

/**
 * Loads what the debugger and the reader of values bring to a `php-test` run: {@link PhpDebugServer}, {@link PhpValueReader}, and how a line and a stop are read.
 *
 * Why it exists: `createEnvironment` loads them only once a chat starts such a run; environment unit tests run in plain Node.
 * Called by `createEnvironment` for each run.
 * @returns The four parts of {@link OwnedPhpTestRun} that have a stand-in in its tests.
 * @example new OwnedPhpTestRun({ ...input, ...(await loadPhpTestRunParts()) })
 */
export async function loadPhpTestRunParts(): Promise<PhpTestRunParts> {
  const [
    { PhpDebugServer },
    { PhpValueReader },
    { readPhpCodeLines },
    { readPhpStop },
  ] = await Promise.all([
    import('./phpDebugServer.js'),
    import('./phpValueReader.js'),
    import('./utils/readPhpCodeLines.js'),
    import('./utils/readPhpStop.js'),
  ])
  return {
    createDebugger: (target) => new PhpDebugServer(target),
    createReader: (evaluator, options) =>
      new PhpValueReader(evaluator, options),
    readCodeLines: readPhpCodeLines,
    readStop: readPhpStop,
  }
}
