import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, dirname, join, resolve } from 'node:path'

import { LARAVEL_FONTS_FILE } from './constants'

// Node's own functions, as they are before any guard puts others in their place.
const { realpathSync, rmSync, writeFileSync } = fs

type Write = typeof writeFileSync

/** What the plugin writes into its hot file: the dev server's address and nothing else. */
const ADDRESS = /^https?:\/\/\S+$/

/** Puts other functions into Node's `fs`, for modules that import the whole of it and for those that import names. */
function replaceIn(functions: Partial<typeof fs>): void {
  Object.assign(fs, functions)
  syncBuiltinESMExports()
}

/**
 * Keeps laravel-vite-plugin from writing its hot file anywhere else than into `public/hot`.
 *
 * Why it exists: a project can move that file (`hotFile`, `publicDirectory`), the plugin tells nobody where to, and it overwrites and later deletes what a dev server of the learner keeps there. Where the config does not say it in plain text, the first thing that shows the place is the write itself. It happens in one turn, while Vite's server tells that it listens, so a write of an address into another file waits until the end of that turn: when `public/hot` was written too, it is an ordinary file of another plugin and is written, else it is not, and nothing deletes what stands there.
 * Used by {@link ForeignDevFiles} in Vite's process around the plugin's listener.
 *
 * @example
 * const guard = new HotFileWriteGuard('/repo/public/hot')
 * guard.begin() // the plugin's listener runs next
 * guard.end() // right after it
 */
export class HotFileWriteGuard {
  private readonly waiting: { path: string; write: () => void }[] = []
  private isUsual = false

  /** @param hotFile - The usual hot file. */
  constructor(private readonly hotFile: string) {}

  /** From now on a write of an address waits, unless it goes into the usual file. */
  begin(): void {
    const write: Write = (path, data, options) => {
      const isAddress =
        typeof path === 'string' &&
        typeof data === 'string' &&
        ADDRESS.test(data)
      if (!isAddress) return writeFileSync(path, data, options)
      if (this.isHotFile(path)) {
        this.isUsual = true
        return writeFileSync(path, data, options)
      }
      this.waiting.push({
        path: resolve(path),
        write: () => writeFileSync(path, data, options),
      })
    }
    replaceIn({ writeFileSync: write })
  }

  /**
   * Ends the wait. When the plugin keeps its hot file elsewhere, neither that file nor the fonts beside it are written or deleted by this process any more.
   */
  end(): void {
    replaceIn({ writeFileSync })
    if (this.isUsual) this.writeWaiting()
    else if (this.waiting.length > 0)
      this.block(
        this.waiting.flatMap(({ path }) => [
          path,
          join(dirname(path), basename(LARAVEL_FONTS_FILE)),
        ]),
      )
  }

  private writeWaiting(): void {
    for (const { write } of this.waiting)
      try {
        write()
      } catch {
        // The other plugin can no longer catch it, and an uncaught error would end Vite.
      }
  }

  /** The plugin writes its fonts a moment later, and deletes both files as Vite closes and as the process ends. */
  private block(paths: readonly string[]): void {
    const isBlocked = (path: unknown): boolean =>
      typeof path === 'string' && paths.includes(resolve(path))
    replaceIn({
      writeFileSync: ((path, data, options) => {
        if (!isBlocked(path)) writeFileSync(path, data, options)
      }) satisfies Write,
      rmSync: ((path, options) => {
        if (!isBlocked(path)) rmSync(path, options)
      }) satisfies typeof rmSync,
    })
  }

  /** The plugin names the file from the working directory, which can lead to it by another path. */
  private isHotFile(path: string): boolean {
    try {
      return (
        basename(path) === basename(this.hotFile) &&
        realpathSync(dirname(resolve(path))) ===
          realpathSync(dirname(this.hotFile))
      )
    } catch {
      // Its folder is not there yet, and `public` is.
      return false
    }
  }
}
