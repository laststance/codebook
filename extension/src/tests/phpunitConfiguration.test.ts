import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { buildPhpEnvironment } from '../utils/buildPhpEnvironment'
import { findExecutable } from '../utils/findExecutable'
import { findPhpProject } from '../utils/findPhpProject'
import { loadingOptions } from '../utils/findPhpunit'
import { phpunitProgramsIn } from '../utils/phpunitProgramsIn'
import { readComposerFolders } from '../utils/readComposerFolders'
import { readPhpunitCalls } from '../utils/readPhpunitCalls'
import { readPhpunitSettings } from '../utils/readPhpunitSettings'

import { folderWith } from './utils/folderWith'
import { NO_PHP } from './utils/phpOnThisMachine'

const TEST_FILE = 'packages/tea/tests/TeaTest.php'

/** A configuration whose suites hold these folders. */
const suitesOf = (...folders: string[]): string =>
  `<phpunit><testsuites>${folders.map((folder) => `<testsuite name="${folder}"><directory>${folder}</directory></testsuite>`).join('')}</testsuites></phpunit>`

/** The options PHPUnit is given for the test of a project with these scripts and files; a refusal reads as its sentence. */
async function optionsOf(
  context: TestContext,
  scripts: Record<string, unknown>,
  files: Record<string, string> = {},
  packageRoot = '',
): Promise<string> {
  const repository = await folderWith({
    'composer.json': JSON.stringify({ scripts }),
    'vendor/bin/phpunit': '<?php',
    [TEST_FILE]: '<?php',
    ...files,
  })
  context.after(() => repository.dispose())
  const environment = buildPhpEnvironment(process.env)
  const folder = repository.at(packageRoot)
  const checker = {
    php: (await findExecutable('php', environment.PATH ?? '')) ?? '',
    environment,
    folder,
    signal: context.signal,
  }
  const project = await findPhpProject(
    { packageRoot: folder, repository: repository.folder },
    async (own) => (await phpunitProgramsIn(own, repository.folder)).length > 0,
  )
  return readPhpunitSettings(checker, project, repository.at(TEST_FILE)).then(
    (settings) =>
      loadingOptions(settings)
        .join(' ')
        .replaceAll(repository.folder, '<repo>'),
    (error: unknown) => {
      assert.ok(error instanceof StudyError)
      return `${String(error.details?.reason)}: ${error.message}`
    },
  )
}

// Value: protects=a project that keeps its configuration elsewhere: its test gets the bootstrap file and the database that `composer test` gives it; fails_when=one way to write the option in a script is not read, a path is counted from another folder, or a configuration PHPUnit finds by itself is named to it; no_claim=an option that a variable of the shell gives
test(
  'a test is started with the configuration and the bootstrap file that the project’s own script names',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const files = {
      'packages/tea/phpunit.xml.dist': '<phpunit/>',
      'ci/tea.xml': '<phpunit/>',
      'phpunit.xml': '<phpunit/>',
    }
    const scripts = {
      file: 'phpunit -c ci/tea.xml --testdox',
      folder: 'vendor/bin/phpunit --configuration=packages/tea',
      quoted: `@php vendor/bin/phpunit --configuration "ci/tea.xml"`,
      joined: 'XDEBUG_MODE=off phpunit -cci/tea.xml',
      ofPest: 'pint && pest --config ci/tea.xml',
      fromBelow: 'cd packages/tea && ../../vendor/bin/phpunit',
      withBootstrap: 'phpunit --bootstrap=ci/start.php packages',
      byItself: 'phpunit --testdox',
      ofAnotherProgram: 'infection --test-framework=phpunit -c infection.json',
    }

    // Act
    const options: Record<string, string> = {}
    for (const [name, script] of Object.entries(scripts))
      options[name] = await optionsOf(context, { test: script }, files)
    const inPackage = await optionsOf(
      context,
      { test: 'phpunit -c ci/tea.xml' },
      { ...files, 'packages/tea/phpunit.xml.dist': '<phpunit/>' },
      'packages/tea',
    )
    const inPlainPackage = await optionsOf(
      context,
      { test: 'phpunit -c ci/tea.xml' },
      { 'ci/tea.xml': '<phpunit/>' },
      'packages/tea',
    )

    // Assert
    const tea = '--configuration <repo>/ci/tea.xml'
    const below = '--configuration <repo>/packages/tea/phpunit.xml.dist'
    assert.deepEqual(options, {
      file: tea,
      folder: below,
      quoted: tea,
      joined: tea,
      ofPest: tea,
      fromBelow: below,
      withBootstrap: '--bootstrap <repo>/ci/start.php',
      byItself: '',
      ofAnotherProgram: '',
    })
    assert.equal(inPackage, '')
    assert.equal(inPlainPackage, tea)
  },
)

