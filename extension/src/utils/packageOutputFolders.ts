import { posix } from 'node:path'

import { filesUnder } from './filesUnder'

/** The folders most builds write to, looked into whatever the manifest names. */
const COMMON_OUTPUT_FOLDERS = ['build', 'dist', 'lib']

/**
 * Lists the folders of a package that hold what its build writes, by the files its manifest says an import loads.
 *
 * Why it exists: a stop in a library's source is tied to the build by the source maps beside the built files, and every project names its output folder as it likes. The fields a package manager puts in place when it publishes (`publishConfig`) count too, because a workspace often points `main` at its source. Called by the discovery of a library's build maps.
 * @param manifest - The parsed `package.json`; anything else names no file.
 * @returns The folders relative to the package, each once; `''` for files that lie beside `package.json` itself.
 * @example
 * packageOutputFolders({ exports: './out/index.js', types: './types/index.d.ts' }) // => ['build', 'dist', 'lib', 'out', 'types']
 * packageOutputFolders({ main: 'index.js' }) // => ['build', 'dist', 'lib', '']
 */
export function packageOutputFolders(manifest: unknown): string[] {
  const entriesOf = (fields: unknown): string[] =>
    ['exports', 'module', 'main', 'browser', 'types', 'typings'].flatMap(
      (field) => filesUnder(Reflect.get(Object(fields), field)),
    )
  const files = [
    ...entriesOf(manifest),
    ...entriesOf(Reflect.get(Object(manifest), 'publishConfig')),
  ]
  const folders = files
    .map((file) => posix.normalize(file.replaceAll('\\', '/')))
    // An address outside the package names nothing its own build writes.
    .filter((file) => !file.startsWith('../') && !file.startsWith('/'))
    .map((file) => (file.includes('/') ? (file.split('/', 1)[0] ?? '') : ''))
  return [...new Set([...COMMON_OUTPUT_FOLDERS, ...folders])]
}
