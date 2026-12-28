import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import {
  GIT_CONFIGURATION_IN_OPENED_FOLDER,
  REPOSITORY_GIT_LIMIT_BYTES,
  REPOSITORY_LISTING_TIMEOUT_MS,
} from '../constants'

import { gitExecutablePath } from './gitExecutablePath'

const runGit = promisify(execFile)

/**
 * Asks Git one question about many paths, which it reads from its input, so a thousand changed files start one program and no path is cut by the length of a command line.
 * Called by {@link generatedByAttributes} and {@link isAnyWeighedByGit}.
 * @param projectRoot - Canonical opened folder; the paths are relative to it.
 * @param question - The command that takes `-z --stdin`, with its own words.
 * @param paths - The paths.
 * @returns Git's NUL-separated answer, one item each.
 * @throws What the command throws, a code other than 0 included.
 * @example await askGitAboutPaths('/repo', ['check-attr', '-z', '--stdin', 'text'], ['a.ts']) // => ['a.ts', 'text', 'unspecified']
 */
export async function askGitAboutPaths(
  projectRoot: string,
  question: readonly string[],
  paths: readonly string[],
): Promise<string[]> {
  const asked = runGit(
    await gitExecutablePath(),
    [...GIT_CONFIGURATION_IN_OPENED_FOLDER, ...question],
    {
      cwd: projectRoot,
      timeout: REPOSITORY_LISTING_TIMEOUT_MS,
      maxBuffer: REPOSITORY_GIT_LIMIT_BYTES,
      env: { ...process.env, LC_ALL: 'C' },
    },
  )
  // A Git that ended early closes its input; its exit tells why.
  asked.child.stdin?.on('error', () => undefined)
  asked.child.stdin?.end(paths.join('\0'))
  return (await asked).stdout.split('\0').slice(0, -1)
}
