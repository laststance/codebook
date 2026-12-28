import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { findPest, hasPest } from '../utils/findPest'
import { findPhpProject } from '../utils/findPhpProject'

import { folderWith } from './utils/folderWith'

/** The files by which an installed Pest is known, below a folder of packages. */
const installed = (
  version: string,
  { vendor = 'vendor', blocks = 'array', tia = false } = {},
): Record<string, string> => ({
  [`${vendor}/autoload.php`]: '<?php',
  [`${vendor}/pestphp/pest/src/Pest.php`]: `<?php\nfunction version(): string\n{\n    return '${version}';\n}\n`,
  [`${vendor}/pestphp/pest/src/Support/Str.php`]: `<?php public static function describe(${blocks} $describe, string $test): string {}`,
  ...(tia
    ? { [`${vendor}/pestphp/pest/src/Plugins/Tia.php`]: "<?php '--no-tia'" }
    : {}),
  [`${vendor}/phpunit/phpunit/src/Runner/Version.php`]:
    "<?php new VersionId('12.5.33', $path);",
})

const ASKS_FOR_PEST = '{"require-dev":{"pestphp/pest":"^4.0"}}'

/** Finds the Pest of the project `apps/till` with these files; a refusal reads as its reason and sentence. The test starts in the project's folder, or in the one below it that `from` names. */
async function findIn(
  context: TestContext,
  files: Record<string, string>,
  {
    testFile = 'tests/Unit/TillTest.php',
    from = '',
    hasConfiguration = true,
  } = {},
) {
  const repository = await folderWith(
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [`apps/till/${path}`, text]),
    ),
  )
  context.after(() => repository.dispose())
  const till = repository.at('apps/till')
  const place = {
    packageRoot: join(till, from),
    repository: repository.folder,
  }
  const found = await findPest(
    await findPhpProject(place, hasPest),
    {
      settings: [],
      ...(hasConfiguration
        ? {
            configuration: {
              path: join(till, 'phpunit.xml'),
              isFoundByItself: true,
            },
          }
        : {}),
    },
    join(till, testFile),
  ).catch((error: unknown) => {
    assert.ok(error instanceof StudyError)
    return `${String(error.details?.reason)}: ${error.message}`
  })
  return typeof found === 'string'
    ? found
    : JSON.parse(JSON.stringify(found).replaceAll(till, '<till>'))
}

// Value: protects=every ordinary project with Pest: whatever its release, and wherever Composer puts packages and programs; fails_when=only `vendor/bin` is looked at, or a release's own way to name tests or to leave them out is not known, so that no test or a stored result is given; no_claim=that this Pest runs (phpPestRunUnderXdebug.test.ts)
test('the Pest of a project is found where its composer.json puts it, with what its release does differently', async (context) => {
  // Act
  const usual = await findIn(context, {
    'composer.json': ASKS_FOR_PEST,
    'phpunit.xml': '<phpunit/>',
    'vendor/bin/pest': '<?php',
    'tests/Pest.php': '<?php',
    ...installed('3.4.0', { blocks: 'string' }),
  })
  const moved = await findIn(context, {
    'composer.json':
      '{"config":{"vendor-dir":"lib/packages","bin-dir":"{$vendor-dir}/programs"}}',
    'phpunit.dist.xml': '<phpunit/>',
    'lib/packages/programs/pest': '<?php',
    ...installed('5.5.0', { vendor: 'lib/packages', tia: true }),
    'tests/Unit/TillTest.php': '<?php',
  })

  // Assert
  assert.deepEqual(usual, {
    runner: 'pest',
    script: 'vendor/bin/pest',
    version: '12.5.33',
    options: [],
    pest: {
      version: '3.4.0',
      hasOneMethod: false,
      doesNameAllBlocks: false,
      canSkipUnchanged: false,
    },
  })
  assert.deepEqual(moved, {
    runner: 'pest',
    script: 'lib/packages/programs/pest',
    version: '12.5.33',
    options: [],
    pest: {
      version: '5.5.0',
      hasOneMethod: false,
      doesNameAllBlocks: true,
      canSkipUnchanged: true,
    },
  })
})

// Value: protects=a project that still tests with Pest 1, which names its tests by a rule of its own; fails_when=it is refused as too old, or taken for a later one, so that no stop counts as reached; no_claim=that it runs (phpPestRunUnderXdebug.test.ts)
test('Pest 1 is found as the one that runs every test in one method', async (context) => {
  // Act
  const found = await findIn(context, {
    'composer.json': ASKS_FOR_PEST,
    'phpunit.xml': '<phpunit/>',
    'vendor/bin/pest': '<?php',
    'tests/Pest.php': '<?php',
    ...installed('1.23.1'),
    'vendor/pestphp/pest/src/Support/Str.php': '<?php // describes nothing',
  })

  // Assert
  assert.deepEqual(found.pest, {
    version: '1.23.1',
    hasOneMethod: true,
    doesNameAllBlocks: false,
    canSkipUnchanged: false,
  })
})

