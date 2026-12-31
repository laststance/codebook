import type { LauncherHost } from './claudeMcpLauncher'

/**
 * The Codex extension's launcher in Codebook's storage: a folder of its own, so removing the setup of another chat never touches it.
 * It waits for a pointer that names a bridge file that is gone, as Antigravity's does, because Codex starts the servers of a restored chat while the window loads. It answers the chat itself when Codebook is gone, because Codex shows nobody why a server did not start.
 * Read by the Codex setup, its refresh at window load and its removal.
 * @example claudeLauncherPath('/storage', CODEX_LAUNCHER_HOST) // => '/storage/codex-mcp/launcher.cjs'
 */
export const CODEX_LAUNCHER_HOST: LauncherHost = {
  folderName: 'codex-mcp',
  label: 'Codex',
  editor: 'VS Code',
  goneSentence:
    'Codebook is no longer installed where this MCP server points; nothing ran. Run Codebook: Set Up AI Chat in VS Code, or remove the server codebook in Codex (gear, MCP servers).',
  startPhrase: 'a start by Codex',
  pointerWaitReason:
    'Codex starts the servers of a restored chat while the window loads',
  answersOverMcp: true,
}
