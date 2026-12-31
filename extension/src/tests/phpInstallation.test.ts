import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { buildPhpEnvironment } from '../utils/buildPhpEnvironment'
import { createPhpStatusCheck } from '../utils/createPhpStatusCheck'
import { readFileIdentity } from '../utils/readFileIdentity'
import {
  type PhpInstallation,
  type PhpPlaces,
  readPhpInstallation,
} from '../utils/readPhpInstallation'

import { folderWith } from './utils/folderWith'
import { phpWithXdebug } from './utils/phpOnThisMachine'
import { acceptedPhp, type PhpAnswers, standInPhp } from './utils/standInPhp'

/** Looks for PHP on a machine whose only `php` is a stand-in with the given answers. */
async function find(
  context: TestContext,
  answers: (folder: string) => PhpAnswers = () => ({}),
  places: PhpPlaces = {},
) {
  const php = await standInPhp(answers)
  context.after(() => php.dispose())
  const found = await readPhpInstallation(
    { PATH: php.path },
    php.folder,
    context.signal,
    { herdFolder: php.at('herd'), ...places },
  )
  return { php, found }
}

/** The sentence of a refusal, with the stand-in's folder taken out. */
function sentenceOf({
  php,
  found,
}: Awaited<ReturnType<typeof find>>): string | PhpInstallation {
  return 'missing' in found
    ? found.missing.replaceAll(php.folder, '<php>')
    : found
}

// Value: protects=the run loads the Xdebug that lies in PHP's own extension folder and leaves the learner's settings as they are; fails_when=an Xdebug that PHP did not load is taken for a loaded one, or the folders PHP reads are lost; no_claim=a real PHP
test('a PHP with Xdebug in its extension folder is found with the folders it reads for the learner', async (context) => {
  // Act
  const { php, found } = await find(context)

  // Assert
  assert.deepEqual(found, {
    php: php.at('bin/php'),
    binary: {
      path: php.at('bin/php'),
      identity: readFileIdentity(php.at('bin/php')),
    },
    version: '8.5.13',
    xdebug: {
      file: php.at('extensions/xdebug.so'),
      isLoaded: false,
      version: '3.5.3',
    },
    scanPath: '/etc/php/conf.d',
    reportsDeprecations: true,
    readingSettings: { short_open_tag: '1' },
  })
})

// Value: protects=PHP is started where the test will start, since a version manager's `php` picks its version there, and nothing but Codebook's script runs with it; fails_when=the check runs in another folder, lets a prepended file or a preloaded one of the project run, or lets Xdebug connect to the learner's editor; no_claim=which version managers there are
test('PHP is asked from the folder of the test, without the project’s own files before it and without a debugger', async (context) => {
  // Act
  const { php } = await find(context)

  // Assert
  const [first = '', second = ''] = readFileSync(php.at('starts'), 'utf8')
    .split('\n')
    .map((line) => line.replaceAll(php.folder, '<php>'))
  assert.match(
    first,
    /^<php> -d auto_prepend_file= -d auto_append_file= -d opcache\.enable_cli=0 -d opcache\.preload= -d xdebug\.mode=off -d display_errors=stderr -d memory_limit=1G \S+codebook-php-check\.php installation$/,
  )
  assert.match(
    second,
    /^<php> -n -d zend_extension=<php>\/extensions\/xdebug\.so -d auto_prepend_file= .* installation$/,
  )
})

// Value: protects=a second `zend_extension` is a warning in the test's output, so a loaded Xdebug is told; fails_when=an Xdebug of the learner's settings is loaded again, or its own file is not found by the name PHP's settings give it; no_claim=an Xdebug loaded by an environment variable
test('an Xdebug that the learner’s settings load is found by the name they give it', async (context) => {
  // Arrange
  const loaded = (folder: string, xdebugFiles: string[]): PhpAnswers => {
    const { installation } = acceptedPhp(folder)
    const own = join(folder, 'extensions/xdebug-3.5.so')
    return {
      installation: { ...installation, xdebugVersion: '3.5.0', xdebugFiles },
      withExtension: { [own]: { ...installation, xdebugVersion: '3.5.0' } },
    }
  }
  const found = await Promise.all(
    [['xdebug-3.5'], ['xdebug-3.5.so']].map(async (names) => {
      const php = await standInPhp((folder) => loaded(folder, names))
      context.after(() => php.dispose())
      await writeFile(php.at('extensions/xdebug-3.5.so'), '')

      // Act
      const { xdebug } = (await readPhpInstallation(
        { PATH: php.path },
        php.folder,
        context.signal,
      )) as PhpInstallation
      return { ...xdebug, file: xdebug.file.replace(php.folder, '<php>') }
    }),
  )

  // Assert
  const own = {
    file: '<php>/extensions/xdebug-3.5.so',
    isLoaded: true,
    version: '3.5.0',
  }
  assert.deepEqual(found, [own, own])
})

