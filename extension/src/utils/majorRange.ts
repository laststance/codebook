/**
 * Words a list of supported major versions that has no hole.
 *
 * Why it exists: a refusal and the help name the same versions, and a list of nine numbers is slower to read than its two ends. Called where the supported majors of Vite, Expo and react-scripts are named.
 * @param majors - The supported majors, ascending and without a hole.
 * @returns The first and the last major.
 * @example
 * majorRange([4, 5, 6, 7, 8]) // => '4 to 8'
 */
export function majorRange(majors: readonly number[]): string {
  return `${Math.min(...majors)} to ${Math.max(...majors)}`
}