// Value: protects=a project whose tests do not lie in `tests`: Pest looks for its Pest.php there, or ends at once when the folder is missing; fails_when=the base class and the helpers of Pest.php are not loaded, or no test runs; no_claim=a second Pest.php that the project's own command does not load
test('the folder of the tests is named to Pest where it would not look by itself', async (context) => {
  // Arrange
  const project = {
    'composer.json': ASKS_FOR_PEST,
    'phpunit.xml': '<phpunit/>',
    'vendor/bin/pest': '<?php',
    ...installed('4.7.8'),
  }

  // Act
  const folders = []
  for (const [files, testFile] of [
    [{ 'app/test/Pest.php': '<?php' }, 'app/test/Unit/TillTest.php'],
    [{ 'spec/TillTest.php': '<?php' }, 'spec/TillTest.php'],
    [
      { 'tests/Pest.php': '<?php', 'modules/a/tests/Pest.php': '<?php' },
      'modules/a/tests/TillTest.php',
    ],
    [{ 'tests/helper.php': '<?php' }, 'modules/a/tests/TillTest.php'],
  ] as const) {
    const found = await findIn(context, { ...project, ...files }, { testFile })
    folders.push(found.pest.testDirectory)
  }

  // Assert
  assert.deepEqual(folders, ['app/test', 'spec', undefined, undefined])
})

// Value: protects=a package whose packages are installed once in a folder above it, as repositories of several packages do; fails_when=it is refused as not installed, Pest looks for the package's Pest.php in the wrong folder, or a Pest 1, which finds its own files only from the folder it lies in, starts and ends with an error of its own; no_claim=that it runs
test('a package without packages of its own takes the Pest above it, and names its tests’ folder from there', async (context) => {
  // Arrange
  const files = {
    'composer.json': ASKS_FOR_PEST,
    'vendor/bin/pest': '<?php',
    'packages/tea/composer.json': '{}',
    'packages/tea/tests/Pest.php': '<?php',
    'packages/tea/spec/TeaTest.php': '<?php',
  }
  const from = 'packages/tea'

  // Act
  const found = await findIn(
    context,
    { ...files, ...installed('4.7.8'), 'tests/Pest.php': '<?php' },
    { from, testFile: 'packages/tea/tests/TeaTest.php' },
  )
  const without = await findIn(
    context,
    { ...files, ...installed('4.7.8') },
    { from, testFile: 'packages/tea/spec/TeaTest.php' },
  )
  const ofFirst = await findIn(
    context,
    { ...files, ...installed('1.23.1') },
    { from },
  )

  // Assert
  assert.deepEqual(
    [found.script, found.pest.testDirectory],
    ['../../vendor/bin/pest', 'packages/tea/tests'],
  )
  assert.equal(without.pest.testDirectory, 'packages/tea/spec')
  assert.equal(
    ofFirst,
    'pest: Pest 1.23.1 runs only in the folder that holds its packages. Declare `packageRoot: "apps/till"` for this test. Nothing of the project was run.',
  )
})

// Value: protects=a project without a phpunit.xml: Pest writes one into it for the time of a run, and a stopped run would leave it there; fails_when=a run of Codebook leaves a `.pest.xml` in the project; no_claim=a release that brings no configuration
test('a project without a PHPUnit configuration gets the one that Pest brings', async (context) => {
  // Act
  const found = await findIn(
    context,
    {
      'composer.json': ASKS_FOR_PEST,
      'vendor/bin/pest': '<?php',
      'vendor/pestphp/pest/resources/base-phpunit.xml': '<phpunit/>',
      'tests/Pest.php': '<?php',
      ...installed('5.5.0'),
    },
    { hasConfiguration: false },
  )

  // Assert
  assert.deepEqual(found.options, [
    '--configuration',
    '<till>/vendor/pestphp/pest/resources/base-phpunit.xml',
    '--bootstrap',
    '<till>/vendor/autoload.php',
  ])
})

// Value: protects=the learner reads what is missing before any question; fails_when=a fresh clone, a project without its development packages, one that does not use Pest and one with an old Pest get the same words, or the run starts; no_claim=that the command succeeds
test('a project without a Pest that Codebook can start is refused with what is missing', async (context) => {
  // Act
  const refusals = [
    await findIn(context, { 'composer.json': ASKS_FOR_PEST }),
    await findIn(context, {
      'composer.json': ASKS_FOR_PEST,
      'composer.lock': '{}',
      'vendor/autoload.php': '<?php',
    }),
    await findIn(context, { 'composer.json': '{"require-dev":[]}' }),
    await findIn(context, {
      'composer.json': ASKS_FOR_PEST,
      'vendor/bin/pest': '<?php',
      ...installed('2.2.0'),
    }),
    await findIn(context, {
      'composer.json': ASKS_FOR_PEST,
      'vendor/bin/pest': '<?php',
    }),
  ]

  // Assert
  const ran = 'Nothing of the project was run.'
  assert.deepEqual(refusals, [
    `dependencies-missing: "apps/till" has no \`vendor/bin/pest\`. Run \`composer update\` in that folder, then start again. ${ran}`,
    `dependencies-missing: The packages of "apps/till" are installed, but \`vendor/bin/pest\` is not there. If the development packages were left out, run \`composer install\` in that folder, then start again. ${ran}`,
    `pest: The composer.json of "apps/till" does not ask for pestphp/pest, and \`vendor/bin/pest\` is not there. Declare \`adapter: "phpunit"\` for a test class, or the \`packageRoot\` whose composer.json asks for Pest. ${ran}`,
    `pest: Codebook runs Pest 1, and Pest 2.2.1 or later; "apps/till" has Pest 2.2.0. ${ran}`,
    `pest: Codebook runs Pest 1, and Pest 2.2.1 or later; "apps/till" has one whose source does not name its version. ${ran}`,
  ])
})
