import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import type { ReadPhpCodeLines } from '../phpDebugTypes'
import { PhpRunSecrets } from '../phpRunSecrets'
import { planPhpTestExecution } from '../utils/planPhpTestExecution'

import { folderWith } from './utils/folderWith'
import { CART_PROJECT, declarationFor } from './utils/phpCartProject'
import { acceptedPhp, type PhpAnswers, standInPhp } from './utils/standInPhp'

/** Plans a run over the usual project with these changes; a refusal reads as its code, its reason and its sentence. */
async function plan(
  context: TestContext,
  options: {
    files?: Record<string, string>
    answers?: (folder: string) => PhpAnswers
    declares?: Record<string, unknown>
    readCodeLines?: ReadPhpCodeLines
  } = {},
) {
  const files = { ...CART_PROJECT, ...options.files }
  const project = await folderWith(files)
  context.after(() => project.dispose())
  const php = await standInPhp(options.answers)
  context.after(() => php.dispose())
  const before = readdirSync(project.folder, { recursive: true })
  const answer = await planPhpTestExecution({
    workspace: project.folder,
    configuration: declarationFor(files['src/Cart.php'], options.declares),
    environment: { PATH: php.path },
    secrets: new PhpRunSecrets((text) => text, 'f00dfeed'.repeat(4)),
    readCodeLines:
      options.readCodeLines ??
      (async (_compiler, { lines }) => ({ codeLines: [...lines] })),
    signal: context.signal,
  }).catch((error: unknown) => {
    assert.ok(error instanceof StudyError)
    assert.equal(error.details?.sideEffects, 'none')
    return `${error.code} ${String(error.details?.reason)}: ${error.message}`
      .replaceAll(project.folder, '<repo>')
      .replaceAll(php.folder, '<php>')
  })
  assert.deepEqual(readdirSync(project.folder, { recursive: true }), before)
  return { answer, project, php }
}

const refused = (reason: string, sentence: string): string =>
  `PHP_TEST_SOURCE_REFUSED ${reason}: ${sentence} Nothing of the project was run.`

/** The answer about a test file with these classes. */
const classes =
  (
    declared: Array<Record<string, unknown>>,
    hasPestTests = false,
  ): (() => PhpAnswers) =>
  () => ({
    'test-file': {
      classes: declared.map((given) => ({
        isAbstract: false,
        hasParent: true,
        methods: ['testTotal'],
        mayInheritTests: false,
        ...given,
      })),
      hasPestTests,
    },
  })

// Value: protects=a run knows its PHP, its PHPUnit, the test's class and the real files of its stops before the learner is asked, and PHP is asked about lines only, with the settings that change how it reads a file; fails_when=a link leads the run to another file, or the lines are asked of another PHP; no_claim=what PHP answers
test('a test and its stops are checked before the learner is asked', async (context) => {
  // Arrange
  const asked: Array<Parameters<ReadPhpCodeLines>> = []

  // Act
  const { answer, project, php } = await plan(context, {
    files: { 'src/Tax.php': '<?php\n\nreturn 10;\n' },
    readCodeLines: async (...question) => {
      asked.push(question)
      return { codeLines: [3, 4, 6] }
    },
    declares: {
      additionalStops: [
        {
          path: 'src/Cart.php',
          hash: declarationFor(CART_PROJECT['src/Cart.php']).source.hash,
          line: 4,
          column: 1,
          anchorIndex: 0,
          inspections: [{ path: '$prices[0]', mode: 'value', required: true }],
        },
      ],
    },
  })

  // Assert
  assert.ok(typeof answer !== 'string')
  assert.deepEqual(answer.target, {
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
    phpunitVersion: '13.4.8',
    runner: 'phpunit',
    testClass: 'Shop\\Tests\\CartTest',
  })
  assert.equal(answer.test.file.path, project.at('tests/CartTest.php'))
  assert.equal(answer.test.relativePath, 'tests/CartTest.php')
  assert.deepEqual(
    answer.stops.map(({ index, realPath, line }) => [index, realPath, line]),
    [
      [0, project.at('src/Cart.php'), 6],
      [1, project.at('src/Cart.php'), 4],
    ],
  )
  assert.deepEqual(
    asked.map(([compiler, file]) => [compiler, file]),
    [
      [
        {
          php: php.at('bin/php'),
          environment: { PATH: php.path },
          xdebugFile: php.at('extensions/xdebug.so'),
          readingSettings: { short_open_tag: '1' },
        },
        { realPath: project.at('src/Cart.php'), lines: [6, 4] },
      ],
    ],
  )
})