// Value: protects=a learner with Laravel Herd has Xdebug without installing it; fails_when=the file that Herd ships for that PHP version is not tried, or one of another version is; no_claim=where a later Herd puts its files
test('the Xdebug that Laravel Herd ships for that PHP version is used where PHP has none', async (context) => {
  // Arrange
  const machine = process.arch === 'arm64' ? 'arm64' : 'x86'
  const php = await standInPhp((folder) => ({
    withExtension: {
      [join(folder, `herd/xdebug-85-${machine}.so`)]: {
        ...acceptedPhp(folder).installation,
        xdebugVersion: '3.5.1',
      },
    },
  }))
  context.after(() => php.dispose())
  await mkdir(php.at('herd'))
  await writeFile(php.at(`herd/xdebug-85-${machine}.so`), '')
  await writeFile(php.at(`herd/xdebug-84-${machine}.so`), '')
  // The file in the extension folder was built for another PHP and does not load.
  await php.answers({
    withExtension: {
      [php.at('extensions/xdebug.so')]: acceptedPhp(php.folder).installation,
    },
  })

  // Act
  const found = (await readPhpInstallation(
    { PATH: php.path },
    php.folder,
    context.signal,
    { herdFolder: php.at('herd') },
  )) as PhpInstallation

  // Assert
  assert.deepEqual(found.xdebug, {
    file: php.at(`herd/xdebug-85-${machine}.so`),
    isLoaded: false,
    version: '3.5.1',
  })
})

// Value: protects=each machine that cannot run a test says what is missing before the learner is asked; fails_when=a run starts without a pause, with a PHP Codebook's debugger cannot follow, or with a reader of values that would run code of the program; no_claim=the words in other languages
test('a PHP that a run cannot use is refused with what is missing', async (context) => {
  // Arrange
  const changed =
    (change: Record<string, unknown>) =>
    (folder: string): PhpAnswers => {
      const { installation } = acceptedPhp(folder)
      return {
        installation: { ...installation, ...change },
        withExtension: {
          [join(folder, 'extensions/xdebug.so')]: {
            ...installation,
            xdebugVersion: '3.5.3',
            ...change,
          },
        },
      }
    }

  // Act
  const sentences = [
    await find(context, changed({ version: '8.0.30' })),
    await find(context, changed({ version: '7.4.33' })),
    await find(context, changed({ system: 'Windows' })),
    await find(context, changed({ binary: '/usr/local/bin/php-of-an-image' })),
    await find(context, changed({ xdebugVersion: '2.9.8' })),
    await find(context, changed({ hasOpcache: false })),
    await find(context, changed({ disabledFunctions: 'exec, ini_set' })),
    await find(context, changed({ canTellScanPath: false })),
    await find(context, (folder) => ({
      withExtension: {
        [join(folder, 'extensions/xdebug.so')]:
          acceptedPhp(folder).installation,
      },
    })),
    await find(context, () => ({}), { platform: 'win32' }),
  ].map(sentenceOf)

  // Assert
  assert.deepEqual(sentences, [
    'The `php` on PATH (<php>/bin/php) is PHP 8.0.30; a php-test run needs PHP 8.1 or later.',
    'The `php` on PATH (<php>/bin/php) is PHP 7.4.33; a php-test run needs PHP 8.1 or later.',
    "The `php` on PATH (<php>/bin/php) runs in a container or on another machine, where Codebook's debugger cannot follow it.",
    "The `php` on PATH (<php>/bin/php) runs in a container or on another machine, where Codebook's debugger cannot follow it.",
    'PHP 8.5.13 (<php>/bin/php) has Xdebug 2.9.8; a php-test run needs Xdebug 3.',
    'PHP 8.5.13 (<php>/bin/php) has no OPcache, by which Codebook asks PHP which lines hold code before anything runs. Install the OPcache of this PHP.',
    'PHP 8.5.13 (<php>/bin/php) turns off `ini_set` in its setting `disable_functions`. Codebook needs it to read values without running code of the program.',
    "PHP 8.5.13 (<php>/bin/php) turns off `phpinfo` in its setting `disable_functions`. Codebook needs it to read the folders of PHP's settings.",
    'PHP 8.5.13 (<php>/bin/php) has no Xdebug: it is not loaded, not in <php>/extensions, and Laravel Herd ships none for it. Install Xdebug 3 for this PHP: https://xdebug.org/docs/install',
    'PHP tests run on macOS and Linux only in this version.',
  ])
})

