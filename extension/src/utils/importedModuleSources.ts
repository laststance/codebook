import { posix } from 'node:path'

import { codeOnlyLines } from './codeOnlyLines'
import { importedPathsOf } from './importedModulePath'
import { importStatementsOf } from './importStatementsOf'

/** Gives a file's path as an import can write it: without its extension and the file that stands for a folder of Python, in lower case, because PHP writes `App\Models` for `app/Models`. Called by {@link importedModuleSources}. @example modulePathOf('app/db/__init__.py') // => '/app/db' */
const modulePathOf = (path: string): string =>
  `/${path.replace(/(?:\/__init__)?\.\w+$/, '')}`.toLowerCase()

/** Counts the folders two paths begin with alike. Called by {@link nearestTo}. @example sharedFolders('app/web/a.py', 'app/db/b.py') // => 1 */
function sharedFolders(first: string, second: string): number {
  const others = posix.dirname(second).split('/')
  const folders = posix.dirname(first).split('/')
  const end = folders.findIndex((folder, index) => folder !== others[index])
  return end < 0 ? folders.length : end
}

/** Keeps the files that share the most folders with a path. Called by {@link importedModuleSources}. @example nearestTo('app/web/a.py', [appLimits, otherLimits]) // => [appLimits] */
function nearestTo<Source extends { path: string }>(
  path: string,
  sources: readonly Source[],
): Source[] {
  const shared = sources.map((source) => sharedFolders(source.path, path))
  const most = Math.max(...shared)
  return sources.filter((_, index) => shared[index] === most)
}

/**
 * Finds the indexed files that a source imports, in a language whose import writes the path of a module with dots or backslashes (Python, Java, Kotlin, Scala, C#, PHP).
 *
 * Where a project keeps its modules (`src/main/java`, `src/`, `app/`) is written in no import, so a file counts when its path ends as the import says; of several, those nearest to the source. A module of one word alone (`import limits`) has to stand beside the source or in a folder around it, or every package of that name would be found.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for a source a question names, and for the definitions of the names it uses. JavaScript follows {@link followedImport} and Rust {@link rustModuleImportCandidates}.
 *
 * @param source - The importing source.
 * @param candidates - Every source that may be quoted.
 * @returns The files, each once, in the order of the imports; none for a package from outside.
 * @example
 * importedModuleSources({ path: 'app/web/rows.py', lines: ['from app.limits import ROWS'] }, candidates)
 * // => [the source of app/limits.py]
 */
export function importedModuleSources<Source extends { path: string }>(
  source: { path: string; lines: readonly string[] },
  candidates: readonly Source[],
): Source[] {
  const extension = posix.extname(source.path).toLowerCase()
  const modules = candidates.filter(
    ({ path }) =>
      path !== source.path && posix.extname(path).toLowerCase() === extension,
  )
  const sourceFolder = `${posix.dirname(modulePathOf(source.path))}/`
  const isAround = (modulePath: string): boolean =>
    sourceFolder.startsWith(`${posix.dirname(modulePath)}/`.replace('//', '/'))
  const modulesNamed = (parts: readonly string[]): Source[] => {
    const ending = `/${parts.join('/')}`.toLowerCase()
    return modules.filter(({ path }) => {
      const modulePath = modulePathOf(path)
      return (
        modulePath.endsWith(ending) &&
        (parts.length > 1 || isAround(modulePath))
      )
    })
  }
  const imported = importStatementsOf(
    codeOnlyLines(source.lines, source.path),
  ).flatMap(importedPathsOf)
  return [
    ...new Set(
      imported.flatMap((path) => {
        // The whole path names a module, or a name inside the module before it.
        const named = [path, path.slice(0, -1)]
          .filter((parts) => parts.length > 0)
          .map(modulesNamed)
          .find((sources) => sources.length > 0)
        return nearestTo(source.path, named ?? [])
      }),
    ),
  ]
}
