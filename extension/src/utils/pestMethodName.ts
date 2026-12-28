import { PEST_METHOD_PREFIX } from '../constants'

/**
 * Gives the name of the method that Pest makes for a test: PHPUnit knows a running test by it.
 *
 * Why it exists: a stop counts only while the chosen test runs, and the running test tells its method, never the sentence the file declares.
 * Called by {@link planPhpTestExecution}. The rule is that of `Pest\Support\Str::evaluable` since {@link PEST_MINIMUM_VERSION}.
 *
 * @param reportedName - The test's name as Pest has it ({@link findPestTest}).
 * @returns The method's name.
 * @example pestMethodName('it adds two_prices (late)') // => '__pest_evaluable_it_adds_two__prices__late_'
 */
export function pestMethodName(reportedName: string): string {
  const code = reportedName.replaceAll('_', '__').replaceAll(' ', '_')
  // PHP takes every character beyond ASCII for a letter.
  return `${PEST_METHOD_PREFIX}${code.replace(/[^A-Za-z0-9_\u{80}-\u{10ffff}]/gu, '_')}`
}