// Value: protects=a package below the root is checked in its own folder, and its test's path is told as PHPUnit needs it there; fails_when=the root's PHPUnit is taken, or PHP is asked in the root, where a version manager picks another PHP; no_claim=none
test('a test of a package below the root runs with that package’s PHPUnit', async (context) => {
  // Act
  const { answer, php } = await plan(context, {
    files: {
      'apps/api/tests/CartTest.php': '<?php\n',
      'apps/api/vendor/bin/phpunit': '<?php\n',
      'apps/api/vendor/phpunit/phpunit/src/Runner/Version.php':
        "<?php new VersionId('10.5.67', $path);\n",
    },
    declares: {
      packageRoot: 'apps/api',
      testFile: 'apps/api/tests/CartTest.php',
    },
  })

  // Assert
  assert.ok(typeof answer !== 'string')
  assert.equal(answer.target.phpunitVersion, '10.5.67')
  assert.equal(answer.test.relativePath, 'tests/CartTest.php')
  assert.deepEqual(
    readFileSync(php.at('starts'), 'utf8')
      .split('\n')
      .filter((line) => line && !/^\S*\/apps\/api /.test(line)),
    [],
  )
})

// Value: protects=a test that PHPUnit would not find is refused with what the file holds, since a run without a stop says nothing about the reason; fails_when=the learner agrees to a run that ends with "No tests executed!", or an inherited test is refused; no_claim=whether the method is a test
test('a test that PHPUnit would not run is refused with what is there', async (context) => {
  // Arrange
  const methods = Array.from({ length: 22 }, (_, index) => `test${index}`)

  // Act
  const { answer: noFile } = await plan(context, {
    declares: { testFile: 'tests/OrderTest.php' },
  })
  const answers = await Promise.all(
    [
      classes([
        { name: 'Shop\\Tests\\CartTest', isAbstract: true },
        { name: 'Shop\\Tests\\OrderTest' },
        { name: 'Shop\\Tests\\NoCartTest', hasParent: false },
      ]),
      classes([]),
      classes([], true),
      classes([{ name: 'Shop\\Tests\\CartTest', methods }]),
      classes([{ name: 'Shop\\Tests\\CartTest', methods: [] }]),
      (): PhpAnswers => ({
        'test-file': { syntaxError: 'syntax error, unexpected "{" on line 4' },
      }),
      (): PhpAnswers => ({ 'test-file': { other: true } }),
    ].map(async (given) => (await plan(context, { answers: given })).answer),
  )
  const inherited = await plan(context, {
    answers: classes([
      { name: 'Shop\\Tests\\Cart', hasParent: false },
      {
        name: 'Shop\\Tests\\BigCARTtest',
        methods: [],
        mayInheritTests: true,
      },
    ]),
  })

  // Assert
  assert.equal(
    noFile,
    refused(
      'test-file',
      'Test file "tests/OrderTest.php" is no file inside the opened repository.',
    ),
  )
  const noClass =
    '"tests/CartTest.php" declares no class that PHPUnit runs for it: its name has to end with "CartTest", it extends PHPUnit\'s TestCase, and it cannot be abstract. The file declares'
  assert.deepEqual(answers, [
    refused(
      'test-class',
      `${noClass} Shop\\Tests\\CartTest, Shop\\Tests\\OrderTest, Shop\\Tests\\NoCartTest.`,
    ),
    refused('test-class', `${noClass} no class.`),
    refused(
      'pest',
      '"tests/CartTest.php" holds Pest tests. This version of Codebook runs PHPUnit tests only.',
    ),
    refused(
      'test-name',
      `Shop\\Tests\\CartTest has no method "testTotal". Its methods are ${methods.slice(0, 20).join(', ')} and 2 more.`,
    ),
    refused(
      'test-name',
      'Shop\\Tests\\CartTest has no method "testTotal". It has no methods.',
    ),
    refused(
      'syntax-error',
      'PHP cannot read "tests/CartTest.php": syntax error, unexpected "{" on line 4.',
    ),
    refused('test-file', 'PHP could not read test file "tests/CartTest.php".'),
  ])
  assert.ok(typeof inherited.answer !== 'string')
  assert.equal(inherited.answer.test.testClass, 'Shop\\Tests\\BigCARTtest')
})

