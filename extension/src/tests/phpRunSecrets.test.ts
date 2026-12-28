import assert from 'node:assert/strict'
import { chmodSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { PhpRunSecrets } from '../phpRunSecrets'
import { buildPhpEnvironment } from '../utils/buildPhpEnvironment'
import { createKnownValueMaskStage } from '../utils/createKnownValueMaskStage'
import { findExecutable } from '../utils/findExecutable'
import { findPhpProject } from '../utils/findPhpProject'
import { isChoiceSetting } from '../utils/isChoiceSetting'
import { readPhpunitSettings } from '../utils/readPhpunitSettings'

import { folderWith } from './utils/folderWith'
import { NO_PHP } from './utils/phpOnThisMachine'

const php = { skip: NO_PHP }

/** The secrets of a repository with these files, as a run reads them. */
async function secretsOf(
  context: TestContext,
  files: Record<string, string>,
  packageRoot = '',
) {
  const repository = await folderWith(files)
  context.after(() => repository.dispose())
  const secrets = new PhpRunSecrets(
    (text) => text.replaceAll(repository.folder, '<workspace>'),
    'f00dfeed'.repeat(4),
  )
  const environment = buildPhpEnvironment(process.env)
  const folder = repository.at(packageRoot)
  const read = async (): Promise<void> => {
    const checker = {
      php: (await findExecutable('php', environment.PATH ?? '')) ?? '',
      environment,
      folder,
      signal: context.signal,
    }
    const project = await findPhpProject(
      { packageRoot: folder, repository: repository.folder },
      async () => false,
    )
    const { settings } = await readPhpunitSettings(
      checker,
      project,
      repository.at('tests/CartTest.php'),
    )
    await secrets.read({
      root: repository.folder,
      packageRoot: folder,
      settings,
    })
  }
  return { repository, secrets, read }
}

/** The refusal of a read that has to fail. */
async function refusalOf(read: () => Promise<void>): Promise<string> {
  const error = await read().then(
    () => assert.fail('the settings were read'),
    (refused: unknown) => refused,
  )
  assert.ok(error instanceof StudyError)
  return `${error.code} ${String(error.details?.reason)}: ${error.message}`
}

const CONFIGURATION = `<?xml version="1.0"?>
<phpunit xmlns:xi="http://www.w3.org/2001/XInclude">
  <php>
    <ini name="mail.token" value="ini-hunter2"/>
    <env name="DB_CONNECTION" value="database"/>
    <env name="REDIS_HOST" value="localhost"/>
    <env name="DB_PASSWORD" value="env-hunter2 &amp; more"/>
    <server name="KEY" value="server-hunter2"/>
    <const name="K" value="const-hunter2"/>
    <cookie name="k" value="cookie-hunter2"/>
    <xi:include href="local/php%20settings.xml" xpointer="xpointer(/php/*)"/>
  </php>
</phpunit>
`

// Value: protects=a secret that phpunit.xml gives a test is hidden where it comes back: in an assertion's text, in the name of a data set, in an exception; fails_when=an element, an included file, a second configuration beside the first or one that only a script names is not read; no_claim=a secret that the program changed
test(
  'a secret of the PHPUnit configuration is hidden in every text of the run',
  php,
  async (context) => {
    // Arrange
    const { secrets, read } = await secretsOf(context, {
      'phpunit.xml': CONFIGURATION,
      'phpunit.xml.dist':
        '<phpunit><php><env name="K" value="dist-hunter2"/></php></phpunit>',
      'local/php settings.xml':
        '<php><env name="K" value="included-hunter2"/></php>',
      'composer.json': '{"scripts":{"test:api":"phpunit -c ci/api.xml"}}',
      'ci/api.xml':
        '<phpunit><php><env name="K" value="script-hunter2"/></php></phpunit>',
    })

    // Act
    await read()
    const shown = [
      "Failed asserting that 'env-hunter2 & more' is null.",
      'testLogin with data set "server-hunter2"',
      'PDOException: denied (ini-hunter2, const-hunter2, cookie-hunter2)',
      'of the file beside it: dist-hunter2',
      'of an included file: included-hunter2',
      'of a file that a script names: script-hunter2',
      'DB_CONNECTION is database on localhost',
    ].map((text) => secrets.mask.hide(text))

    // Assert
    assert.deepEqual(shown, [
      "Failed asserting that '[masked]' is null.",
      'testLogin with data set "[masked]"',
      'PDOException: denied ([masked], [masked], [masked])',
      'of the file beside it: [masked]',
      'of an included file: [masked]',
      'of a file that a script names: [masked]',
      'DB_CONNECTION is database on localhost',
    ])
  },
)

// Value: protects=each way a framework reads a line of an .env file is hidden, with its references, in the package, in the root and between them; fails_when=phpdotenv, Symfony's Dotenv and dotenv disagree about a `#`, a quote or an escape, and the program's reading is the one not hidden; no_claim=a value that a command in the file makes
test(
  'a secret of an .env file is hidden as each framework reads it',
  php,
  async (context) => {
    // Arrange
    const { secrets, read } = await secretsOf(
      context,
      {
        '.env': 'ROOT=root-hunter2\n',
        'shop/.env': 'BETWEEN=between-hunter2\n',
        'shop/app/.env': [
          'SESSION_DRIVER=database',
          'DB_PASSWORD=database',
          'A=pa#hunter2',
          String.raw`B="say \"hunter2\""`,
          'C=short',
          'export D=dotenv-hunter2 # a note',
          'E="first hunter2',
          'second hunter2"',
          'F=shop-${C}-hunter2',
        ].join('\n'),
        'shop/app/.env.testing': 'T=testing-hunter2',
        'shop/app/.env.test.local': "S='symfony-hunter2'",
      },
      'shop/app',
    )

    // Act
    await read()
    const shown = [
      'root-hunter2',
      'between-hunter2',
      'pa#hunter2',
      'say "hunter2"',
      'dotenv-hunter2',
      'second hunter2',
      'shop-short-hunter2',
      'testing-hunter2',
      'symfony-hunter2',
      'the short one stays',
      'driver database',
    ].map((text) => secrets.mask.hide(text))

    // Assert
    assert.deepEqual(shown, [
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      'the short one stays',
      // DB_PASSWORD says the same word, so it is a secret wherever it stands.
      'driver [masked]',
    ])
  },
)

// Value: protects=the word a driver's name is stays readable unless a secret name has it; fails_when=Laravel's own `.env` blanks `database` in every value, or a password that is an ordinary word is shown; no_claim=which names other frameworks have
test('a setting that only chooses a driver is no secret, and a password never counts as one', () => {
  // Act
  const answers = [
    ['SESSION_DRIVER', 'database'],
    ['APP_ENV', 'testing'],
    ['LOG_CHANNEL', 'stderr_formatter'],
    ['date.timezone', 'Europe/Berlin'],
    ['KERNEL_CLASS', 'App\\Kernel'],
    ['APP_URL', 'http://localhost'],
    ['REDIS_HOST', 'localhost'],
    ['SYMFONY_DEPRECATIONS_HELPER', 'disabled'],
    ['DB_PASSWORD', 'database'],
    ['DB_PASSWORD', 'localhost'],
    ['CACHE_STORE', 'redis?auth=hunter2'],
    ['SESSION_DRIVER', 'a'.repeat(33)],
    ['APP_KEY', 'hunter2-long'],
    ['APP_ENVIRONMENT_KEY', 'hunter2-long'],
  ].map(([name = '', value = '']) => isChoiceSetting(name, value))

  // Assert
  assert.deepEqual(answers, [
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
  ])
})

// Value: protects=a file of settings that cannot be read refuses the run, because a mask with a hole would not say so; fails_when=an unreadable .env, a broken configuration or a missing include is passed over in silence, or the refusal quotes a part of a value; no_claim=a file that becomes unreadable after the start
test(
  'settings that cannot be read refuse the run and are named without their content',
  php,
  async (context) => {
    // Arrange
    const unreadable = await secretsOf(context, { '.env': 'A=hunter2-long' })
    chmodSync(unreadable.repository.at('.env'), 0o000)
    const closed = await secretsOf(context, { 'phpunit.xml': '<phpunit/>' })
    chmodSync(closed.repository.at('phpunit.xml'), 0o000)
    const folder = await secretsOf(context, {})
    await mkdir(folder.repository.at('phpunit.xml'))
    const texts = [
      '<phpunit><php><env name="A" value="hunter2&oops;long"/></php></phpunit>',
      '<phpunit>\n<php><env name="A" value="hunter2-long"</php></phpunit>',
      '',
      '<phpunit xmlns:xi="http://www.w3.org/2001/XInclude"><xi:include href="missing.xml"/></phpunit>',
      `<phpunit><!--${'x'.repeat(1_048_576)}--></phpunit>`,
    ]

    // Act
    const refusals = [
      // The user root reads every file.
      ...(process.getuid?.() === 0
        ? []
        : [await refusalOf(unreadable.read), await refusalOf(closed.read)]),
      await refusalOf(folder.read),
      ...(await Promise.all(
        texts.map(async (text) =>
          refusalOf((await secretsOf(context, { 'phpunit.xml': text })).read),
        ),
      )),
    ]

    // Assert
    const refused = (file: string, why: string): string =>
      `PHP_TEST_SOURCE_REFUSED settings-unreadable: Codebook could not read "${file}": ${why}. It holds settings of the test, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again. Nothing of the project was run.`
    assert.deepEqual(refusals, [
      ...(process.getuid?.() === 0
        ? []
        : [
            refused('.env', 'it could not be opened'),
            refused('phpunit.xml', 'it could not be opened'),
          ]),
      refused('phpunit.xml', 'it is not a regular file'),
      refused('phpunit.xml', 'it is no valid XML (line 1)'),
      refused('phpunit.xml', 'it is no valid XML (line 2)'),
      refused('phpunit.xml', 'it is empty'),
      refused('phpunit.xml', 'a file that it includes could not be read'),
      refused('phpunit.xml', 'it is over 1048576 bytes'),
    ])
  },
)

// Value: protects=a secret that a file got while the learner was asked is hidden too, by the mask that everything already holds; fails_when=the second reading makes another mask, or takes the first secrets away; no_claim=a file that changes while the test runs
test(
  'a secret added while the learner was asked is hidden from then on, and the first ones stay hidden',
  php,
  async (context) => {
    // Arrange
    const { secrets, read, repository } = await secretsOf(context, {
      '.env': 'A=first-hunter2',
    })
    await read()
    const { mask } = secrets
    const before = mask.hide('first-hunter2 second-hunter2')
    await writeFile(repository.at('.env'), 'A=second-hunter2')

    // Act
    await read()

    // Assert
    assert.equal(before, '[masked] second-hunter2')
    assert.equal(mask.hide('first-hunter2 second-hunter2'), '[masked] [masked]')
    assert.equal(
      mask.knownOutput.mask('first-hunter2 second-hunter2'),
      '[masked] [masked]',
    )
  },
)

// Value: protects=the beginning of a secret that PHP's stack trace and PHPUnit's report cut short is hidden, also over two chunks of output; fails_when=an uncaught exception shows the first 15 characters of a password; no_claim=a cut shorter than 8 characters
test(
  'a secret that a stack trace or a report shortened is hidden as well',
  php,
  async (context) => {
    // Arrange
    const long = 'hunter2-is-a-very-long-password-of-the-shop-1234567'
    const { secrets, read } = await secretsOf(context, {
      '.env': `DB_PASSWORD=${long}\nOTHER_KEY=it's-hunter2\n`,
    })
    await read()
    const stage = createKnownValueMaskStage(secrets.mask.knownOutput)

    // Act
    const trace = secrets.mask.hide(
      `#0 Db.php(12): Db->open('root', '${long.slice(0, 15)}...')`,
    )
    const report = secrets.mask.hide(
      `with data set "a" ('${long.slice(0, 30)}...${long.slice(-7)}')`,
    )
    const exported = secrets.mask.hide(String.raw`'it\'s-hunter2'`)
    const inTwoChunks =
      stage.write(`open('${long.slice(0, 9)}`) +
      stage.write(`${long.slice(9, 15)}...') and hunter2-is...`) +
      stage.end()

    // Assert
    assert.equal(trace, "#0 Db.php(12): Db->open('root', '[masked]')")
    assert.equal(report, `with data set "a" ('[masked]')`)
    assert.equal(exported, "'[masked]'")
    assert.equal(inTwoChunks, "open('[masked]') and [masked]")
  },
)

// Value: protects=the token that proves the run's own connections, private folders and texts that look like a credential are hidden before any file was read; fails_when=a refusal of the plan's first step shows one; no_claim=none
test('the token of the run, private folders and the shape of a credential are hidden from the first sentence on', () => {
  // Arrange
  const login = 'mysql://shop:'
  const { mask } = new PhpRunSecrets(
    (text) => text.replaceAll('/Users/ada', '~'),
    'f00dfeed'.repeat(4),
  )

  // Act
  const shown = mask.hide(
    `/Users/ada/shop: DBGP_COOKIE=${'f00dfeed'.repeat(4)} ${login}pw1@db`,
  )

  // Assert
  assert.equal(shown, `~/shop: DBGP_COOKIE=[masked] ${login}[masked]@db`)
  assert.equal(mask.hidePath('/Users/ada/f00dfeed'), '~/f00dfeed')
})
