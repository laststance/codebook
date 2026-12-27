import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  PHP_SUPERGLOBALS,
  PHP_TEST_NAME_LIMIT_CHARS,
  REPOSITORY_INSPECTION_PATH_LIMIT_CHARS,
} from './constants'
import { lldbStopInspectionsSchema } from './lldbStopInspectionsSchema'
import { nodePackageRootSchema } from './nodeLaunchSchemas'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { repositoryPathSchema } from './sourceSchemas'
import { addConfigurationSizeIssue } from './utils/addConfigurationSizeIssue'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

/** A name of PHP: a letter or `_`, then also digits; PHP takes every character beyond ASCII for a letter. */
const PHP_NAME = String.raw`[A-Za-z_\u{80}-\u{10ffff}][\w\u{80}-\u{10ffff}]*`
const PHP_TEST_NAME = new RegExp(`^${PHP_NAME}$`, 'u')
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

/** What a chat reads about the inspections of a PHP stop, in the `codebook://help/php-test` schema. */
const PHP_INSPECTIONS_DESCRIPTION =
  'Every stop needs at least one inspection with mode "value" and required true. A path is a variable of the paused function (`$sum`, `$this`), then up to three members: a property `->title`, an array key `[\'title\']` or an index `[0]`. It is looked up in what the program holds and never run: no call, no getter, no property hook, no `__get`, no static member. `$_SERVER`, `$_ENV`, `$_SESSION` and the other superglobals of PHP are not read. A private or protected property is read as well. Values are read before the stop\'s line runs, so a variable that this line sets is not set yet: require one set above it, or declare the stop on a later line. An array reads as its size and an object as its class, so require one of their members. Mode "type" reads null, bool, int, float, string, array, resource, the class of an object, or uninitialized.'

const phpSourcePathSchema = repositoryPathSchema.refine(
  (path) => path.endsWith('.php'),
  'Select a PHP source file ending with ".php".',
)

const phpStopSchema = repositorySourceStopSchema.extend({
  path: phpSourcePathSchema,
})

const phpStopInspectionsSchema = lldbStopInspectionsSchema(
  z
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
    ),
  PHP_INSPECTIONS_DESCRIPTION,
)

const phpAdditionalStopSchema = nodeTestStopSchema.extend({
  path: phpSourcePathSchema,
  inspections: phpStopInspectionsSchema,
})

/** Tells whether a file lies in a folder, both named from the repository's root. @example isBelow('apps/api', 'apps/api/tests/ATest.php') // => true */
function isBelow(folder: string, file: string): boolean {
  return folder === '.' || file.startsWith(`${folder}/`)
}

/**
 * Bounds one run of a PHPUnit test of the opened repository (`profile: "php-test"`, `adapter: "phpunit"`) before the learner is asked or anything of the project runs.
 *
 * Why it exists: the declaration names a test by its file and method and the lines to pause on, and nothing that is itself a command: no option of PHP or PHPUnit, no environment.
 * Called by `StudyService` when starting a `php-test` run and when the run is planned.
 *
 * @example
 * ```ts
 * phpTestConfigSchema.parse({ version: 1, adapter: 'phpunit', book, testFile: 'tests/CartTest.php', testName: 'testTotal', source, inspections })
 * // => { …, packageRoot: '.', expectedExitCode: 0 }
 * ```
 */
export const phpTestConfigSchema = z
  .strictObject({
    version: z.literal(1),
    adapter: z
      .literal('phpunit')
      .describe(
        "PHPUnit as the project has it: `vendor/bin/phpunit`, or `./phpunit` where that file calls Symfony's simple-phpunit. Codebook's own debugger pauses it through the machine's Xdebug 3. Pest is not supported in this version.",
      ),
    book: repositoryBookSelectionSchema,
    packageRoot: nodePackageRootSchema.describe(
      'The folder PHPUnit starts in, relative to the repository: "." or a folder such as "apps/api". It holds `vendor/bin/phpunit` or `./phpunit`.',
    ),
    testFile: phpSourcePathSchema
      .refine(
        (path) => !path.startsWith('-'),
        'The path cannot begin with "-".',
      )
      .describe(
        "Repository-relative path of the test's file, below packageRoot. PHPUnit runs the class whose name the file has. It need not be cited itself: a stop may lie in the code under test.",
      ),
    testName: z
      .string()
      .min(1)
      .max(PHP_TEST_NAME_LIMIT_CHARS)
      .regex(
        PHP_TEST_NAME,
        'Use the name of the test method alone, such as `testTotal`, without its class or a data set.',
      )
      .describe(
        'The test method. One with a data provider runs all its data sets; a stop is shown in the first one that reaches it.',
      ),
    expectedExitCode: z
      .number()
      .int()
      .min(0)
      .max(255)
      .default(0)
      .describe(
        'The exit code PHPUnit should end with: 0 unless the article explains a failing test (1) or an error (2). Another code does not fail the run; the result names both.',
      ),
    source: phpStopSchema,
    inspections: phpStopInspectionsSchema,
    additionalStops: z
      .array(phpAdditionalStopSchema)
      .max(CONFIGURED_OBSERVATION_LIMIT - 1)
      .optional(),
  })
  .superRefine((configuration, context) => {
    addStopInspectionIssues(configuration, context)
    addConfigurationSizeIssue(configuration, context, 'PHP test')
    if (!isBelow(configuration.packageRoot, configuration.testFile))
      context.addIssue({
        code: 'custom',
        path: ['testFile'],
        message: `testFile has to lie below packageRoot "${configuration.packageRoot}".`,
      })
  })

/** A parsed `php-test` declaration. */
export type PhpTestConfiguration = z.infer<typeof phpTestConfigSchema>
