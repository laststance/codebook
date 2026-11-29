// Shared by the Bun test bootstrap (`../bunTestBootstrap.ts`), which runs inside the learner's `bun test`, and the node-test run that launches it and releases its hold through the debugger. It imports nothing.

/** The environment variable an `adapter: "bun-test"` launch names its hold token in. The bootstrap reads it once and removes it from `process.env`, so the test's code and a child started through `node:child_process` no longer see it; `Bun.spawn` or `Bun.spawnSync` without `env`, and a global `Worker`, still do, since Bun hands them the environment it started with (Bun 1.4.5). */
export const BUN_TEST_HOLD_TOKEN_VARIABLE = 'CODEBOOK_BUN_TEST_HOLD'

/** What the bootstrap keeps one run's hold as: whether the test reached it, and the release the debugger calls. */
export type BunTestHold = {
  reached: boolean
  release: () => void
}

/**
 * Names the global the Bun test bootstrap keeps one run's hold under.
 *
 * Why it exists: the hold lives in the test process's global object, where the test's own code runs too; a name made of the run's random token cannot be one the test sets or clears by accident.
 * Called by the bootstrap when it installs the hold, and by {@link bunTestHoldReachedExpression} and {@link bunTestHoldReleaseExpression}, which the run evaluates through the debugger.
 * @param token - The run's hold token (32 lowercase hexadecimal digits).
 * @returns The global's property name.
 * @example bunTestHoldGlobalName('0f3c9a1e2b4d4c6e8a0b1c2d3e4f5a6b') // => '__codebookBunTestHold_0f3c9a1e2b4d4c6e8a0b1c2d3e4f5a6b'
 */
export function bunTestHoldGlobalName(token: string): string {
  return `__codebookBunTestHold_${token}`
}

/**
 * The expression a run evaluates in the test process to learn whether its Bun test reached the hold: the preload's `beforeAll` marks it reached once the test file has loaded and before the first test runs.
 * Called by the node-test run while it waits for the hold, before it arms the first declared stop.
 * @param token - The run's hold token.
 * @returns An expression that evaluates to `true` once the hold is reached, `false` before (also while the bootstrap has not installed it yet).
 * @example bunTestHoldReachedExpression('0f3c…') // => 'globalThis["__codebookBunTestHold_0f3c…"]?.reached === true'
 */
export function bunTestHoldReachedExpression(token: string): string {
  return `globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]?.reached === true`
}

/**
 * The expression a run evaluates in the test process to release its Bun test's hold, once the first declared stop is armed.
 * Called by the node-test run after the first stop verified.
 * @param token - The run's hold token.
 * @returns An expression that releases the hold and evaluates to `true`, or to `false` when the process holds no such hold.
 * @example bunTestHoldReleaseExpression('0f3c…') // => '(() => { const hold = globalThis["__codebookBunTestHold_0f3c…"]; … })()'
 */
export function bunTestHoldReleaseExpression(token: string): string {
  return `(() => { const hold = globalThis[${JSON.stringify(bunTestHoldGlobalName(token))}]; if (hold === undefined) return false; hold.release(); return true })()`
}