// Value: protects=an OPcache that is a file of its own is found where this PHP has it, beside the other extensions or, with Homebrew's PHP before 8.5, in another folder that only the settings or PHP itself name; fails_when=such a learner is told to install the OPcache they have, or a file is named that this PHP does not load; no_claim=a real Homebrew
test('an OPcache that is not built in is found beside the other extensions, where the settings name it, and in PHP’s built-in folder', async (context) => {
  // Arrange
  const opcacheOf = async (
    places: Record<string, 'loads' | 'is of another PHP'>,
    settings: (folder: string) => Record<string, unknown> = () => ({}),
  ): Promise<string | undefined> => {
    const php = await standInPhp((folder) => {
      const { installation } = acceptedPhp(folder)
      const without = {
        ...installation,
        hasOpcache: false,
        // With no settings PHP names its built-in folder.
        extensionDirectory: join(folder, 'built-in'),
      }
      const files = Object.entries(places).map(([file, state]) => [
        join(folder, file),
        { ...without, hasOpcache: state === 'loads' },
      ])
      return {
        installation: { ...installation, ...settings(folder) },
        withExtension: {
          [join(folder, 'extensions/xdebug.so')]: {
            ...without,
            xdebugVersion: '3.4.7',
          },
          ...Object.fromEntries(files),
        },
      }
    })
    context.after(() => php.dispose())
    for (const file of Object.keys(places)) {
      await mkdir(dirname(php.at(file)), { recursive: true })
      await writeFile(php.at(file), '')
    }
    const found = await readPhpInstallation(
      { PATH: php.path },
      php.folder,
      context.signal,
      { herdFolder: php.at('herd') },
    )
    return 'missing' in found
      ? found.missing.replaceAll(php.folder, '<php>')
      : found.opcacheFile?.replace(php.folder, '<php>')
  }
  const homebrew = (folder: string) => ({
    opcacheFiles: [join(folder, 'opt/php@8.4/20240924/opcache.so')],
  })

  // Act
  const files = [
    await opcacheOf({ 'extensions/opcache.so': 'loads' }),
    await opcacheOf({ 'opt/php@8.4/20240924/opcache.so': 'loads' }, homebrew),
    await opcacheOf({ 'extensions/opcache.so': 'loads' }, () => ({
      opcacheFiles: ['opcache'],
    })),
    await opcacheOf({
      'extensions/opcache.so': 'is of another PHP',
      'built-in/opcache.so': 'loads',
    }),
    await opcacheOf({ 'extensions/opcache.so': 'is of another PHP' }),
  ]

  // Assert
  assert.deepEqual(files, [
    '<php>/extensions/opcache.so',
    '<php>/opt/php@8.4/20240924/opcache.so',
    '<php>/extensions/opcache.so',
    '<php>/built-in/opcache.so',
    // PHP says it loads one, so nobody is told to install it.
    "PHP 8.5.13 (<php>/bin/php) loads OPcache, but Codebook found its file neither in PHP's settings nor in <php>/extensions. Codebook needs the file to ask PHP which lines hold code before anything runs.",
  ])
})

// Value: protects=a `php` that never answers, a broken one, one in a container and a missing one each end in a sentence, and none is left running; fails_when=the start hangs with it, or the wrapper's child outlives the check; no_claim=how long a slow machine takes
test('a php that hangs, one that breaks, one that cannot see Codebook’s script and none at all are told apart', async (context) => {
  // Arrange
  const say = async (script: string): Promise<string> => {
    const folder = await folderWith({ php: `#!/bin/sh\n${script}\n` })
    context.after(() => folder.dispose())
    const found = await readPhpInstallation(
      { PATH: `${folder.folder}:/usr/bin:/bin` },
      folder.folder,
      context.signal,
      { timeoutMs: script.startsWith('sleep') ? 300 : 10_000 },
    )
    return 'missing' in found
      ? found.missing.replaceAll(folder.folder, '<php>')
      : 'found'
  }

  // Act
  const sentences = [
    await say('sleep 47.11'),
    await say('echo "dyld: Library not loaded" >&2; exit 134'),
    await say('echo "Could not open input file: $9"; exit 1'),
  ]
  const none = await readPhpInstallation(
    { PATH: '/nowhere' },
    '/',
    context.signal,
  )

  // Assert
  assert.deepEqual(sentences, [
    'The `php` on PATH (<php>/php) did not answer within 0.3 seconds.',
    'The `php` on PATH (<php>/php) ended without an answer to Codebook. Run `php --version` in a terminal to see why.',
    "The `php` on PATH (<php>/php) runs in a container or on another machine, where Codebook's debugger cannot follow it.",
  ])
  assert.deepEqual(none, {
    missing:
      'No `php` was found on PATH. Install PHP 8.1 or later, or start the editor where `php` is found.',
  })
  assert.equal(
    // The command lines of a busy machine are longer than Node's own limit of 1 MiB.
    execFileSync('/bin/ps', ['-axo', 'args='], {
      maxBuffer: 64 * 1024 * 1024,
    }).includes('sleep 47.11'),
    false,
  )
})

