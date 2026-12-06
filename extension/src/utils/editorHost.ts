import { ANTIGRAVITY_URI_SCHEME } from '../constants'

import { isDevinDesktop } from './isDevinDesktop'

/** The editors Codebook sets its AI chat up for, each with its own standard chat: VS Code (Copilot Chat), Cursor (Agent), Devin Desktop (Devin Local) and Antigravity (the Agent panel). */
export type EditorHost = 'vscode' | 'cursor' | 'devin' | 'antigravity'

/**
 * Names the editor this window runs in, so setup, removal, the Claude Code lookup and `codebook_status` all agree on one answer instead of each reading `vscode.env` its own way.
 * Called once by {@link activate} and once by {@link createEnvironment}. Cursor is told by its application name, as it always was; Devin Desktop and Antigravity IDE by their URI schemes, because their base is VS Code's and their application names say little (Devin Desktop: observation O2 of Cycle 0142; Antigravity IDE: `uriScheme` `antigravity-ide`, Issue 412 experiment E1). Every editor without its own row, and a stand-in editor without `env`, is VS Code.
 * @param env - The editor's `vscode.env`; a test's stand-in editor may have none.
 * @returns The editor.
 * @example
 * editorHost({ appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' }) // => 'antigravity'
 * editorHost({ appName: 'Cursor', uriScheme: 'cursor' })                   // => 'cursor'
 * editorHost(undefined)                                                    // => 'vscode'
 */
export function editorHost(
  env: { appName?: string; uriScheme?: string } | undefined,
): EditorHost {
  if (env?.appName?.toLowerCase().includes('cursor')) return 'cursor'
  if (isDevinDesktop(env)) return 'devin'
  if (env?.uriScheme === ANTIGRAVITY_URI_SCHEME) return 'antigravity'
  return 'vscode'
}