// Value: protects=the database of each kind of test: a project with one configuration for unit and one for integration tests runs each test with its own; fails_when=the first script decides for every test, an excluded folder counts as held, or the choice depends on the order of the scripts; no_claim=a test that several configurations hold, which gets the first
test(
  'of several configurations the one counts whose test suites hold the test',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const scripts = {
      'test:other': 'phpunit -c other.xml',
      'test:tea': 'phpunit -c tea.xml',
    }
    const other = { 'other.xml': suitesOf('tests') }
    const choices = {
      'a folder above the test': suitesOf('ci', 'packages/tea/tests'),
      'a pattern': suitesOf('packages/*/tests'),
      'the file itself': `<phpunit><testsuites><testsuite name="t"><file>${TEST_FILE}</file></testsuite></testsuites></phpunit>`,
      'no suite': '<phpunit/>',
      'left out in one suite and held by the next':
        '<phpunit><testsuites><testsuite name="a"><directory>packages</directory><exclude>packages/tea</exclude></testsuite><testsuite name="b"><directory>packages/tea</directory></testsuite></testsuites></phpunit>',
    }

    // Act
    const options: string[] = []
    for (const text of Object.values(choices))
      options.push(
        await optionsOf(context, scripts, { ...other, 'tea.xml': text }),
      )
    const byNone = await optionsOf(context, scripts, {
      ...other,
      'tea.xml':
        '<phpunit><testsuites><testsuite name="a"><directory>packages</directory><exclude>packages/tea</exclude></testsuite></testsuites></phpunit>',
    })

    // Assert
    assert.deepEqual(
      options,
      Object.keys(choices).map(() => '--configuration <repo>/tea.xml'),
    )
    assert.equal(byNone, '--configuration <repo>/other.xml')
  },
)

