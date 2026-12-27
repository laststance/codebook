import { join } from 'node:path'

const ASSETS = join(__dirname, '..', 'src', 'assets')

/**
 * The PHP half of the line check ({@link readPhpCodeLines}): the script that has PHP compile files without running them, and a file whose line 5 holds code and whose line 4 holds none, which proves that the check works on this PHP.
 * Why this module sits at the top of `src`: `dist/` lies beside `src/assets/` both in a checkout and in the installed extension, where every module is part of `dist/extension.js`.
 * @example spawn('php', ['-n', PHP_LINE_CHECK.script, PHP_LINE_CHECK.knownFile, '/shop/src/Cart.php'])
 */
export const PHP_LINE_CHECK = {
  script: join(ASSETS, 'codebook-php-lines.php'),
  knownFile: join(ASSETS, 'codebook-php-lines-known.php'),
  knownCodeLine: 5,
  knownEmptyLine: 4,
} as const
