import type { FileHandle } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import { CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES } from '../constants'

import { openWithoutFollowing } from './openWithoutFollowing'
import { readUpToLimit } from './readUpToLimit'

/** The part of a project's `.mcp.json` this check reads: the servers it declares, by name. */
const projectMcpFileSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()),
})

/**
 * Reads an opened `.mcp.json` when it is a regular file within {@link CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES} and tells whether it declares the server; called by {@link declaresProjectMcpServer} between the open and the close.
 * The status and the bytes both come from the one open file, so the limit applies to the file that is read, also when it grows after its status ({@link readUpToLimit}).
 * @param file - The open `.mcp.json`.
 * @param serverName - The server name to look for.
 * @returns `true` when the file has `mcpServers.<serverName>`; `false` for what is no regular file, for a file larger than the limit and for JSON of another shape.
 * @throws What the status or a read throws, and `SyntaxError` for text that is no JSON.
 * @example
 * await declaresInOpenedFile(file, 'codebook') // => true for { "mcpServers": { "codebook": { "command": "node" } } }
 */
async function declaresInOpenedFile(
  file: FileHandle,
  serverName: string,
): Promise<boolean> {
  const status = await file.stat()
  // A pipe, a device or a folder is never read: the open does not wait for a pipe's writer, and this check must not hang or allocate for a courtesy notice.
  if (!status.isFile()) return false
  const bytes = await readUpToLimit(
    file,
    status.size,
    CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES,
  )
  // The byte past the limit arrived: a file that large declares nothing.
  if (!bytes) return false
  const parsed = projectMcpFileSchema.safeParse(
    JSON.parse(bytes.toString('utf8')),
  )
  return parsed.success && Object.hasOwn(parsed.data.mcpServers, serverName)
}

/**
 * Tells whether a project's `.mcp.json` declares an MCP server of the given name, for the Claude Code setup: Claude Code resolves a project-scope server before the user-scope one of the same name, so a project's own `codebook` server hides Codebook's.
 * Reads the file only, never starts the server it names and never runs a command in the project. The file is opened once, without following a link and without waiting on a pipe ({@link openWithoutFollowing}), and checked and read through that one handle, so what is read is what was checked. A file that is no regular file (a link, a pipe, a folder), is larger than {@link CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES}, cannot be read or is no JSON of the expected shape declares nothing.
 * @param projectFolder - A folder of the opened workspace.
 * @param serverName - The server name to look for.
 * @returns `true` when `<projectFolder>/.mcp.json` has `mcpServers.<serverName>`; `false` in every other case, failures included.
 * @example await declaresProjectMcpServer('/repo', 'codebook') // => true for { "mcpServers": { "codebook": { "command": "node" } } }
 */
export async function declaresProjectMcpServer(
  projectFolder: string,
  serverName: string,
): Promise<boolean> {
  try {
    const file = await openWithoutFollowing(join(projectFolder, '.mcp.json'))
    try {
      return await declaresInOpenedFile(file, serverName)
    } finally {
      // A handle that cannot be closed changes no answer.
      await file.close().catch(() => undefined)
    }
  } catch {
    // An unreadable or malformed file gives no notice and no failure.
    return false
  }
}
