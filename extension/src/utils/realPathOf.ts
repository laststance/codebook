import { realpathSync } from 'node:fs'

/**
 * Gives the real path of an existing file, as the disk spells it: macOS opens `lib.sh` for the name `Lib.sh` too, and the plain `realpathSync` keeps that name.
 * Called where a breakpoint's file is compared with the one a program runs ({@link BashBreakpoints}, {@link BashSourceReads}, {@link PhpBreakpoints}).
 * @param path - The path as the editor or the program names it.
 * @returns The real path, or `undefined` when there is no such file.
 * @example realPathOf('/tmp/repo/Lib.sh') // => '/private/tmp/repo/lib.sh'
 */
export function realPathOf(path: string): string | undefined {
  try {
    return realpathSync.native(path)
  } catch {
    return undefined
  }
}
