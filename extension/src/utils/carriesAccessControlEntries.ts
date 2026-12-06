import { lstat } from 'node:fs/promises'
import { resolve } from 'node:path'

import {
  ACCESS_CONTROL_QUERY_MAX_BYTES,
  ACCESS_CONTROL_QUERY_TIMEOUT_MS,
} from '../constants'

import {
  runBoundedQuery,
  type BoundedQueryOptions,
  type BoundedQueryRunner,
} from './runBoundedQuery'
import { thrownMessage } from './thrownMessage'

/** What a read or a removal of macOS access control entries runs with; each is the real one unless a test names its own. */
export type AccessControlInputs = {
  /** The operating system; `process.platform` unless a test names another. */
  platform?: NodeJS.Platform
  /** Runs the system program; {@link runBoundedQuery} unless a test names its own. */
  run?: BoundedQueryRunner
}

/** The folder of Codebook's private storage a refusal names: how its caller words it ("Codebook's launcher folder", "Agent folder") and its path. */
export type AccessControlFolder = {
  subject: string
  directory: string
}

/** The bounds of every read and removal of access control entries, and the locale and search path they run in; the program itself is started by its absolute path. */
export const ACCESS_CONTROL_QUERY_OPTIONS: BoundedQueryOptions = {
  timeout: ACCESS_CONTROL_QUERY_TIMEOUT_MS,
  maxBuffer: ACCESS_CONTROL_QUERY_MAX_BYTES,
  killSignal: 'SIGKILL',
  windowsHide: true,
  env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
}

/** A line of `ls -le` that is one access control entry, such as ` 0: group:everyone allow add_file,delete_child`; the line of a listed entry itself begins with its mode, never with a space. */
const ACCESS_CONTROL_ENTRY_LINE = /^ \d+: /m

/**
 * Tells whether something stands at a path, looked at without following a link.
 * @param path - The path looked at.
 * @returns `true` when the look answers; `false` when it fails (nothing stands there, or no right to look).
 * @example await isStandingAt('/storage/claude-mcp/launcher.cjs') // => false before the first setup
 */
const isStandingAt = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  )

/**
 * Tells whether a private folder of Codebook or a file in it carries macOS access control entries, which give other accounts rights that an owner-only mode does not take away: an entry such as an inherited `everyone allow add_file,delete_child` lets another account add, remove or replace files in a folder of mode 0o700.
 * Called by {@link clearFolderAccessControl} for the folder itself (the agent folder and the launcher's folder), and by {@link placeClaudeLauncher} for the launcher and its pointer, so a file that carried entries is written again. `/bin/ls -lde` reads each path itself: a link is not followed, and a folder is not listed.
 * @param paths - The folder or the files to read; a path where nothing stands is left out, because `ls` fails on it and a missing file carries nothing.
 * @param folder - The folder the refusal names ({@link AccessControlFolder}).
 * @param inputs - The system and the runner ({@link AccessControlInputs}).
 * @returns
 * - `true` when at least one standing path carries an entry
 * - `false` off macOS, when nothing stands at any path, or when no standing path carries one
 * @throws One sentence that names the folder and the read when `/bin/ls` fails, runs past {@link ACCESS_CONTROL_QUERY_TIMEOUT_MS} or prints past {@link ACCESS_CONTROL_QUERY_MAX_BYTES}: an unread list must never pass as an empty one.
 * @example
 * await carriesAccessControlEntries(['/storage/claude-mcp'], { subject: "Codebook's launcher folder", directory: '/storage/claude-mcp' })
 * // => true for a folder that carries ` 0: group:everyone allow add_file`, false for a folder with none
 */
export async function carriesAccessControlEntries(
  paths: readonly string[],
  folder: AccessControlFolder,
  inputs: AccessControlInputs = {},
): Promise<boolean> {
  // Off macOS nothing is read. Linux: `chmod` sets the mask of a POSIX access control list to the group bits, so in a folder of mode 0o700 and a file of mode 0o600 a named entry gives no access. Windows decides access by its own lists, which Codebook leaves as the editor's storage has them.
  if ((inputs.platform ?? process.platform) !== 'darwin') return false
  const absolutePaths = paths.map((path) => resolve(path))
  const isStanding = await Promise.all(absolutePaths.map(isStandingAt))
  const standing = absolutePaths.filter((_, index) => isStanding[index])
  if (standing.length === 0) return false
  try {
    const { stdout } = await (inputs.run ?? runBoundedQuery)(
      '/bin/ls',
      ['-lde', '--', ...standing],
      ACCESS_CONTROL_QUERY_OPTIONS,
    )
    return ACCESS_CONTROL_ENTRY_LINE.test(stdout)
  } catch (error) {
    // Fail closed: a list that could not be read may hold an entry that lets another account replace a file here.
    throw new Error(
      `${folder.subject} could not be limited to your account: ${folder.directory}. Reading the macOS access control entries of ${standing.join(' and ')} with /bin/ls -lde failed: ${thrownMessage(error).replace(/\s+/g, ' ').trim()}. Try again.`,
      { cause: error },
    )
  }
}
