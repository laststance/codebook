/** The fields of a package's manifest that name the files an import of it loads. */
type EntryManifest = { exports?: unknown; module?: unknown; main?: unknown }

/** A file that runs: what a build writes, as against a stylesheet, a type declaration or a manifest. */
const SCRIPT_FILE = /\.[cm]?js$/

/** Lists the files below an `exports` value, under every subpath and condition. @example filesUnder({ './a': { types: './a.d.ts', import: './a.mjs' } }) // => ['./a.d.ts', './a.mjs'] */
function filesUnder(target: unknown): string[] {
  if (typeof target === 'string') return [target]
  return typeof target === 'object' && target !== null
    ? Object.values(target).flatMap(filesUnder)
    : []
}

/**
 * Lists the scripts a package's manifest declares as what its imports load.
 *
 * Why it exists: a package of the repository whose declared scripts do not exist was not built. Called by {@link missingDependencySentenceOf}.
 * @param manifest - The package's `package.json`.
 * @returns The files as the manifest writes them; empty for a manifest that names no script, or names them by a pattern only.
 * @example
 * declaredEntryFiles({ exports: { './plugin': { import: './dist/plugin.mjs' }, './*': './dist/*.mjs' } }) // => ['./dist/plugin.mjs']
 * declaredEntryFiles({ main: 'dist/index.js' }) // => ['dist/index.js']
 */
export function declaredEntryFiles(manifest: EntryManifest): string[] {
  const { exports, module, main } = manifest
  return filesUnder(exports === undefined ? [module, main] : exports).filter(
    (file) => SCRIPT_FILE.test(file) && !file.includes('*'),
  )
}
