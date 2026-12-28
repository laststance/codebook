import { z } from 'zod'

import {
  PHP_SUPERGLOBALS,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
} from './constants'

/** A name of PHP: a letter or `_`, then also digits; PHP takes every character beyond ASCII for a letter. */
export const PHP_NAME = String.raw`[A-Za-z_\u{80}-\u{10ffff}][\w\u{80}-\u{10ffff}]*`

/** A variable, then up to three members: `->name`, `['key']` or `[0]`. A quote or a backslash in a key is written `\'` or `\\`, as in PHP. */
const PHP_INSPECTION_PATH = new RegExp(
  String.raw`^\$${PHP_NAME}(?:->${PHP_NAME}|\[(?:0|-?[1-9]\d*)\]|\['(?:[^'\\\p{Cc}]|\\['\\])*'\]){0,3}$`,
  'u',
)

/** A path that begins with one of {@link PHP_SUPERGLOBALS}. */
const PHP_SUPERGLOBAL_PATH = new RegExp(
  String.raw`^\$(?:${PHP_SUPERGLOBALS.join('|')})(?![\w\u{80}-\u{10ffff}])`,
  'u',
)

/** What a chat reads about the inspections of a PHP stop, in the schemas of `codebook://help/php-test` and of a `laravel-dev` run. */
export const PHP_INSPECTIONS_DESCRIPTION =
  'Every stop needs at least one inspection with mode "value" and required true. A path is a variable of the paused function (`$sum`, `$this`), then up to three members: a property `->title`, an array key `[\'title\']` or an index `[0]`. It is looked up in what the program holds and never run: no call, no getter, no property hook, no `__get`, no static member. `$_SERVER`, `$_ENV`, `$_SESSION` and the other superglobals of PHP are not read. A private or protected property is read as well. Values are read before the stop\'s line runs, so a variable that this line sets is not set yet: require one set above it, or declare the stop on a later line. An array reads as its size and an object as its class, so require one of their members. Mode "type" reads null, bool, int, float, string, array, resource, the class of an object, or uninitialized.'

/**
 * A path to a value of a paused PHP function, which is looked up and never evaluated.
 *
 * Why it exists: a stop of a `php-test` run and a PHP stop of a `laravel-dev` run name values alike, and a saved study keeps such a path as the key of its fact.
 * Read by {@link phpTestConfigSchema}, {@link laravelRepositoryConfigSchema} and {@link configuredFactPathSchema}.
 * @example phpInspectionPathSchema.parse("$data['title']") // => "$data['title']"
 */
export const phpInspectionPathSchema = z
  .string()
  .min(1)
  .max(REPOSITORY_INSPECTION_PATH_LIMIT_CHARS)
  .regex(
    PHP_INSPECTION_PATH,
    "Use a variable such as `$sum`, with up to three members, such as `$data['title']`, `$this->total` or `$lines[0]->name`.",
  )
  .refine(
    (path) => !PHP_SUPERGLOBAL_PATH.test(path),
    'Codebook does not read $_SERVER, $_ENV, $_COOKIE, $_SESSION and the other superglobals of PHP, which hold secrets. Use the variable the paused function has the value in.',
  )