// Value: protects=a stop on a line without code is refused with the lines that hold some, never moved and never left to fail silently; fails_when=the learner agrees to a run that cannot pause there; no_claim=which lines PHP names
test('a stop that PHP cannot pause on is refused with the nearest lines', async (context) => {
  // Arrange
  const lines = (codeLines: number[]): ReadPhpCodeLines => {
    return async () => ({ codeLines })
  }

  // Act
  const answers = await Promise.all(
    [
      lines([8, 4]),
      lines([8]),
      lines([2, 4]),
      lines([]),
      async () => ({ syntaxError: 'syntax error, unexpected end of file' }),
      async () => {
        throw new Error('no line came')
      },
    ].map(
      async (readCodeLines) => (await plan(context, { readCodeLines })).answer,
    ),
  )

  // Assert
  const noCode =
    'Stop 0 cannot pause: PHP cannot pause at the start of "src/Cart.php" line 6.'
  assert.deepEqual(answers, [
    refused(
      'stop-line',
      `${noCode} The nearest lines where it can are 4 and 8.`,
    ),
    refused('stop-line', `${noCode} The nearest line where it can is 8.`),
    refused('stop-line', `${noCode} The nearest line where it can is 4.`),
    refused('stop-line', `${noCode} It can at no line near it.`),
    refused(
      'syntax-error',
      'PHP cannot read "src/Cart.php": syntax error, unexpected end of file.',
    ),
    'PREREQUISITE_MISSING undefined: PHP 8.5.13 (<php>/bin/php) did not say which lines of a known file hold code, so Codebook cannot check the stops. Nothing of the project was run.',
  ])
})

// Value: protects=the learner's own database and its password: with a cached configuration a Laravel test reads neither .env nor phpunit.xml; fails_when=the test runs against the application's database, or its password is shown because Codebook reads another one; no_claim=an application whose folder is not the one PHPUnit starts in
test('a Laravel project with a cached configuration is refused with the command that clears it', async (context) => {
  // Arrange
  const cached = { 'apps/api/bootstrap/cache/config.php': '<?php return [];' }
  const declares = {
    packageRoot: 'apps/api',
    testFile: 'apps/api/tests/CartTest.php',
  }
  const files = {
    'apps/api/tests/CartTest.php': '<?php\n',
    'apps/api/vendor/bin/phpunit': '<?php\n',
    'apps/api/vendor/phpunit/phpunit/src/Runner/Version.php':
      "<?php new VersionId('13.4.8', $path);\n",
  }

  // Act
  const { answer } = await plan(context, {
    files: { ...files, ...cached },
    declares,
  })
  const { answer: ofAnotherFolder } = await plan(context, { files: cached })

  // Assert
  assert.equal(
    answer,
    refused(
      'config-cached',
      'Laravel\'s configuration is cached (`bootstrap/cache/config.php`), so the test would read neither the .env files nor phpunit.xml: it could change the database of the application instead of its own, and Codebook could not hide its password. Run `php artisan config:clear` in "apps/api", then start again.',
    ),
  )
  assert.ok(typeof ofAnotherFolder !== 'string')
})

