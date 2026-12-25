import { type BigIntStats } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'

import {
  SHELL_SOURCE_CANDIDATE_LIMIT,
  SHELL_SOURCE_READ_CONCURRENCY,
  WIKI_FIRST_LINE_LIMIT_BYTES,
} from './constants'
import { isShellSource } from './utils/isShellSource'
import { openWithoutFollowing } from './utils/openWithoutFollowing'
import { unchangedSource } from './utils/unchangedSource'

/**
 * Finds the Bash files among tracked files without an extension, by their first line.
 *
 * Why it exists: a repository's commands are often Bash files such as `scripts/check`, which no name tells from a `LICENSE`. The catalog is asked for at every source read, so a file that did not change is not read again.
 * Owned by {@link RepositorySourceService}, one per opened repository.
 *
 * @example await new ShellSourceFinder().find('/repo', ['LICENSE', 'scripts/check']) // => ['scripts/check']
 */
export class ShellSourceFinder {
  private readonly known = new Map<
    string,
    { identity: BigIntStats; isShell: boolean }
  >()

  /**
   * @param root - The repository's root.
   * @param paths - Tracked files without an extension that no other rule excludes; the first {@link SHELL_SOURCE_CANDIDATE_LIMIT} are looked at.
   * @returns Those that are Bash, in the given order. A file that is gone, a link or unreadable is none.
   */
  async find(root: string, paths: readonly string[]): Promise<string[]> {
    const candidates = paths.slice(0, SHELL_SOURCE_CANDIDATE_LIMIT)
    const found: string[] = []
    for (
      let offset = 0;
      offset < candidates.length;
      offset += SHELL_SOURCE_READ_CONCURRENCY
    ) {
      const batch = candidates.slice(
        offset,
        offset + SHELL_SOURCE_READ_CONCURRENCY,
      )
      const answers = await Promise.all(
        batch.map((path) => this.isShell(root, path).catch(() => false)),
      )
      found.push(...batch.filter((_path, index) => answers[index]))
    }
    return found
  }

  private async isShell(root: string, path: string): Promise<boolean> {
    const file = join(root, path)
    const identity = await lstat(file, { bigint: true })
    if (!identity.isFile()) return false
    const known = this.known.get(path)
    if (known && unchangedSource(known.identity, identity)) return known.isShell
    const handle = await openWithoutFollowing(file)
    try {
      const { buffer, bytesRead } = await handle.read(
        Buffer.alloc(WIKI_FIRST_LINE_LIMIT_BYTES),
        0,
        WIKI_FIRST_LINE_LIMIT_BYTES,
        0,
      )
      const isShell = isShellSource(path, buffer.toString('utf8', 0, bytesRead))
      this.known.set(path, { identity, isShell })
      return isShell
    } finally {
      await handle.close()
    }
  }
}
