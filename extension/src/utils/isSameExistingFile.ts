import { statSync } from 'node:fs'

/**
 * Says whether two paths name one existing file, by the file system's own identity (device and inode), never by spelling or case.
 *
 * Why it exists: `lldb-dap` may name a breakpoint's file under another spelling of the file Codebook asked for (a symlinked folder, `/tmp` against `/private/tmp`), and a file of the same name in another crate must not pass for it; on a case-sensitive volume `Foo.rs` and `foo.rs` are two files, so no case folding.
 * Called by {@link LldbSessionGate} when it decides whether a declared stop's breakpoint is bound in the stop's own file, and where a script of the Vite dev server is compared with a stop's file (an app may import `App.tsx` while the file is `app.tsx`, which macOS loads).
 * @param first - A path as `lldb-dap` reported it.
 * @param second - The canonical path Codebook placed the stop at.
 * @returns `true` when both spellings are equal, or both resolve to the same device and inode; `false` when either cannot be read (fail closed).
 * @example
 * isSameExistingFile('/tmp/repo/src/lib.rs', '/private/tmp/repo/src/lib.rs') // => true on macOS, where /tmp links to /private/tmp
 * isSameExistingFile('/repo/crates/a/src/lib.rs', '/repo/crates/b/src/lib.rs') // => false
 */
export function isSameExistingFile(first: string, second: string): boolean {
  if (first === second) return true
  try {
    const firstStatus = statSync(first, { bigint: true })
    const secondStatus = statSync(second, { bigint: true })
    return (
      firstStatus.dev === secondStatus.dev &&
      firstStatus.ino === secondStatus.ino
    )
  } catch {
    // A path that cannot be read names no file Codebook can vouch for.
    return false
  }
}
