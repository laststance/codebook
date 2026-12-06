import { stat } from 'node:fs/promises'

import type { Uri } from 'vscode'

import { systemErrorCode } from './systemErrorCode'

/**
 * Opens the learner's Antigravity MCP config for **Open MCP Config**: the file itself when it exists, else an untitled document bound to its path, so the learner's Save creates it.
 * Called by the paste route of the Antigravity setup. The IDE creates the file empty at its first launch, but a machine that never ran it has none, and `vscode.open` of a file that does not exist fails, which used to end the notice without its **Check Again** button.
 * @param path - The path of `mcp_config.json`.
 * @param editor - `fileUri` makes the `file:` URI of a path; `open` opens a URI in the editor.
 * @throws What `open` throws, for the caller to show with the notice still on screen.
 * @example await openMcpConfigDocument('/home/me/.gemini/config/mcp_config.json', { fileUri, open })
 */
export async function openMcpConfigDocument(
  path: string,
  editor: {
    fileUri: (path: string) => Uri
    open: (uri: Uri) => Thenable<unknown>
  },
): Promise<void> {
  const fileUri = editor.fileUri(path)
  // Only a missing file takes the untitled route; a file that cannot be read is opened, and the editor says why it fails.
  const isAbsent = await stat(path).then(
    () => false,
    (error: unknown) => systemErrorCode(error) === 'ENOENT',
  )
  await editor.open(isAbsent ? fileUri.with({ scheme: 'untitled' }) : fileUri)
}
