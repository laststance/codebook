import { join } from 'node:path'

/**
 * Codebook's reader of values that runs inside a paused PHP (`src/assets/codebook-php-reader.php`): one expression, with a place for the question.
 * Why this module sits at the top of `src`: `dist/` lies beside `src/assets/` both in a checkout and in the installed extension, where every module is part of `dist/extension.js`.
 * Read by {@link askPhpReader} with its first question.
 * @example readFileSync(PHP_READER_PATH, 'utf8').startsWith('(static function') // => true
 */
export const PHP_READER_PATH = join(
  __dirname,
  '..',
  'src',
  'assets',
  'codebook-php-reader.php',
)
