import { CLAUDE_MCP_RECORD_LIMIT_BYTES } from '../constants'

import { readRegularFileWithinLimit } from './readRegularFileWithinLimit'
import { systemErrorCode } from './systemErrorCode'

/** The system errors that tell Codebook holds no record at the record's path: nothing there (`ENOENT`), a link (`ELOOP`, which is never followed) and something that is no regular file on a system that cannot refuse it at the open (`ENOTREG`). Any other failure of the read leaves the record unknown. */
const RECORD_ABSENT_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ELOOP',
  'ENOTREG',
])

/**
 * Reads the bytes of a record that Codebook keeps of a chat's MCP entry, through one open that follows no link and waits on no pipe ({@link readRegularFileWithinLimit}).
 * A link at the record would let a file the learner points it at name the entry Codebook owns, and a pipe would hold the read, the window-load refresh and every setup and removal queued behind it for ever. A record that exists and cannot be read (a disk error, no read right) is no such case: reading it as no record would let a setup overwrite the record that proves an entry to be Codebook's, so that read stops the command and leaves the file as it is.
 * Called for the records of the Claude Code extension, of Antigravity and of the Codex extension.
 * @param path - The record's path in Codebook's private storage.
 * @param refusalOf - Words the refusal of a record that exists and cannot be read, from the system error code of the failed read (empty when the failure had none).
 * @param limitBytes - The largest record of this kind; {@link CLAUDE_MCP_RECORD_LIMIT_BYTES} for a record of one entry.
 * @returns The bytes of a regular file within the limit; `undefined` for a missing file, a link, a pipe, a device, a folder and a larger file.
 * @throws The error of `refusalOf` when the file system fails the read with any error but a missing path, a link or a non-regular file.
 * @example await readOwnRecord('/private/claude-mcp/entry.json', (code) => new Error(`unreadable: ${code}`)) // => <Buffer 7b 22 63 6f …> for a regular file; undefined for a link or a pipe at that path
 */
export const readOwnRecord = (
  path: string,
  refusalOf: (code: string) => Error,
  limitBytes: number = CLAUDE_MCP_RECORD_LIMIT_BYTES,
): Promise<Buffer | undefined> =>
  readRegularFileWithinLimit(path, limitBytes).catch((error: unknown) => {
    const code = systemErrorCode(error)
    if (RECORD_ABSENT_CODES.has(code)) return undefined
    throw refusalOf(code)
  })
