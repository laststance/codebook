import { readdir, realpath } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { REPOSITORY_RUN_TIMEOUT_MS } from '../constants'
import type { ZeroBasedLine } from '../domainTypes'

import type { OwnTimeoutFact } from './ownTimeoutFact'
import { readRegularFileWithinLimit } from './readRegularFileWithinLimit'

/** A breakpoint that never pauses: its condition changes the paused function's variables and answers `false`. */
type OwnTimeoutPlace = {
  url: string
  lineNumber: ZeroBasedLine
  condition: string
}

/** How many bytes of Vitest's own files are read to find the function: Vitest 3 to 5 have at most 3 MB there. */
const VITEST_SCAN_LIMIT_BYTES = 33_554_432

/** The function of `@vitest/runner` that arms the timeout of every test and hook, by its declaration in Vitest 3.0 to 5.1. */
const VITEST_TIMEOUT_FUNCTION =
  /^(?:async )?function withTimeout\(fn, timeout, isHook\b/

/**
 * Runs in Vitest's `withTimeout(fn, timeout, isHook, …)` each time a test is registered: keeps the test's timeout, and gives Vitest the run's limit in its place. A hook keeps its own.
 * Two connections of the debugger can hold the breakpoint, one right after the other: the second one finds the same `fn` with the run's limit. The store stands on Vitest's own worker state, and nothing here calls a function, so a spy that the test file set sees nothing of it.
 */
const SWITCH_OFF_CONDITION = `(() => {
  const worker = globalThis.__vitest_worker__;
  if (isHook || !worker || typeof worker !== 'object') return false;
  const kept = worker.codebookOwnTimeouts ??= { last: undefined, all: [], count: 0 };
  if (kept.last === fn && timeout === ${REPOSITORY_RUN_TIMEOUT_MS}) return false;
  kept.last = fn;
  kept.all[kept.count++] = timeout;
  if (timeout > 0 && timeout < ${REPOSITORY_RUN_TIMEOUT_MS}) timeout = ${REPOSITORY_RUN_TIMEOUT_MS};
  return false;
})()`

/**
 * Tells, at a stop inside the cited test, what became of its own timeout: `off <ms>`, `on` when nothing changed it, `none` for a test without one, `unknown`, or `no worker` where Vitest keeps its state in another context.
 * Vitest 3.0 names no timeout on its test, so there the file's registrations tell it, when they all agree. Nothing here calls a function either.
 */
export const VITEST_OWN_TIMEOUT_EXPRESSION = `(() => {
  const worker = globalThis.__vitest_worker__;
  if (!worker || typeof worker !== 'object') return 'no worker';
  const kept = worker.codebookOwnTimeouts, count = kept ? kept.count : 0;
  let own = worker.current?.type === 'test' ? worker.current.timeout : undefined;
  let isKept = false, agree = count > 0;
  for (let i = 0; i < count; i++) {
    if (kept.all[i] === own) isKept = true;
    if (kept.all[i] !== kept.all[0]) agree = false;
  }
  if (typeof own !== 'number') {
    if (!agree) return 'unknown';
    own = kept.all[0];
    isKept = true;
  }
  if (!(own > 0 && own < ${REPOSITORY_RUN_TIMEOUT_MS})) return 'none';
  return isKept ? 'off ' + own : 'on';
})()`

/**
 * Reads the answer of {@link VITEST_OWN_TIMEOUT_EXPRESSION}, also as js-debug quotes it for a paused frame.
 * Called by {@link OwnedNodeTestRun} at a Vitest test's first stop.
 *
 * @param answer - What the evaluation gave.
 * @returns The fact; `undefined` for a test without a timeout of its own. An answer that says nothing certain reads as pauses that count.
 * @example vitestOwnTimeoutOf('off 300') // => { offMs: 300 }
 * @example vitestOwnTimeoutOf("'none'") // => undefined
 */
export function vitestOwnTimeoutOf(
  answer: unknown,
): OwnTimeoutFact | undefined {
  const text = String(answer).replace(/^["'`]|["'`]$/g, '')
  if (text === 'none') return undefined
  const offMs = Number(/^off (\d+(?:\.\d+)?)$/.exec(text)?.[1])
  return offMs > 0 ? { offMs } : { countsPauses: true }
}

/**
 * Lists the folders that can hold Vitest's runner: the program's own build, and the `@vitest/runner` it resolves (its own package up to Vitest 4).
 * Called by {@link findVitestOwnTimeoutPlace}.
 *
 * @param program - The real path of the run's `vitest.mjs`.
 * @returns The folders; one that does not exist is read as empty.
 * @example runnerFoldersOf('/repo/node_modules/vitest/vitest.mjs') // => ['/repo/node_modules/vitest/dist', '/repo/node_modules/vitest/dist/chunks', …]
 */
function runnerFoldersOf(program: string): string[] {
  const builds = [join(dirname(program), 'dist')]
  try {
    builds.push(dirname(createRequire(program).resolve('@vitest/runner')))
  } catch {
    // Vitest 5 holds its runner itself.
  }
  return builds.flatMap((build) => [build, join(build, 'chunks')])
}

/**
 * Finds the function by which the run's Vitest arms the timeout of a test, in the files Vitest loads it from.
 *
 * Why it exists: a test's own timeout is a constant inside Vitest, which no option raises (`--testTimeout` is only the default), and a timer that runs on while the learner reads at a stop fails a test that passes.
 * Called by {@link OwnedNodeTestRun} for a `vitest-node` run, before Vitest loads anything. It reads regular files alone and {@link VITEST_SCAN_LIMIT_BYTES} at most, so a pipe or a huge file there holds no run.
 *
 * @param program - The run's `vitest.mjs`.
 * @param signal - Ends the scan between two files: the attach budget and the run's cancellation.
 * @returns The place, or `undefined` when no file read declares the function as Vitest 3 to 5 do.
 * @throws The signal's reason once it aborted.
 * @example await findVitestOwnTimeoutPlace('/repo/node_modules/vitest/vitest.mjs', signal) // => { url: 'file:///repo/…/dist/chunks/run.zBhXlcZQ.js', lineNumber: 3333, condition: '…' }
 */
export async function findVitestOwnTimeoutPlace(
  program: string,
  signal: AbortSignal,
): Promise<OwnTimeoutPlace | undefined> {
  let leftBytes = VITEST_SCAN_LIMIT_BYTES
  for (const folder of runnerFoldersOf(await realpath(program))) {
    const names = await readdir(folder).catch((): string[] => [])
    for (const name of names.filter((each) => each.endsWith('.js'))) {
      signal.throwIfAborted()
      const file = join(folder, name)
      // A link, a pipe or a file past the limit is passed over: Vitest's package holds none.
      const bytes = await readRegularFileWithinLimit(file, leftBytes).catch(
        () => undefined,
      )
      leftBytes -= bytes?.length ?? 0
      const lines = bytes?.toString('utf8').split('\n') ?? []
      const declaration = lines.findIndex((line) =>
        VITEST_TIMEOUT_FUNCTION.test(line),
      )
      // The function's first statement, where its parameters are set and nothing read them yet.
      if (declaration >= 0)
        return {
          url: pathToFileURL(await realpath(file)).href,
          lineNumber: declaration + 1,
          condition: SWITCH_OFF_CONDITION,
        }
    }
  }
  return undefined
}
