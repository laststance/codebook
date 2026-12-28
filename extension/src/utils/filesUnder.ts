/**
 * Lists the files that a value of a package's manifest names, under every subpath and condition.
 *
 * Called for `exports`, `main` and the fields beside them, by what looks for a package's built files or its sources.
 * @param target - A text, or an object or list of them.
 * @returns The texts as the manifest writes them, patterns (`./dist/*.js`) included.
 * @example filesUnder({ './a': { types: './a.d.ts', import: './a.mjs' } }) // => ['./a.d.ts', './a.mjs']
 */
export function filesUnder(target: unknown): string[] {
  if (typeof target === 'string') return [target]
  return typeof target === 'object' && target !== null
    ? Object.values(target).flatMap(filesUnder)
    : []
}
