/**
 * Writes the path of a test file as the glob with which Vitest's `--exclude` leaves out that file alone, whatever glob characters its folders carry.
 * Why it exists: Vitest selects files by a part of their path, so a run of `a.test.ts` also selects `a.test.tsx`; Codebook excludes every other file by its path. In a glob `\` escapes the next character, so a Windows path separates its folders with `/` there: with its own `\` escaped, Vitest 5.1.1 on Windows left no file out (seen on Windows 11, 2026-12-26).
 * Called by {@link prepareNodeTestLaunch} for each other file that the cited file's filter selects.
 * @param path - The absolute path of the test file to leave out.
 * @param platform - The system whose path this is; this one unless a test names another.
 * @returns The glob that names this file only.
 * @example
 * vitestExcludeGlob('/r/app/[id]/a.test.ts', 'linux')       // => '/r/app/\\[id\\]/a.test.ts'
 * vitestExcludeGlob('C:\\r\\app\\[id]\\a.test.ts', 'win32') // => 'C:/r/app/\\[id\\]/a.test.ts'
 */
export function vitestExcludeGlob(
  path: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const separated = platform === 'win32' ? path.replaceAll('\\', '/') : path
  return separated.replace(/[\\*?[\]{}()!+@]/g, '\\$&')
}
