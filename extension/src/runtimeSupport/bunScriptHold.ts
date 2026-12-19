// Shared by the Bun script bootstrap (`../bunScriptBootstrap.mts`), which runs inside the learner's Bun before `<entry>`, and the node-script run / debugger that launches it, confirms the hold and releases it. It imports nothing.

/** The environment variable a `loader: "bun"` `node-script` launch passes its per-run hold token in. The bootstrap reads and deletes it from `process.env` before opening the inspector. */
export const BUN_SCRIPT_HOLD_TOKEN_VARIABLE = 'CODEBOOK_BUN_SCRIPT_HOLD'

/** Private environment variable carrying the extension host's PID so only the direct launched Bun process activates the script bootstrap (never children spawned by main, Web Workers, or worker_threads). */
export const BUN_SCRIPT_PARENT_PID_VARIABLE = 'CODEBOOK_BUN_SCRIPT_PARENT_PID'

/** The bundled file name of the Bun script ESM preload (`dist/bunScriptBootstrap.mjs`), matched by `forgetOwnPreloadEntries` and `skipFiles`. */
export const BUN_SCRIPT_BOOTSTRAP_FILE_NAME = 'bunScriptBootstrap.mjs'

/** Bounded watchdog in milliseconds so an orphaned Bun script hold exits instead of living forever if the editor dies before attaching or recording ownership. */
export const BUN_SCRIPT_HOLD_WATCHDOG_MS = 120_000

/** Strict pattern for a per-run Bun script hold token: exactly 32 lowercase hexadecimal characters. */
const BUN_SCRIPT_HOLD_TOKEN_PATTERN = /^[0-9a-f]{32}$/

/** What the Bun script bootstrap keeps on `globalThis` under the per-run global name: whether the preload reached its top-level hold and the single-use release function. */
export type BunScriptHold = {
  reached: boolean
  release: () => boolean
}

/**
 * Checks whether a value is a valid 32-lowercase-hex per-run Bun script hold token.
 * Called by `bunScriptBootstrap.mts` before installing the hold and by `launchNodeServer` before spawning.
 *
 * @param value - Candidate token string.
 * @returns `true` only for exactly 32 lowercase hex digits.
 * @example
 * ```ts
 * isBunScriptHoldToken('0123456789abcdef0123456789abcdef') // => true
 * isBunScriptHoldToken('short') // => false
 * ```
 */
export function isBunScriptHoldToken(value: unknown): value is string {
  return typeof value === 'string' && BUN_SCRIPT_HOLD_TOKEN_PATTERN.test(value)
}

/**
 * Names the non-enumerable `globalThis` property holding one Bun script run's pre-entry hold.
 * Called by `bunScriptBootstrap.mts` and by {@link bunScriptHoldReachedExpression} / {@link bunScriptHoldReleaseExpression}.
 *
 * @param token - 32-lowercase-hex per-run hold token.
 * @returns Unique global property name.
 * @example
 * ```ts
 * bunScriptHoldGlobalName('0123456789abcdef0123456789abcdef')
 * // => '__codebookBunScriptHold_0123456789abcdef0123456789abcdef'
 * ```
 */
export function bunScriptHoldGlobalName(token: string): string {
  return `__codebookBunScriptHold_${token}`
}

/**
 * Builds the debugger evaluation expression that checks whether the Bun script bootstrap reached its pre-entry hold.
 * Called by the debugger while waiting for the hold after attaching.
 *
 * @param token - 32-lowercase-hex per-run hold token.
 * @returns Expression evaluating to `true` once held, `false` otherwise.
 * @example
 * ```ts
 * bunScriptHoldReachedExpression('0123456789abcdef0123456789abcdef')
 * ```
 */
export function bunScriptHoldReachedExpression(token: string): string {
  const globalKey = JSON.stringify(bunScriptHoldGlobalName(token))
  return `(() => { if (!Object.hasOwn(globalThis, ${globalKey})) return false; const hold = globalThis[${globalKey}]; return hold !== null && typeof hold === 'object' && Object.getPrototypeOf(hold) === null && Object.hasOwn(hold, 'reached') && hold.reached === true })()`
}

/**
 * Builds the debugger evaluation expression that atomically verifies `process.cwd()` matches the verified package root, calls the single-use `release()`, and deletes the hold global.
 * Why atomic: checking `process.cwd()` in the same evaluation prevents an earlier `bunfig.toml` preload timer from changing the working directory between check and release.
 * Called by the debugger once temporary CDP `0:0` gate breakpoints are installed.
 *
 * @param token - 32-lowercase-hex per-run hold token.
 * @param expectedWorkingFolder - Canonical real path of `packageRoot` confirmed at attach; when omitted (in isolated preload tests), skips cwd comparison.
 * @returns Expression evaluating to:
 * - `true` when the single-use hold released;
 * - `false` when no active hold exists;
 * - current `process.cwd()` string when it differs from `expectedWorkingFolder` (without releasing).
 * @example
 * ```ts
 * bunScriptHoldReleaseExpression('0123456789abcdef0123456789abcdef', '/repo/app')
 * ```
 */
export function bunScriptHoldReleaseExpression(
  token: string,
  expectedWorkingFolder?: string,
): string {
  const globalKey = JSON.stringify(bunScriptHoldGlobalName(token))
  const folderCheck =
    expectedWorkingFolder === undefined
      ? ''
      : ` const cwd = process.cwd(); if (cwd !== ${JSON.stringify(expectedWorkingFolder)}) return cwd;`
  return `(() => { if (!Object.hasOwn(globalThis, ${globalKey})) return false; const hold = globalThis[${globalKey}]; if (hold === null || typeof hold !== 'object' || Object.getPrototypeOf(hold) !== null || !Object.hasOwn(hold, 'release') || typeof hold.release !== 'function') return false;${folderCheck} const released = hold.release() === true; Reflect.deleteProperty(globalThis, ${globalKey}); return released })()`
}
