import { access, constants as fileModes, stat } from 'node:fs/promises'

/**
 * Tells whether a recorded command still exists as a program that may be executed, with no program run: an upgrade or removal of a versioned Node (Homebrew, nvm, fnm, volta) leaves an editor's MCP entry with a command that no longer exists, and the editor then cannot start the server.
 * Called by the window-load checks of the Claude Code setup and of the Antigravity setup, and by {@link findStableNodePath} for each place `node` may stand.
 * @param command - The absolute path the entry's record names; a link is followed.
 * @returns `true` when a regular file stands there and this account may execute it; `false` for nothing, a folder (which passes the execute check, because it can be entered) and a file that is not executable.
 * @example await isCommandStartable('/usr/local/bin/node') // => true while that Node is installed
 */
export const isCommandStartable = (command: string): Promise<boolean> =>
  stat(command)
    // A folder can be "executed" in the sense of entered, but no program starts from it.
    .then((status) => status.isFile())
    .then((isFile) =>
      isFile ? access(command, fileModes.X_OK).then(() => true) : false,
    )
    .catch(() => false)
