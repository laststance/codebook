import { join } from 'node:path'

/**
 * The script by which Codebook asks the learner's PHP about itself and about the project's files before a test may run (`src/assets/codebook-php-check.php`).
 * Why this module sits at the top of `src`: as {@link BASH_DEBUG_HELPER}, `dist/` lies beside `src/assets/` both in a checkout and in the installed extension.
 * Read by {@link askPhpCheck}.
 * @example spawn('php', [PHP_CHECK_SCRIPT, 'installation'])
 */
export const PHP_CHECK_SCRIPT = join(
  __dirname,
  '..',
  'src',
  'assets',
  'codebook-php-check.php',
)