// Value: protects=the database of each kind of test where both kinds share one folder and only their names tell them apart; fails_when=a configuration claims a file that its `suffix`, `prefix`, `phpVersion` or `<exclude>` leaves out, or gives up one that PHPUnit takes; no_claim=an empty `suffix`, which releases of PHPUnit read differently
test(
  'a configuration counts for a test only when PHPUnit would take the file for it',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const scripts = {
      'test:tea': 'phpunit -c tea.xml',
      'test:other': 'phpunit -c other.xml',
    }
    const elements = {
      'names that end otherwise':
        '<directory suffix="IntegrationTest.php">packages</directory>',
      'names that begin otherwise':
        '<directory prefix="Unit">packages</directory>',
      'another PHP': '<directory phpVersion="99.0">packages</directory>',
      'a file for another PHP': `<file phpVersion="8.0" phpVersionOperator="&lt;">${TEST_FILE}</file>`,
      'the file left out by itself': `<directory>packages</directory><exclude>${TEST_FILE}</exclude>`,
      'a folder below a pattern of folders':
        '<directory>packages/**/spec</directory>',
      'the usual ending': '<directory>packages</directory>',
      'its own ending':
        '<directory suffix="aTest.php" prefix="Tea">packages</directory>',
      'this PHP':
        '<directory phpVersion="99.0" phpVersionOperator="&lt;">packages</directory>',
      'any number of folders': '<directory>**/tests</directory>',
      'no folder for the pattern':
        '<directory>packages/tea/**/tests</directory>',
      'a file is taken from a folder that is left out': `<directory>packages</directory><file>${TEST_FILE}</file><exclude>packages/tea</exclude>`,
      'a pattern of files leaves nothing out':
        '<directory>packages</directory><exclude>packages/tea/tests/*Test.php</exclude>',
      'an empty element leaves nothing out':
        '<directory>packages</directory><exclude></exclude>',
    }

    // Act
    const taken: Record<string, boolean> = {}
    for (const [name, text] of Object.entries(elements))
      taken[name] =
        (await optionsOf(context, scripts, {
          'other.xml': '<phpunit/>',
          'tea.xml': `<phpunit><testsuites><testsuite name="t">${text}</testsuite></testsuites></phpunit>`,
        })) === '--configuration <repo>/tea.xml'

    // Assert
    assert.deepEqual(taken, {
      'names that end otherwise': false,
      'names that begin otherwise': false,
      'another PHP': false,
      'a file for another PHP': false,
      'the file left out by itself': false,
      'a folder below a pattern of folders': false,
      'the usual ending': true,
      'its own ending': true,
      'this PHP': true,
      'any number of folders': true,
      'no folder for the pattern': true,
      'a file is taken from a folder that is left out': true,
      'a pattern of files leaves nothing out': true,
      'an empty element leaves nothing out': true,
    })
  },
)

// Value: protects=the database of each kind of test in a project whose scripts share one script that starts PHPUnit; fails_when=only the first call of the shared script counts, the shared script by itself claims every test without a configuration, or its own configuration wins over the one a caller adds; no_claim=a test that no configuration takes, which gets the first
test(
  'a script that others call with a configuration each counts once for each call',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const files = {
      'other.xml': suitesOf('ci'),
      'tea.xml': suitesOf('packages/tea'),
    }
    const tea = 'packages/tea'
    const projects: Record<string, Record<string, unknown>> = {
      'one script calls it twice': {
        test: ['@suite -c other.xml', '@suite -c tea.xml'],
        suite: 'phpunit',
      },
      'it stands before its callers': {
        suite: 'phpunit',
        'test:other': '@suite -c other.xml',
        'test:tea': '@suite -c tea.xml',
      },
      'it has a configuration of its own': {
        suite: 'phpunit -c other.xml',
        'test:tea': '@suite -c tea.xml',
      },
      'Composer is called by its name': {
        test: [
          '@composer run suite -- -c other.xml',
          '@composer run-script suite -- -c tea.xml',
        ],
        suite: 'phpunit',
      },
      'two scripts call each other': {
        test: ['@suite -c other.xml', '@again'],
        again: ['@test', '@suite -c tea.xml'],
        suite: 'phpunit',
      },
      'a script names the folder and no configuration': {
        'test:other': 'phpunit --bootstrap ci/start.php ci',
        'test:tea': `phpunit --bootstrap tea/start.php ${tea}`,
      },
      'a script names the files by a pattern of the shell': {
        'test:other': 'phpunit --bootstrap ci/start.php ci/*Test.php',
        'test:tea': `phpunit --bootstrap tea/start.php packages/*/${TEST_FILE.split('/').slice(2).join('/')}`,
        'test:all': 'phpunit --bootstrap ci/start.php packages',
      },
      'Pest looks for its tests by itself': {
        test: 'pest',
        'test:tea': 'phpunit -c tea.xml',
      },
    }

    // Act
    const options: Record<string, string> = {}
    for (const [name, scripts] of Object.entries(projects))
      options[name] = await optionsOf(context, scripts, files)

    // Assert
    const own = '--configuration <repo>/tea.xml'
    assert.deepEqual(options, {
      'one script calls it twice': own,
      'it stands before its callers': own,
      'it has a configuration of its own': own,
      'Composer is called by its name': own,
      'two scripts call each other': own,
      'a script names the folder and no configuration':
        '--bootstrap <repo>/tea/start.php',
      'a script names the files by a pattern of the shell':
        '--bootstrap <repo>/tea/start.php',
      'Pest looks for its tests by itself': '',
    })
  },
)

