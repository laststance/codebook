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
  BUN_SCRIPT_PARENT_PID_VARIABLE,
  bunScriptHoldGlobalName,
  isBunScriptHoldToken,
  type BunScriptHold,
} from './runtimeSupport/bunScriptHold.js'

/** Environment marker naming the one process this bootstrap opened an inspector in; forked children inherit it and skip bootstrap setup. */
const INSPECTOR_OWNER_ENV = 'CODEBOOK_BUN_SCRIPT_INSPECTOR_PID'

/** Ref'd keep-alive interval period in ms so Bun keeps the event loop alive while awaiting the top-level hold promise. */
const KEEP_ALIVE_INTERVAL_MS = 60_000

/** Preload flags whose entries naming this bootstrap are unconditionally stripped from `process.execArgv`. */
const PRELOAD_FLAGS = new Set(['--preload', '--require', '-r', '--import'])

// Snapshot built-ins at load so later user or preload mutations cannot disable the hold or watchdog.
const defineGlobalProperty = Object.defineProperty
const createNullObject = Object.create
const freezeObject = Object.freeze
const deleteProperty = Reflect.deleteProperty
const startInterval = setInterval
const stopInterval = clearInterval
const startTimeout = setTimeout
const stopTimeout = clearTimeout
const exitProcess: (code?: number) => never = process.exit.bind(process)
const killProcess = process.kill.bind(process)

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

/** Unconditionally removes this bootstrap's preload flag entries from `process.execArgv` across main processes and children. */
function stripBootstrapPreloadFromExecArgv(): void {
  const argv = process.execArgv
  const kept: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const entry = argv[index]!
    const [flag, inlineValue] = entry.split(/=(.*)/s, 2)
    const isPreloadFlag = PRELOAD_FLAGS.has(flag!)
    const value = inlineValue ?? (isPreloadFlag ? argv[index + 1] : undefined)
    if (
      isPreloadFlag &&
      value !== undefined &&
      basename(value) === BUN_SCRIPT_BOOTSTRAP_FILE_NAME
    ) {
      if (inlineValue === undefined) index += 1
      continue
    }
    kept.push(entry)
  }
  argv.splice(0, argv.length, ...kept)
}

/**
 * Reads and deletes one private bootstrap environment variable unconditionally.
 *
 * @param variableName - Environment variable key to take and delete.
 * @returns Raw string value if present, or `undefined`.
 */
function takePrivateEnv(variableName: string): string | undefined {
  const raw = process.env[variableName]
  deleteProperty(process.env, variableName)
  return raw
}

/**
 * Installs a frozen null-prototype single-use pre-entry hold on `globalThis` with a ref'd keep-alive timer and an active watchdog timer, returning the promise awaited at module top level before Bun parses `<entry>`.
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
  const keepAlive = startInterval(() => undefined, KEEP_ALIVE_INTERVAL_MS)
  // Bounded fallback so an orphaned process exits if the editor dies before attaching, persisting the orphan record, or releasing the hold.
  const watchdog = startTimeout(() => {
    if (didRelease) return
    didRelease = true
    stopInterval(keepAlive)
    deleteProperty(globalThis, globalName)
    exitProcess(1)
  }, BUN_SCRIPT_HOLD_WATCHDOG_MS)
  const holdRecord: BunScriptHold = createNullObject(null)
  holdRecord.reached = true
  holdRecord.release = (): boolean => {
    if (didRelease) return false
    didRelease = true
    stopInterval(keepAlive)
    stopTimeout(watchdog)
    deleteProperty(globalThis, globalName)
    resolveGate?.()
    return true
  }
  const hold = freezeObject(holdRecord)
  defineGlobalProperty(globalThis, globalName, {
    value: hold,
    enumerable: false,
    configurable: true,
  })
  return gate
}

/** Checks whether a positive integer PID is still alive (or exists under another owner via `EPERM`). */
function isPidAlive(pid: number): boolean {
  try {
    killProcess(pid, 0)
    return true
  } catch (error) {
    return (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EPERM'
    )
  }
}

/**
 * Distinguishes the direct launched Bun process from an orphaned initial launch (launching extension host exited before preload ran) and from a descendant forked by a Web Worker while the extension host is still alive.
 *
 * @param expectedParentPid - Raw `CODEBOOK_BUN_SCRIPT_PARENT_PID` value injected by `launchNodeServer`.
 * @returns `'launch'` for the direct launched child, `'descendant'` for a Web Worker forked child, or `'orphaned'` when the launching host exited or the marker is malformed.
 */
function classifyBootstrapCaller(
  expectedParentPid: string | undefined,
): 'launch' | 'descendant' | 'orphaned' {
  if (expectedParentPid === undefined) return 'launch'
  if (!/^[1-9]\d*$/.test(expectedParentPid)) return 'orphaned'
  const expectedPid = Number(expectedParentPid)
  if (!Number.isSafeInteger(expectedPid)) return 'orphaned'
  if (process.ppid === expectedPid) return 'launch'
  // Reparented to init/PID 1 or launching host already dead: an orphaned initial launch must never execute `<entry>` unheld.
  if (process.ppid <= 1 || !isPidAlive(expectedPid)) return 'orphaned'
  // Launching host is still alive while `process.ppid !== expectedPid`: only a grandchild (such as a Web Worker fork) observes this.
  return 'descendant'
}

// Always strip private control env variables and `--preload` execArgv entries across every process and thread before checking ownership.
const rawToken = takePrivateEnv(BUN_SCRIPT_HOLD_TOKEN_VARIABLE)
const expectedParentPid = takePrivateEnv(BUN_SCRIPT_PARENT_PID_VARIABLE)
stripBootstrapPreloadFromExecArgv()
const callerKind = isMainThread
  ? classifyBootstrapCaller(expectedParentPid)
  : 'descendant'
// Fail closed when the launching extension host already exited before preload ran so an orphaned launch never runs `<entry>` unheld.
if (callerKind === 'orphaned') exitProcess(1)
let preEntryGate: Promise<void> | undefined
if (callerKind === 'launch' && claimScriptProcess()) {
  const token = isBunScriptHoldToken(rawToken) ? rawToken : undefined
  // Fail closed when the per-run hold token is missing or malformed so `<entry>` never executes unheld.
  if (token === undefined) exitProcess(1)
  inspector.open(0, '127.0.0.1', false)
  const endpointUrl = inspector.url()
  if (!endpointUrl) exitProcess(1)
  process.stderr.write(`Debugger listening on ${endpointUrl}\n`)
  preEntryGate = installPreEntryHold(token)
}
if (preEntryGate !== undefined) await preEntryGate
