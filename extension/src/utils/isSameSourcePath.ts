import { win32 } from 'node:path'

/**
 * Tells whether the debugger or the editor means the file Codebook means.
 * Why it exists: Codebook holds real paths (`C:\repo\a.ts`), while VS Code and its JavaScript debugger write the same Windows file with a small drive letter (`c:\repo\a.ts`), so on Windows an exact comparison never matched and no stop was ever reached. Elsewhere the paths are compared as they are.
 * Called wherever a path of a debug adapter's message meets a declared source: {@link OwnedRepositoryBreakpoint}, {@link selectCheckedNodeFrame}, {@link isAcknowledgedInSource}, {@link translateLibraryFrame} and the server run's pause check.
 * @param reported - The path the debugger or the editor gave; `undefined` when it gave none.
 * @param sourcePath - The path of the declared source.
 * @param platform - The system whose paths these are; this one unless a test names another.
 * @returns `true` for the same path, on Windows without regard to letter case and to the kind of slash.
 * @example
 * isSameSourcePath('c:\\repo\\a.ts', 'C:\\repo\\a.ts', 'win32') // => true
 * isSameSourcePath('/repo/A.ts', '/repo/a.ts', 'linux')         // => false
 */
export function isSameSourcePath(
  reported: string | undefined,
  sourcePath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform !== 'win32') return reported === sourcePath
  if (reported === undefined || sourcePath === undefined)
    return reported === sourcePath
  return (
    win32.normalize(reported).toLowerCase() ===
    win32.normalize(sourcePath).toLowerCase()
  )
}
