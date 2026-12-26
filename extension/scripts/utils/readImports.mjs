import { readdir, readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'

/** The folders whose files a test or the shipped code can reach. */
const FOLDERS = ['src', 'skills', 'scripts']
const SOURCE_FILE = /\.(?:ts|mjs)$/
/** A relative path in quotes. Not only of an import: the editor tests name the compiled file they load (`'../studyWorkspace.js'`) as plain text. */
const RELATIVE_PATH = /['"`](\.{1,2}\/[^'"`\n$]+)['"`]/g
/** What only the type checker reads: `import type … from`, `typeof import('…')` and `import('…').Name`. The compiled file does not load these, so a test does not run the file they name. */
const TYPE_IMPORTS =
  /\b(?:import|export) type\b[^'"]*?from\s*['"][^'"]+['"]|\btypeof import\(\s*['"][^'"]+['"]\s*\)|\bimport\(\s*['"][^'"]+['"]\s*\)\.[A-Z]\w*/g

/**
 * Reads which files of the extension each source, skill and script file names by a relative path.
 *
 * Why: the mutation run picks the tests nearest to a changed file, and Fallow's plan tells only which tests reach it, not from how far.
 * Called by `scripts/run-mutation.mjs` for {@link chooseMutationTests}.
 * @param extension - The folder that holds `src`, `skills` and `scripts`.
 * @returns The named files by the path of the file that names them, relative to the extension with forward slashes.
 * @example
 * (await readImports('/repo/extension')).get('src/tests/oneLineText.test.ts') // => ['src/utils/oneLineText.ts']
 */
export async function readImports(extension) {
  const listed = await Promise.all(
    FOLDERS.map(async (folder) =>
      (await readdir(join(extension, folder), { recursive: true })).map(
        (path) => posix.join(folder, path.replaceAll('\\', '/')),
      ),
    ),
  )
  const files = listed.flat().filter((path) => SOURCE_FILE.test(path))
  const known = new Set(files)
  const targetOf = (file, name) => {
    const path = posix.join(posix.dirname(file), name)
    return [
      path,
      `${path}.ts`,
      path.replace(/\.js$/, '.ts'),
      `${path}/index.ts`,
    ].find((candidate) => known.has(candidate))
  }
  return new Map(
    await Promise.all(
      files.map(async (file) => {
        const text = (await readFile(join(extension, file), 'utf8')).replace(
          TYPE_IMPORTS,
          '',
        )
        const targets = [...text.matchAll(RELATIVE_PATH)]
          .map(([, name]) => targetOf(file, name))
          .filter((target) => target !== undefined)
        return [file, [...new Set(targets)]]
      }),
    ),
  )
}
