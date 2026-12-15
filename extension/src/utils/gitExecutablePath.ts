import {
  findProgramOnPath,
  type ProgramLookupInputs,
} from './findProgramOnPath'

/** What {@link gitExecutablePath} looks with; each is the real one unless a test names its own. */
type GitLookupInputs = ProgramLookupInputs

/** The Git found with the product's own inputs; kept once found, so a later call starts no search. */
let gitFound: string | undefined

/**
 * Builds the answer for a Git that no folder of `PATH` holds, the same error Node.js gives when it cannot start `git`, so every caller answers as it did for a missing Git; called by {@link gitExecutablePath}.
 * @returns An error with code `ENOENT` and the message `spawn git ENOENT`.
 * @example
 * missingGit().message // => 'spawn git ENOENT'
 */
function missingGit(): Error {
  return Object.assign(new Error('spawn git ENOENT'), {
    code: 'ENOENT',
    errno: -2,
    syscall: 'spawn git',
    path: 'git',
  })
}

/**
 * Finds Git by an absolute path from a search of `PATH` alone, never in the learner's project nor in the process's current folder, so a repository that carries a program named git can never be started in Git's place; called by {@link inspectDeepWikiFreshness} and {@link RepositorySourceService} before every Git command they run in the opened project.
 * Why: a bare name is looked up in the spawn's current folder before `PATH` on Windows (libuv's `search_path`), and Codebook runs Git with the opened project as that folder, so a `git.exe` or `git.com` at a cloned repository's root would run with the learner's rights. macOS and Linux do not look there for a bare name, but take the same absolute path for one rule. Only absolute `PATH` folders are searched (an empty or relative entry is read from the current folder); on Windows each `PATHEXT` extension that Node.js starts without a shell is tried in its order.
 * A Git found with the product's own inputs is kept for the process, so it is searched for once.
 * @param inputs - The platform, the environment and the program check of {@link GitLookupInputs}; the real ones when left out.
 * @returns The absolute path of the first Git in `PATH`'s order.
 * @throws When no searched folder holds Git: the error Node.js gives for a program it cannot start (`ENOENT`, `spawn git ENOENT`), so every caller answers "no Git" as before.
 * @example
 * await gitExecutablePath() // => '/usr/bin/git'
 * await gitExecutablePath({ platform: 'win32', environment: { Path: 'C:\\Program Files\\Git\\cmd', PATHEXT: '.COM;.EXE' } }) // => 'C:\\Program Files\\Git\\cmd\\git.exe'
 */
export async function gitExecutablePath(
  inputs?: GitLookupInputs,
): Promise<string> {
  // A test's inputs are looked up each time; the product's own lookup is made once.
  if (inputs !== undefined) return searchGit(inputs)
  return gitFound ?? keepGitFound(await searchGit(undefined))
}

/**
 * Searches `PATH` for Git with the given inputs; called by {@link gitExecutablePath}.
 * @param inputs - A test's inputs, or `undefined` for the product's own.
 * @returns The absolute path of the first Git in `PATH`'s order.
 * @throws {@link missingGit} when no searched folder holds Git.
 * @example await searchGit(undefined) // => '/usr/bin/git'
 */
async function searchGit(inputs: GitLookupInputs | undefined): Promise<string> {
  const found = await findProgramOnPath('git', inputs)
  if (found === undefined) throw missingGit()
  return found
}

/**
 * Keeps the Git the product's own lookup found, so a later call starts no search; two lookups that end together find the same Git; called by {@link gitExecutablePath}.
 * @param found - The absolute path of Git.
 * @returns The same path.
 * @example keepGitFound('/usr/bin/git') // => '/usr/bin/git'
 */
function keepGitFound(found: string): string {
  gitFound = found
  return found
}
