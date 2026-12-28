/** Words of an import that are no part of a module's path. */
const IMPORT_WORDS: ReadonlySet<string> = new Set(
  'import use using from static pub crate self super'.split(' '),
)

/** A name an import statement brings in: how this source calls it, what its module calls it, and the module it comes from. */
type ImportEntry = { local: string; original: string; path: string[] }

/** Lists the words of a path. @example wordsOf('crate::limits') // => ['crate', 'limits'] */
const wordsOf = (path: string): string[] => path.match(/[\w$]+/g) ?? []

/** Reads one name of an import, with `as` when it is renamed, behind the path of its group. Called by {@link importEntriesOf}. @returns `undefined` for blanks. @example entryOf(['limits'], ' MOST as ROWS') // => { local: 'ROWS', original: 'MOST', path: ['limits'] } */
function entryOf(
  behind: readonly string[],
  piece: string,
): ImportEntry | undefined {
  const [target = '', alias = ''] = piece.split(/\bas\b/)
  const words = wordsOf(target)
  const original = words.pop()
  return original === undefined
    ? undefined
    : {
        local: wordsOf(alias)[0] ?? original,
        original,
        path: [...behind, ...words],
      }
}

/** Lists what an import statement brings in, each name of a group with the path the group stands behind. Called by {@link importedModulePath} and {@link importedPathsOf}. @example importEntriesOf('use crate::{a::X, b::X as Y};') // => [{ local: 'X', original: 'X', path: ['use', 'crate', 'a'] }, { local: 'Y', original: 'X', path: ['use', 'crate', 'b'] }] */
function importEntriesOf(statement: string): ImportEntry[] {
  const entries: ImportEntry[] = []
  // Python names the module first: what follows its `import` is a group without a bracket.
  const [head = '', pythonModule = ''] =
    /^\s*from\s+([\w.]*)\s*import\b/.exec(statement) ?? []
  /** The path to where each open group began, the statement itself first. */
  const groups: string[][] = [wordsOf(pythonModule)]
  // A piece is a name with its path, up to a bracket or a comma, and that sign.
  for (const [, piece = '', sign] of statement
    .slice(head.length)
    .matchAll(/([^{}(),]*)([{}(),]|$)/g)) {
    const behind = groups.at(-1) ?? []
    // The words before a bracket lead to its group.
    if (sign === '{' || sign === '(') {
      groups.push([...behind, ...wordsOf(piece)])
      continue
    }
    const entry = entryOf(behind, piece)
    if (entry) entries.push(entry)
    if (sign === '}' || sign === ')') groups.pop()
  }
  return entries
}

/**
 * Names the module an import statement takes a name from, as the parts of its path. The other names of a group (`{COLUMNS, ROWS}`) are no part of it, and a name that is renamed (`ROWS as OLD_ROWS`) counts under its new name alone.
 * Called by {@link definitionsOfQuotedNames} for a source of another language than JavaScript, to tell the module a name comes from from another one that declares the same name.
 * @param statement - The whole statement on one line.
 * @param name - The name as the source uses it.
 * @returns The parts, empty for a module without a path of its own (`use crate::ROWS`); `undefined` when the statement does not bring in the name.
 * @example
 * importedModulePath('use crate::limits::{COLUMNS, ROWS};', 'ROWS') // => ['limits']
 * importedModulePath('from app.limits import ROWS', 'ROWS')         // => ['app', 'limits']
 */
export function importedModulePath(
  statement: string,
  name: string,
): string[] | undefined {
  return importEntriesOf(statement)
    .find(({ local }) => local === name)
    ?.path.filter((part) => !IMPORT_WORDS.has(part))
}

/**
 * Lists what an import statement brings in, each as the parts of its path with its own name last. The path of a module (`import app.limits`) and that of a name in one (`from app.limits import ROWS`) look alike, so whoever asks tries both.
 * Called by {@link importedModuleSources} for the files a source of another language than JavaScript and Rust uses.
 * @param statement - The whole statement on one line, without its texts.
 * @returns The paths in the order of the statement.
 * @example
 * importedPathsOf('from app.limits import ROWS, COLUMNS') // => [['app', 'limits', 'ROWS'], ['app', 'limits', 'COLUMNS']]
 * importedPathsOf('import com.acme.db.Users;')            // => [['com', 'acme', 'db', 'Users']]
 */
export function importedPathsOf(statement: string): string[][] {
  return importEntriesOf(statement)
    .map(({ original, path }) =>
      [...path, original].filter((part) => !IMPORT_WORDS.has(part)),
    )
    .filter((path) => path.length > 0)
}
