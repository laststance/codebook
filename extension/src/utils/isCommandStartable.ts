import { access, constants as fileModes } from 'node:fs/promises'

/**
 * Tells whether a recorded command still exists and may be executed, with no program run: an upgrade or removal of a versioned Node (Homebrew, nvm, fnm, volta) leaves an editor's MCP entry with a command that no longer exists, and the editor then cannot start the server.
 * Called by the window-load checks of the Claude Code setup and of the Antigravity setup.
 * @param command - The absolute path the entry's record names.
 * @returns `true` when the file is there and executable; `false` otherwise.
 * @example await isCommandStartable('/usr/local/bin/node') // => true while that Node is installed
 */
export const isCommandStartable = (command: string): Promise<boolean> =>
  access(command, fileModes.X_OK).then(
    () => true,
    () => false,
  )
