// Preloaded as ESM by Bun for a `loader: "bun"` `node-script` run (`bun --no-install --preload <this file> <entry> [args...]`, launched by `launchNodeServer`).
// Zero extension or third-party imports: Bun loads this bundle directly into the learner's script process before `<entry>` is parsed. Uses explicit `.mts` -> `.mjs` ESM output so top-level `await` holds `<entry>` unparsed while `node:inspector` services debugger attachment, hold verification, and temporary CDP gate installation.
import {
  claimLaunchedProcess,
  openInspectorAndWait,
} from './runtimeSupport/bunInspectorPreload.js'
import {
  BUN_SCRIPT_BOOTSTRAP_FILE_NAME,
  BUN_SCRIPT_HOLD_TOKEN_VARIABLE,
  BUN_SCRIPT_HOLD_WATCHDOG_MS,
  bunScriptHoldGlobalName,
  isBunScriptHoldToken,
  type BunScriptHold,
} from './runtimeSupport/bunScriptHold.js'

/** Environment marker naming the one process this bootstrap opened an inspector in; forked children inherit it and skip bootstrap setup. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_SCRIPT_INSPECTOR_PID'

/** Ref'd keep-alive interval period in ms so Bun keeps the event loop alive while awaiting the top-level hold promise. */
const KEEP_ALIVE_INTERVAL_MS = 60_000

/**
 * Reads and deletes the per-run hold token from `process.env` before opening the inspector, returning it only when it matches the strict 32-lowercase-hex format.
 * Called once at preload in the launched process.
 *
 * @returns Valid 32-hex hold token, or `undefined` when missing or malformed.
 */
function takeHoldToken(): string | undefined {
  const rawToken = process.env[BUN_SCRIPT_HOLD_TOKEN_VARIABLE]
  Reflect.deleteProperty(process.env, BUN_SCRIPT_HOLD_TOKEN_VARIABLE)
  return isBunScriptHoldToken(rawToken) ? rawToken : undefined
}

/**
 * Installs a single-use pre-entry hold on `globalThis` with a ref'd keep-alive timer and bounded watchdog, returning the promise awaited at module top level before Bun parses `<entry>`.
 * Called once at preload in the launched process after `openInspectorAndWait` returns.
 *
 * @param token - Validated 32-lowercase-hex per-run hold token.
 * @returns Promise resolved exactly once when the debugger invokes `hold.release()`.
 */
function installPreEntryHold(token: string): Promise<void> {
  const globalName = bunScriptHoldGlobalName(token)
  let resolveGate: (() => void) | undefined
  let didRelease = false
  const gate = new Promise<void>((resolve) => {
    resolveGate = resolve
  })
  // Bun exits an unsettled top-level await with zero active handles unless a ref'd handle holds the loop open until release.
  const keepAlive = setInterval(() => undefined, KEEP_ALIVE_INTERVAL_MS)
  // Bounded fallback so an orphaned process exits if the editor dies before attaching or persisting the orphan record.
  const watchdog = setTimeout(() => {
    if (didRelease) return
    didRelease = true
    clearInterval(keepAlive)
    Reflect.deleteProperty(globalThis, globalName)
    process.exit(1)
  }, BUN_SCRIPT_HOLD_WATCHDOG_MS)
  const hold: BunScriptHold = {
    reached: true,
    release: (): boolean => {
      if (didRelease) return false
      didRelease = true
      clearInterval(keepAlive)
      clearTimeout(watchdog)
      Reflect.deleteProperty(globalThis, globalName)
      resolveGate?.()
      return true
    },
  }
  Object.defineProperty(globalThis, globalName, {
    value: hold,
    enumerable: false,
    configurable: true,
  })
  return gate
}

// Only the launched script process claims ownership, strips the env token before opening the inspector, and holds before `<entry>` parses.
let preEntryGate: Promise<void> | undefined
if (claimLaunchedProcess(INSPECTOR_OWNER_ENV)) {
  const token = takeHoldToken()
  openInspectorAndWait(BUN_SCRIPT_BOOTSTRAP_FILE_NAME)
  if (token !== undefined) preEntryGate = installPreEntryHold(token)
}
if (preEntryGate !== undefined) await preEntryGate