// Value: protects=the editor: scripts that double at each step would keep it busy for hours; fails_when=the reading goes on, or ends without a word and another configuration than the project's decides; no_claim=how long a reading below the limit takes
test('scripts of composer.json that multiply without end are refused with the reason', async (context) => {
  // Arrange
  const scripts = Object.fromEntries(
    Array.from({ length: 40 }, (_, step) => [
      `step${step}`,
      step === 39
        ? 'phpunit'
        : [`@step${step + 1} --a`, `@step${step + 1} --b`],
    ]),
  )

  // Act
  const refusal = optionsOf(context, scripts)

  // Assert
  await assert.rejects(refusal, {
    code: 'PHP_TEST_SOURCE_REFUSED',
    message: /over 100,000 command lines/,
  })
})

// Value: protects=a project whose test script calls a long one often: Composer runs each script when it is called, and the reading counts no more than that; fails_when=the project is refused for a number of command lines that its scripts do not have; no_claim=the number itself
test('a test script that calls a long script often is read, and counted once', async (context) => {
  // Arrange: 200 calls of 250 lines, and these 250 once more by themselves.
  const scripts = {
    test: Array.from({ length: 200 }, () => '@checks'),
    checks: [
      ...Array.from({ length: 249 }, (_, step) => `echo ${step}`),
      'phpunit',
    ],
  }
  const { folder, dispose } = await folderWith({
    'composer.json': JSON.stringify({ scripts }),
  })
  context.after(() => dispose())

  // Act
  const { commands } = await readComposerFolders(folder)

  // Assert
  assert.equal(commands.length, 250)
  assert.equal(commands.at(-1), 'phpunit')
})

// Value: protects=the application's database: without the configuration its script names a test could write there; fails_when=the test runs all the same, or the learner reads another reason; no_claim=how the project makes the file
test(
  'a project whose script names a configuration that is not there is refused with its name',
  { skip: NO_PHP },
  async (context) => {
    // Act
    const refusals = [
      await optionsOf(context, { test: 'phpunit -c ci/local.xml' }),
      await optionsOf(context, { test: 'phpunit -c $CONFIGURATION' }),
      await optionsOf(context, { test: 'phpunit -c packages' }),
    ]

    // Assert
    assert.deepEqual(
      refusals,
      ['ci/local.xml', '$CONFIGURATION', 'packages'].map(
        (named) =>
          `settings-unreadable: A script of composer.json starts the tests with the configuration "${named}", and the opened repository has no such file. A test without it could reach another database than its own. Create the file as the project's guide says, then start again. Nothing of the project was run.`,
      ),
    )
  },
)

// Value: protects=the options of PHPUnit alone decide: what stands before the program or behind two dashes belongs to something else; fails_when=PHP's own `-c` or a file of tests named `-c` passes for a configuration; no_claim=a line that only a shell can read
test('only what a command gives the test program itself counts as its options', () => {
  // Act
  const calls = [
    'php -c php.ini vendor/bin/paratest -p4 -c ci.xml',
    'phpunit -- -c ci.xml',
    'phpunit -c',
    'composer install; echo done',
  ].map((command) =>
    readPhpunitCalls(command).map(({ program, configuration }) => [
      program,
      configuration,
    ]),
  )

  // Assert
  assert.deepEqual(calls, [
    [['vendor/bin/paratest', 'ci.xml']],
    [['phpunit', undefined]],
    [['phpunit', undefined]],
    [],
  ])
})
