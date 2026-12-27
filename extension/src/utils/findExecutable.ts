import { access, constants as fsConstants, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'

/** Says whether a path leads to a file this user may run; a folder of that name is none. */
async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/**
 * Finds a program as the system would: a path as it is, a name on `PATH`.
 * Called by {@link planBashScriptExecution} for the Bash a script names and by {@link readPhpInstallation} for `php`.
 * @param program - A path or a name.
 * @param searchPath - The `PATH` of the run; a relative folder in it is passed over.
 * @returns The program's path as found, not the file behind a link; `undefined` when there is none.
 * @example await findExecutable('php', '/opt/homebrew/bin:/usr/bin') // => '/opt/homebrew/bin/php'
 */
export async function findExecutable(
  program: string,
  searchPath: string,
): Promise<string | undefined> {
  const candidates = isAbsolute(program)
    ? [program]
    : searchPath
        .split(delimiter)
        .filter(isAbsolute)
        .map((folder) => join(folder, program))
  for (const candidate of candidates)
    if (await isExecutableFile(candidate)) return candidate
  return undefined
}
