import { isSameExistingFile } from './isSameExistingFile'

/**
 * Tells whether two paths name one file although they may differ in letter case, proved by the file itself.
 *
 * Why it exists: on a file system without letter case an app may load `App.tsx` while the file is `app.tsx`, and the debugger then names the file as it was loaded; on one that tells the cases apart the two are different files. Called where a path the debugger or the page names is compared with a declared stop's file ({@link OwnedRepositoryBreakpoint}, {@link moduleLoadedInOtherCase}, {@link loadedServerPathOf}, {@link isViteServedCopyOfSource}).
 * @param first - One absolute path.
 * @param second - The other absolute path.
 * @param isSameFile - Whether two paths lead to one existing file; the file system's own answer unless a test stands in for it.
 * @returns `true` for equal paths, and for paths that differ in letter case only and lead to one existing file.
 * @example
 * isSameFileInAnyCase('/repo/src/App.tsx', '/repo/src/app.tsx') // => true on a file system without letter case
 * isSameFileInAnyCase('/repo/src/App.tsx', '/repo/src/app.tsx') // => false where they are two files, or only one exists
 */
export function isSameFileInAnyCase(
  first: string,
  second: string,
  isSameFile: (first: string, second: string) => boolean = isSameExistingFile,
): boolean {
  if (first === second) return true
  // The letters alone prove nothing: they only keep the file system from being asked about every other path.
  return (
    first.toLowerCase() === second.toLowerCase() && isSameFile(first, second)
  )
}
