import { z } from 'zod'

import {
  CONFIGURED_OBSERVATION_LIMIT,
  PHP_TEST_ADAPTERS,
  PHP_TEST_NAME_LIMIT_CHARS,
} from './constants'
import { lldbStopInspectionsSchema } from './lldbStopInspectionsSchema'
import { nodePackageRootSchema } from './nodeLaunchSchemas'
import { nodeTestStopSchema } from './nodeTestConfigSchemas'
import {
  phpInspectionPathSchema,
  PHP_INSPECTIONS_DESCRIPTION,
  PHP_NAME,
} from './phpInspectionPathSchema'
import {
  repositoryBookSelectionSchema,
  repositorySourceStopSchema,
} from './repositoryConfigSchemas'
import { repositoryPathSchema } from './sourceSchemas'
import { addConfigurationSizeIssue } from './utils/addConfigurationSizeIssue'
import { addStopInspectionIssues } from './utils/addStopInspectionIssues'

const PHP_METHOD_NAME = new RegExp(`^${PHP_NAME}$`, 'u')
const phpSourcePathSchema = repositoryPathSchema.refine(
  (path) => path.endsWith('.php'),
  'Select a PHP source file ending with ".php".',
)

const phpStopSchema = repositorySourceStopSchema.extend({
  path: phpSourcePathSchema,
})

const phpStopInspectionsSchema = lldbStopInspectionsSchema(
  phpInspectionPathSchema,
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
 * Bounds one run of a PHP test of the opened repository (`profile: "php-test"`, `adapter: "phpunit"` or `"pest"`) before the learner is asked or anything of the project runs.
 *
 * Why it exists: the declaration names a test by its file and its method or title and the lines to pause on, and nothing that is itself a command: no option of PHP, PHPUnit or Pest, no environment.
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
      .enum(PHP_TEST_ADAPTERS)
      .describe(
        "What starts the test, as the project calls it. `phpunit`: PHPUnit from Composer's packages, by a script of the project, through Symfony's simple-phpunit or as a phar. `pest`: `pest` in Composer's folder for programs (`vendor/bin`, or what `bin-dir` names), for tests written with `it()` and `test()` and for the PHPUnit classes of a project that uses Pest. Codebook's own debugger pauses either through the machine's Xdebug 3.",
      ),
    book: repositoryBookSelectionSchema,
    packageRoot: nodePackageRootSchema.describe(
      'The folder the test starts in, relative to the repository: "." or a folder such as "apps/api". It is the one that holds the project\'s `composer.json`. When its packages are installed in a folder above it, as in a repository with one `vendor` folder, that PHPUnit or Pest is taken.',
    ),
    testFile: phpSourcePathSchema
      .refine(
        (path) => !path.startsWith('-'),
        'The path cannot begin with "-".',
      )
      .describe(
        "Repository-relative path of the test's file, below packageRoot. Of a PHPUnit file the class runs whose name the file has. It need not be cited itself: a stop may lie in the code under test.",
      ),
    testName: z
      .string()
      .min(1)
      .max(PHP_TEST_NAME_LIMIT_CHARS)
      .regex(/^\P{Cc}+$/u, 'Write the name of the test on one line.')
      .describe(
        "Of a PHPUnit class the method alone, such as `testTotal`. Of a Pest file the title as the file writes it, such as `adds two prices` for `it('adds two prices', …)`; where several tests have that title, the name Pest reports, behind the titles of the `describe` blocks: `a closed till → it adds two prices`. A test with a data provider or a dataset runs all its rows; a stop is shown in the first one that reaches it.",
      ),
    expectedExitCode: z
      .number()
      .int()
      .min(0)
      .max(255)
      .default(0)
      .describe(
        'The exit code the test run should end with: 0 unless the article explains a failing test (1) or an error (2). Another code does not fail the run; the result names both.',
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
    if (
      configuration.adapter === 'phpunit' &&
      !PHP_METHOD_NAME.test(configuration.testName)
    )
      context.addIssue({
        code: 'custom',
        path: ['testName'],
        message:
          'Use the name of the test method alone, such as `testTotal`, without its class or a data set. A test written with `it()` or `test()` needs `adapter: "pest"`.',
      })
    if (!isBelow(configuration.packageRoot, configuration.testFile))
      context.addIssue({
        code: 'custom',
        path: ['testFile'],
        message: `testFile has to lie below packageRoot "${configuration.packageRoot}".`,
      })
  })

/** A parsed `php-test` declaration. */
export type PhpTestConfiguration = z.infer<typeof phpTestConfigSchema>
