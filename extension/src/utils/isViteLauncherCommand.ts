import { isAbsolute } from 'node:path'

import {
  VITE_LAUNCHER_MESSAGES,
  VITE_LIBRARY_WALK_ENTRY_LIMIT_COUNT,
} from '../constants'
import type { ViteLauncherCommand } from '../viteLauncherProtocol'

/**
 * Tells whether a value received over the launcher's IPC channel is one of the commands the extension sends after the facts.
 *
 * Why it exists: IPC data is untrusted until checked, so the launcher never casts it. Called by the Vite launcher module (`viteLauncher.ts`) for the reply to its facts; any other shape is treated as a refusal.
 *
 * @param message - The value received from the channel.
 * @returns `true` for `{ type: 'vite-listen' }`, also with `leftFiles` of numbers, `{ type: 'vite-refuse' }`, `{ type: 'vite-await-optimizer' }`, a well-formed `vite-library-modules` command (integer `requestId`, `entries` an array of at most 64 strings that start with "/", `libraryFolder` an absolute path), a well-formed `vite-module-transform-evidence` command (positive integer `requestId`, `/` `modulePath`, absolute `expectedRealPath`, 64-hex SHA-256 `expectedPreHash` and `expectedPostHash`), a `vite-keep-group` command that names a group and its leader's start, and `vite-release-group`, `false` for anything else.
 * @example
 * isViteLauncherCommand({ type: 'vite-listen' }) // => true
 * isViteLauncherCommand('listen') // => false
 */
export function isViteLauncherCommand(
  message: unknown,
): message is ViteLauncherCommand {
  if (typeof message !== 'object' || message === null) return false
  const { type } = message as { type?: unknown }
  if (type === VITE_LAUNCHER_MESSAGES.listen) return isListenCommand(message)
  if (type === VITE_LAUNCHER_MESSAGES.libraryModules)
    return isLibraryModulesCommand(message)
  if (type === VITE_LAUNCHER_MESSAGES.moduleTransformEvidence)
    return isModuleTransformEvidenceCommand(message)
  if (type === VITE_LAUNCHER_MESSAGES.keepGroup)
    return isKeepGroupCommand(message)
  return PLAIN_COMMANDS.has(type)
}

/** The commands that are told by their type alone. */
const PLAIN_COMMANDS: ReadonlySet<unknown> = new Set([
  VITE_LAUNCHER_MESSAGES.refuse,
  VITE_LAUNCHER_MESSAGES.awaitOptimizer,
  VITE_LAUNCHER_MESSAGES.releaseGroup,
])

/** Checks a `vite-listen` command: by its times the launcher tells the file of a running dev server from one that is nobody's. Called by {@link isViteLauncherCommand}. */
function isListenCommand(message: object): boolean {
  const { leftFiles } = message as { leftFiles?: unknown }
  return (
    leftFiles === undefined ||
    (typeof leftFiles === 'object' &&
      leftFiles !== null &&
      Object.values(leftFiles).every((time) => typeof time === 'number'))
  )
}

/** Checks a `vite-keep-group` command: the launcher signals the group it names, and the numbers 0 and 1 name its own group and every process. Called by {@link isViteLauncherCommand}. */
function isKeepGroupCommand(message: object): boolean {
  const { group, startedAt } = message as {
    group?: unknown
    startedAt?: unknown
  }
  return (
    typeof group === 'number' &&
    Number.isInteger(group) &&
    group > 1 &&
    typeof startedAt === 'string' &&
    startedAt !== ''
  )
}

/** Tells whether a value is an address below the server's root, as `/src/main.tsx`. */
function isServedPath(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('/')
}

/** Tells whether a value is an absolute path of this system. */
function isAbsolutePath(value: unknown): boolean {
  return typeof value === 'string' && isAbsolute(value)
}

/**
 * Checks every field of a `vite-library-modules` command, because the walk trusts them.
 *
 * Why it exists: the command carries data the launcher walks and compares paths with, so one malformed field must make the whole command a refusal. Called by {@link isViteLauncherCommand} for that command type only.
 *
 * @param message - A non-null object whose `type` is the library-modules command.
 * @returns `true` when `requestId` is an integer, `entries` a short array of strings that start with "/" and `libraryFolder` and each of `stopFiles`, when given, an absolute path.
 * @example
 * isLibraryModulesCommand({ type: 'vite-library-modules', requestId: 1, entries: ['/src/main.tsx'], libraryFolder: '/repo/lib'}) // => true
 */
function isLibraryModulesCommand(message: object): boolean {
  const { requestId, entries, libraryFolder, stopFiles } = message as {
    requestId?: unknown
    entries?: unknown
    libraryFolder?: unknown
    stopFiles?: unknown
  }
  return (
    Number.isInteger(requestId) &&
    Array.isArray(entries) &&
    entries.length <= VITE_LIBRARY_WALK_ENTRY_LIMIT_COUNT &&
    entries.every(isServedPath) &&
    isAbsolutePath(libraryFolder) &&
    (stopFiles === undefined ||
      (Array.isArray(stopFiles) && stopFiles.every(isAbsolutePath)))
  )
}

/** Hex-encoded SHA-256 digest pattern accepted on transform-evidence IPC commands. */
const SHA256_HEX = /^[a-f0-9]{64}$/

/** Tells whether a value is a lowercase 64-hex SHA-256 digest. */
function isSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value)
}

/** Tells whether a value is a positive integer IPC request identifier. */
function isPositiveRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
}

/** Checks every field of a `vite-module-transform-evidence` IPC command before the launcher touches the module graph. */
function isModuleTransformEvidenceCommand(message: object): boolean {
  const {
    requestId,
    modulePath,
    expectedRealPath,
    expectedPreHash,
    expectedPostHash,
  } = message as {
    requestId?: unknown
    modulePath?: unknown
    expectedRealPath?: unknown
    expectedPreHash?: unknown
    expectedPostHash?: unknown
  }
  return (
    isPositiveRequestId(requestId) &&
    isServedPath(modulePath) &&
    isAbsolutePath(expectedRealPath) &&
    isSha256Hex(expectedPreHash) &&
    isSha256Hex(expectedPostHash)
  )
}
