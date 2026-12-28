import { IMPORT_LINE } from './quotedNamesOf'

/** Joins the lines of an import that lists its names in brackets. Called by {@link importStatementsOf}. @example importStatementAt(['from a import (', '  ROWS,', ')'], 0) // => 'from a import (   ROWS, )' */
function importStatementAt(
  codeLines: readonly string[],
  first: number,
): string {
  let statement = codeLines[first]!
  for (
    let line = first + 1;
    line < codeLines.length &&
    (statement.match(/[({]/g) ?? []).length >
      (statement.match(/[)}]/g) ?? []).length;
    line++
  )
    statement += ` ${codeLines[line]!}`
  return statement
}

/**
 * Lists the import statements of a source of any language, each on one line.
 * Called by {@link definitionsOfQuotedNames} to tell where a name comes from, and by {@link importedModuleSources} for the files a source uses.
 * @param codeLines - The source's lines without comments and texts ({@link codeOnlyLines}).
 * @returns The statements in order.
 * @example importStatementsOf(['use crate::{', '    a::X,', '};', 'run();']) // => ['use crate::{     a::X, };']
 */
export function importStatementsOf(codeLines: readonly string[]): string[] {
  return codeLines.flatMap((code, index) =>
    IMPORT_LINE.test(code) ? [importStatementAt(codeLines, index)] : [],
  )
}
