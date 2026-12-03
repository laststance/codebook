import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

import {
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_SETUP_CHECK_ENV,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'

/** What the launcher writes to stderr, and so what a Claude Code session shows for the `codebook` server, when Codebook is gone from the place the server points at: no path of this machine, and the two ways out. */
export const CLAUDE_LAUNCHER_GONE_SENTENCE = `Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in VS Code, or remove this server with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user.`

/**
 * The text of the launcher: plain CommonJS with no dependency, so any Node can run it and no Codebook update changes it.
 * It ends at once for the setup check of Codebook's own `claude mcp get` (any value of the variable, the empty one too), says {@link CLAUDE_LAUNCHER_GONE_SENTENCE} and exits 1 when `current.json` is unreadable or names a file that is gone, and otherwise loads that bridge file, which reads the agent folder from the same `process.argv`.
 */
const LAUNCHER_TEXT = `'use strict'
// Starts the Claude Code bridge of the Codebook installation that loaded last. Codebook writes this file; do not edit it.
const fs = require('node:fs')
const path = require('node:path')
// claude mcp get starts this server as a health check, not as a chat session.
if (process.env.${CLAUDE_SETUP_CHECK_ENV} !== undefined) process.exit(0)
let bridge
try {
  const named = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'current.json'), 'utf8'),
  ).bridge
  if (typeof named === 'string' && fs.statSync(named).isFile()) bridge = named
} catch {
  // An unreadable pointer or a bridge that is gone reads as one sentence below.
}
if (bridge === undefined) {
  process.stderr.write(${JSON.stringify(`${CLAUDE_LAUNCHER_GONE_SENTENCE}\n`)})
  process.exitCode = 1
} else require(bridge)
`

/**
 * The folder in Codebook's private storage that holds everything the Claude Code entry needs: the receipt, the launcher, its pointer and the lock of the setup.
 * @param storageRoot - Codebook's private storage.
 * @returns The folder's path.
 * @example claudeMcpFolder('/storage') // => '/storage/claude-mcp'
 */
export const claudeMcpFolder = (storageRoot: string): string =>
  join(storageRoot, 'claude-mcp')

/**
 * The launcher file the Claude Code entry runs, which stays the same path through every update of Codebook.
 * @param storageRoot - Codebook's private storage.
 * @returns The launcher's path.
 * @example claudeLauncherPath('/storage') // => '/storage/claude-mcp/launcher.cjs'
 */
export const claudeLauncherPath = (storageRoot: string): string =>
  join(claudeMcpFolder(storageRoot), 'launcher.cjs')

/** The pointer the launcher reads: the bridge file of the installation that wrote it last. */
const claudeBridgePointerPath = (storageRoot: string): string =>
  join(claudeMcpFolder(storageRoot), 'current.json')

/**
 * Makes the launcher and its pointer say what this installation writes, each file only when its bytes differ.
 * Called by the Claude Code setup (also when no `claude` program was found, so the command the learner runs by hand works) and by the refresh at window load, where it is the only change an update of Codebook makes for Claude Code. Each file is replaced in one step, so a Claude Code session that starts meanwhile reads a whole file; the pointer comes first, so the launcher never stands without it.
 * @param storageRoot - Codebook's private storage.
 * @param bridgePath - The absolute path of this installation's `dist/claudeMcpBridge.js`.
 * @example await placeClaudeLauncher('/storage', '/ext/codebook-0.2.156/dist/claudeMcpBridge.js')
 */
export async function placeClaudeLauncher(
  storageRoot: string,
  bridgePath: string,
): Promise<void> {
  await mkdir(claudeMcpFolder(storageRoot), {
    recursive: true,
    mode: PRIVATE_DIRECTORY_MODE,
  })
  for (const [path, text] of [
    [
      claudeBridgePointerPath(storageRoot),
      JSON.stringify({ bridge: bridgePath }),
    ],
    [claudeLauncherPath(storageRoot), LAUNCHER_TEXT],
  ] as const)
    if ((await readFile(path, 'utf8').catch(() => undefined)) !== text)
      await atomicPrivateBytes(path, text)
}

/**
 * Tells whether the Claude Code setup placed a launcher in this storage, which is what the refresh at window load keeps current.
 * @param storageRoot - Codebook's private storage.
 * @returns `true` when the launcher file exists.
 * @example await hasClaudeLauncher('/storage') // => false before the first setup
 */
export const hasClaudeLauncher = (storageRoot: string): Promise<boolean> =>
  access(claudeLauncherPath(storageRoot)).then(
    () => true,
    () => false,
  )

/**
 * Deletes the launcher and its pointer, for the removal once no entry of Claude Code runs them.
 * @param storageRoot - Codebook's private storage.
 * @example await removeClaudeLauncher('/storage')
 */
export async function removeClaudeLauncher(storageRoot: string): Promise<void> {
  await rm(claudeLauncherPath(storageRoot), { force: true })
  await rm(claudeBridgePointerPath(storageRoot), { force: true })
}
