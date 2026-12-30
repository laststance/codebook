import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import {
  MILLISECONDS_PER_SECOND,
  MIN_NODE_MAJOR_VERSION,
  PREREQUISITE_TIMEOUT_MS,
} from '../constants'
import { StudyError } from '../errors'

import { isExecTimeout } from './isExecTimeout'

const executeFile = promisify(execFile)
const nodeSchema = z.object({ version: z.string(), executable: z.string() })

/** How often a start asks a Node that does not answer in time: a first answer slowed by a busy machine or a cold disk comes at the second. */
const START_ATTEMPTS = 2

/**
 * Asks an executable what it is, again when it did not answer in time.
 * @param executable - The configured executable.
 * @param attempts - How often it is asked.
 * @returns What it printed.
 * @throws `PREREQUISITE_MISSING` for a Node that is there and never answered in time, which asks for no setting; the program's own failure otherwise.
 * @example await printedIdentityOf('node', 2) // => '{"version":"24.24.0","executable":"/usr/local/bin/node"}'
 */
async function printedIdentityOf(
  executable: string,
  attempts: number,
): Promise<string> {
  for (let attempt = 0; attempt < attempts; attempt++)
    try {
      const { stdout } = await executeFile(
        executable,
        [
          '-p',
          'JSON.stringify({version:process.versions.node,executable:process.execPath})',
        ],
        { timeout: PREREQUISITE_TIMEOUT_MS },
      )
      return stdout
    } catch (error) {
      if (!isExecTimeout(error)) throw error
    }
  throw new StudyError(
    'PREREQUISITE_MISSING',
    `Node.js is installed, but did not answer within ${PREREQUISITE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s: the machine is busy. No setting is wrong. Read codebook_status again in a moment, then start.`,
  )
}

/**
 * Resolves a verified external Node with its version, for a launcher that records which Node ran the code (the node-server run's start journal).
 * Called by the environment's node-server run factory; {@link resolveExternalNodeExecutable} keeps returning only the path.
 * @param configuredExecutable - The `codebook.nodeExecutable` setting (`node` by default, looked up on PATH).
 * @param attempts - How often a Node that does not answer in time is asked: once for the status, which the chat reads again, and twice for a start, which would refuse.
 * @returns The absolute executable path and its `process.versions.node`.
 * @throws When the executable is not an absolute external Node.js 24 or later (never the editor's Electron), and as {@link printedIdentityOf} for one that does not answer.
 * @example await resolveExternalNode('node') // => { executable: '/usr/local/bin/node', version: '26.10.0' }
 */
export async function resolveExternalNode(
  configuredExecutable: string,
  attempts = START_ATTEMPTS,
): Promise<{ executable: string; version: string }> {
  const printed = await printedIdentityOf(configuredExecutable, attempts)
  const node = nodeSchema.parse(JSON.parse(printed))
  const major = Number(node.version.split('.')[0])
  if (
    !isAbsolute(node.executable) ||
    !Number.isInteger(major) ||
    major < MIN_NODE_MAJOR_VERSION ||
    node.executable === process.execPath
  ) {
    throw new Error(
      'Expected an absolute external Node.js >=24 executable, not Electron.',
    )
  }
  return node
}

/** Resolves a verified external Node for runtime and Cursor bridge startup when an editor workspace requests it. @example await resolveExternalNodeExecutable('node') */
export async function resolveExternalNodeExecutable(
  configuredExecutable: string,
  attempts?: number,
): Promise<string> {
  return (await resolveExternalNode(configuredExecutable, attempts)).executable
}