// Value: protects=the learner's own database and its password when the project keeps its cached configuration in a place of its own; fails_when=only bootstrap/cache/config.php is looked at, so a test runs with the settings of a cache that phpunit.xml or an .env file names, or a project whose APP_CONFIG_CACHE names no file is refused; no_claim=a variable that a bootstrap file sets
test('a Laravel project whose cached configuration lies where APP_CONFIG_CACHE says is refused as well', async (context) => {
  // Arrange
  const cache = '<?php return [];'
  const elsewhere = await folderWith({ 'production.php': cache })
  context.after(() => elsewhere.dispose())
  const phpunit =
    (element: string, value: string) =>
    (folder: string): PhpAnswers => ({
      settings: {
        settings: [
          {
            element,
            name: 'APP_CONFIG_CACHE',
            value,
            file: `${folder}/phpunit.xml`,
          },
        ],
      },
    })
  const configured = { 'phpunit.xml': '<phpunit/>' }

  // Act
  const answers = [
    await plan(context, {
      files: { ...configured, 'var/production.php': cache },
      answers: phpunit('env', 'var/production.php'),
    }),
    await plan(context, {
      files: { ...configured, 'var/production.php': cache },
      // Laravel takes the quotes away that stand around a whole value.
      answers: phpunit('env', "'var/production.php'"),
    }),
    await plan(context, {
      files: configured,
      answers: phpunit('server', elsewhere.at('production.php')),
    }),
    await plan(context, {
      files: {
        '.env.testing': 'APP_CONFIG_CACHE="var/production.php" # moved\n',
        'var/production.php': cache,
      },
    }),
    await plan(context, {
      files: {
        '.env': `APP_CONFIG_CACHE=${elsewhere.at('production.php')}\n`,
      },
    }),
  ].map(({ answer }) => answer)
  const accepted = [
    // A cache that is not there, and a folder, which PHP does not load.
    await plan(context, {
      files: { ...configured, 'var/cache/tea.php': cache },
      answers: phpunit('env', 'var/cache'),
    }),
    await plan(context, {
      files: { '.env': 'APP_CONFIG_CACHE=var/production.php\n' },
    }),
  ].map(({ answer }) => typeof answer)

  // Assert
  const moved = refused(
    'config-cached',
    "Laravel's configuration is cached in the file that `APP_CONFIG_CACHE` names in the PHPUnit configuration or an .env file, so the test would take its settings from there: it could change the database of the application instead of its own, and Codebook could not hide its password. Delete that file, then start again.",
  )
  assert.deepEqual(answers, [moved, moved, moved, moved, moved])
  assert.deepEqual(accepted, ['object', 'object'])
})

// Value: protects=the first reason ends the checks, in an order in which each step can trust the one before; fails_when=PHP reads the project's files before it was found fit, or a file is asked about before the project's secrets are known; no_claim=none
test('a missing PHP, a folder outside the project and a missing vendor folder are each refused first', async (context) => {
  // Act
  const answers = [
    (
      await plan(context, {
        declares: { packageRoot: 'apps', testFile: 'apps/ATest.php' },
      })
    ).answer,
    (
      await plan(context, {
        answers: (folder) => ({
          installation: {
            ...acceptedPhp(folder).installation,
            version: '8.0.30',
          },
        }),
      })
    ).answer,
    (await plan(context, { files: { '.env': `A=${'x'.repeat(70_000)}` } }))
      .answer,
    (
      await plan(context, {
        answers: () => ({
          settings: { unreadable: '/x/phpunit.xml', why: 'it is no valid XML' },
        }),
        files: { 'phpunit.xml': '<phpunit' },
      })
    ).answer,
    (
      await plan(context, {
        files: { phpunit: '<?php // simple-phpunit' },
      })
    ).answer,
  ]

  // Assert
  const settings = (file: string, why: string): string =>
    refused(
      'settings-unreadable',
      `Codebook could not read "${file}": ${why}. It holds settings of the test, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again.`,
    )
  assert.deepEqual(answers, [
    'PHP_TEST_SOURCE_REFUSED cwd-invalid: Working folder "apps" does not resolve inside the opened repository.',
    'PREREQUISITE_MISSING undefined: The `php` on PATH (<php>/bin/php) is PHP 8.0.30; a php-test run needs PHP 8.1 or later. Nothing of the project was run.',
    settings('.env', 'it is over 65536 bytes'),
    settings('phpunit.xml', 'it is no valid XML'),
    refused(
      'phpunit-unknown',
      'Codebook cannot tell which PHPUnit ./phpunit starts: no script. A run must not install or change one, so it was not started.',
    ),
  ])
})
