// Preloaded as ESM by Bun for a `loader: "bun"` `node-script` run (`bun --no-install --preload <this file> <entry> [args...]`, launched by `launchNodeServer`).
// Pure static ESM imports of Node built-ins plus zero-import `bunScriptHold.js`: esbuild emits clean static `import` statements with zero CommonJS `__require` shims.
// Uses explicit `.mts` -> `.mjs` ESM output so top-level `await` holds `<entry>` unparsed while `node:inspector` serves CDP without blocking the watchdog timer.
import * as inspector from 'node:inspector'
import { basename } from 'node:path'
import { isMainThread } from 'node:worker_threads'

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
 * Claims bootstrap ownership for the launched main process and records its PID so forked children skip inspector/hold setup.
 *
 * @returns `true` in the launched main process, `false` in forked children.
 */
function claimScriptProcess(): boolean {
  const existingOwner = process.env[INSPECTOR_OWNER_ENV]
  if (existingOwner !== undefined && existingOwner !== String(process.pid))
    return false
  process.env[INSPECTOR_OWNER_ENV] = String(process.pid)
  return true
}

/** Removes this bootstrap's `--preload` entry from `process.execArgv` so learner code and forked children never see or re-run it. */
function stripBootstrapPreloadFromExecArgv(): void {
  const argv = process.execArgv
  const kept: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const entry = argv[index]!
    if (entry.startsWith('--preload=')) {
      if (
        basename(entry.slice('--preload='.length)) ===
        BUN_SCRIPT_BOOTSTRAP_FILE_NAME
      )
        continue
    } else if (
      entry === '--preload' &&
      argv[index + 1] !== undefined &&
      basename(argv[index + 1]!) === BUN_SCRIPT_BOOTSTRAP_FILE_NAME
    ) {
      index += 1
      continue
    }
    kept.push(entry)
  }
  argv.splice(0, argv.length, ...kept)
}

/**
 * Reads and deletes the per-run hold token from `process.env` unconditionally, returning it only when it matches the strict 32-lowercase-hex format.
 * Called once at preload before any ownership branch so children and Workers never observe the token either.
 *
 * @returns Valid 32-hex hold token, or `undefined` when missing or malformed.
 */
function takeHoldToken(): string | undefined {
  const rawToken = process.env[BUN_SCRIPT_HOLD_TOKEN_VARIABLE]
  Reflect.deleteProperty(process.env, BUN_SCRIPT_HOLD_TOKEN_VARIABLE)
  return isBunScriptHoldToken(rawToken) ? rawToken : undefined
}

/**
 * Installs a single-use pre-entry hold on `globalThis` with a ref'd keep-alive timer and an active watchdog timer, returning the promise awaited at module top level before Bun parses `<entry>`.
 * Because `inspector.open(0, '127.0.0.1', false)` is non-blocking (unlike `inspector.waitForDebugger()`), the watchdog stays live even if the editor dies before attaching.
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
  // Bounded fallback so an orphaned process exits if the editor dies before attaching, persisting the orphan record, or releasing the hold.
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

// Always strip the hold token from `process.env` immediately across every process and thread.
const token = takeHoldToken()
let preEntryGate: Promise<void> | undefined
if (isMainThread && claimScriptProcess()) {
  // Fail closed when the per-run hold token is missing or malformed so `<entry>` never executes unheld.
  if (token === undefined) process.exit(1)
  stripBootstrapPreloadFromExecArgv()
  inspector.open(0, '127.0.0.1', false)
  const endpointUrl = inspector.url()
  if (!endpointUrl) process.exit(1)
  process.stderr.write(`Debugger listening on ${endpointUrl}\n`)
  preEntryGate = installPreEntryHold(token)
}
if (preEntryGate !== undefined) await preEntryGate
