import type { EditorHost } from './editorHost'

/** The parts of the editor API the Copilot Chat route needs, each of which a stand-in editor or an older editor may lack. */
interface McpProviderEditorApi {
  lm?: { registerMcpServerDefinitionProvider?: unknown }
  EventEmitter?: unknown
  McpHttpServerDefinition?: unknown
  McpStdioServerDefinition?: unknown
  Uri?: unknown
}

/**
 * Decides whether this window registers Codebook's MCP server provider (`vscode.lm.registerMcpServerDefinitionProvider`), the Copilot Chat route that VS Code and Devin Desktop read.
 * Called once by {@link activate}. Cursor registers its own stdio server instead. Antigravity IDE has the same API, but its Agent panel never uses the provider: the editor calls it once and starts no server (Issue 412 experiment E1), so a provider there would only list a server the agent cannot call; its connection is the entry in `~/.gemini/config/mcp_config.json`.
 * @param host - The editor this window runs in ({@link editorHost}).
 * @param editor - The editor API; an older editor lacks parts of it.
 * @returns `true` for VS Code and Devin Desktop whose editor API has the registration and its classes; `false` for Cursor, for Antigravity and for an editor API without them.
 * @example
 * shouldRegisterMcpProvider('antigravity', vscode) // => false
 * shouldRegisterMcpProvider('vscode', vscode)      // => true in VS Code 1.107 or later
 */
export function shouldRegisterMcpProvider(
  host: EditorHost,
  editor: McpProviderEditorApi,
): boolean {
  if (host === 'cursor' || host === 'antigravity') return false
  return Boolean(
    editor.lm?.registerMcpServerDefinitionProvider &&
    editor.EventEmitter &&
    editor.McpHttpServerDefinition &&
    editor.McpStdioServerDefinition &&
    editor.Uri,
  )
}
