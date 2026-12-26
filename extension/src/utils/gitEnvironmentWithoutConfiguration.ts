import { GIT_NO_CONFIGURATION_FILE } from '../constants'

import { gitEnvironmentWithoutInherited } from './gitEnvironmentWithoutInherited'

/**
 * Builds the environment of a Git command that reads the opened folder and no configuration from outside it: no inherited `GIT_*` variable, no system file and an empty global file.
 * Why one place: Node's `os.devNull` is `\\.\nul` on Windows, a name Git for Windows cannot open (`fatal: unable to access '\\.\nul'`), so every such command failed there; the empty file has the name Git itself knows on every system ({@link GIT_NO_CONFIGURATION_FILE}).
 * Called by {@link runOpenedFolderGit} and {@link RepositorySourceService} for each Git command.
 * @returns A new environment object; the caller may add keys to it.
 * @example
 * gitEnvironmentWithoutConfiguration() // => { PATH: '/usr/bin', …, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }
 */
export function gitEnvironmentWithoutConfiguration(): NodeJS.ProcessEnv {
  return {
    ...gitEnvironmentWithoutInherited(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: GIT_NO_CONFIGURATION_FILE,
  }
}
