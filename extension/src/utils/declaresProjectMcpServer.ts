import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import { CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES } from '../constants'

/** The part of a project's `.mcp.json` this check reads: the servers it declares, by name. */
const projectMcpFileSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()),
})

/**
 * Tells whether a project's `.mcp.json` declares an MCP server of the given name, for the Claude Code setup: Claude Code resolves a project-scope server before the user-scope one of the same name, so a project's own `codebook` server hides Codebook's.
 * Reads the file only, never starts the server it names and never runs a command in the project. A file that is no regular file, is larger than {@link CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES}, cannot be read or is no JSON of the expected shape declares nothing.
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
    const path = join(projectFolder, '.mcp.json')
    const status = await stat(path)
    // A pipe, a folder or a huge file is never read: the notice is a courtesy and this check must not hang or allocate for it.
    if (!status.isFile() || status.size > CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES)
      return false
    const parsed = projectMcpFileSchema.safeParse(
      JSON.parse(await readFile(path, 'utf8')),
    )
    return parsed.success && Object.hasOwn(parsed.data.mcpServers, serverName)
  } catch {
    // An unreadable or malformed file gives no notice and no failure.
    return false
  }
}