// Value: protects=PHP in a run reads the settings it reads in the learner's terminal, and gets no variable of an agent or a database; fails_when=a settings variable is lost, also one that says "none", or another variable comes through; no_claim=what the test's own `.env` sets
test('PHP gets the short list of variables and those that name its settings', () => {
  // Act
  const environment = buildPhpEnvironment({
    PATH: '/usr/bin',
    HOME: '/home/ada',
    PHPRC: '/etc/php',
    PHP_INI_SCAN_DIR: '',
    HERD_PHP_85_INI_SCAN_DIR: '/herd/85/',
    HERD_SESSION: 'x',
    XDEBUG_MODE: 'coverage',
    CLAUDECODE: '1',
    DB_DATABASE: 'shop',
    SYMFONY_PHPUNIT_VERSION: '9.6',
  })

  // Assert
  assert.deepEqual(environment, {
    PATH: '/usr/bin',
    HOME: '/home/ada',
    PHPRC: '/etc/php',
    PHP_INI_SCAN_DIR: '',
    HERD_PHP_85_INI_SCAN_DIR: '/herd/85/',
  })
})

// Value: protects=codebook_status names PHP's versions without a private path, and costs a repository without PHP no process; fails_when=the learner's home folder reaches the chat, PHP is started for a JavaScript project, or a chat takes the root's PHP for that of every package; no_claim=how the service words the status
test('the status looks for PHP only beside a composer.json, and says that it asked in the root', async (context) => {
  // Arrange
  const php = await standInPhp()
  context.after(() => php.dispose())
  const repository = await folderWith({ 'package.json': '{}' })
  context.after(() => repository.dispose())
  const check = createPhpStatusCheck({
    workspace: repository.folder,
    hidePaths: (text) => text.replaceAll(php.folder, '<php>'),
    environment: { PATH: php.path },
  })

  // Act
  const withoutComposer = await check(5_000)
  const startsBefore = readFileSync(php.at('starts'), 'utf8')
  await writeFile(repository.at('composer.json'), '{}')
  const withComposer = await check(5_000)
  await php.answers({
    installation: {
      ...acceptedPhp(php.folder).installation,
      version: '8.0.30',
    },
  })
  const tooOld = await createPhpStatusCheck({
    workspace: repository.folder,
    hidePaths: (text) => text.replaceAll(php.folder, '<php>'),
    environment: { PATH: php.path },
  })(5_000)

  // Assert
  assert.deepEqual(withoutComposer, {
    ready: false,
    missing: [
      "The repository's root has no composer.json, so Codebook did not look for PHP. A php-test start whose packageRoot is another folder looks for it.",
    ],
    hasComposerFile: false,
  })
  assert.equal(startsBefore, '')
  assert.deepEqual(withComposer, {
    ready: true,
    missing: [],
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
    hasComposerFile: true,
  })
  assert.deepEqual(tooOld, {
    ready: false,
    missing: [
      "The `php` on PATH (<php>/bin/php) is PHP 8.0.30; a php-test run needs PHP 8.1 or later. Codebook asked in the repository's root; a php-test start asks in its packageRoot, where a version manager can name another PHP.",
    ],
    phpVersion: '8.0.30',
    hasComposerFile: true,
  })
})

// Value: protects=the answers of a real PHP are read as that PHP means them: its version, its Xdebug, and the settings folder that holds the learner's php.ini; fails_when=the asset does not run on this PHP, or names a folder PHP does not read (as Laravel Herd's constant does); no_claim=other PHP versions than this machine's
test('this machine’s own PHP is found with its version, its Xdebug and the folders of its settings', async (context) => {
  // Arrange
  const here = await phpWithXdebug()
  if ('skip' in here) {
    context.skip(here.skip)
    return
  }
  const ask = (code: string): string =>
    execFileSync(here.installation.php, ['-d', 'xdebug.mode=off', '-r', code], {
      encoding: 'utf8',
      env: buildPhpEnvironment(process.env),
    })

  // Act
  const { version, xdebug, scanPath } = here.installation

  // Assert
  assert.equal(version, ask('echo PHP_VERSION;'))
  assert.match(xdebug.version, /^3\./)
  for (const file of ask('echo php_ini_scanned_files();').split(','))
    if (file.trim())
      assert.ok(
        scanPath
          .split(':')
          .some((folder) => file.trim().startsWith(folder.replace(/\/$/, ''))),
        `${file.trim()} lies in none of ${scanPath}`,
      )
})
