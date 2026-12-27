import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { buildPhpEnvironment } from '../utils/buildPhpEnvironment'
import { findExecutable } from '../utils/findExecutable'
import { findPhpunit } from '../utils/findPhpunit'
import { readPhpunitSettings } from '../utils/readPhpunitSettings'

import { folderWith } from './utils/folderWith'
import { NO_PHP } from './utils/phpOnThisMachine'

/** The lines of Symfony's `simple-phpunit.php` by which it decides, as they stand in `symfony/symfony` at `8acd3be`. */
const SIMPLE_PHPUNIT = String.raw`<?php
foreach (['.xml', '.xml.dist', '.dist.xml'] as $suffix) {}
$PHPUNIT_VERSION = $getEnvVar('SYMFONY_PHPUNIT_VERSION', '9.6') ?: '9.6';
$MAX_PHPUNIT_VERSION = $getEnvVar('SYMFONY_MAX_PHPUNIT_VERSION', false);
$PHPUNIT_REMOVE_RETURN_TYPEHINT = filter_var($getEnvVar('SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT', '0'), \FILTER_VALIDATE_BOOLEAN);
$PHPUNIT_DIR = rtrim($getEnvVar('SYMFONY_PHPUNIT_DIR', $root.'/vendor/bin/.phpunit'), '/'.\DIRECTORY_SEPARATOR);
$SYMFONY_PHPUNIT_REMOVE = $getEnvVar('SYMFONY_PHPUNIT_REMOVE', 'phpspec/prophecy');
$SYMFONY_PHPUNIT_REQUIRE = $getEnvVar('SYMFONY_PHPUNIT_REQUIRE', '');
$configurationHash = md5(implode(\PHP_EOL, [md5_file(__FILE__), $SYMFONY_PHPUNIT_REMOVE, $SYMFONY_PHPUNIT_REQUIRE, (int) $PHPUNIT_REMOVE_RETURN_TYPEHINT]));
$PHPUNIT_VERSION_DIR = sprintf('phpunit-%s-%d', $PHPUNIT_VERSION, $PHPUNIT_REMOVE_RETURN_TYPEHINT);
if (!file_exists("$PHPUNIT_DIR/$PHPUNIT_VERSION_DIR/phpunit") || $configurationHash !== @file_get_contents("$PHPUNIT_DIR/.$PHPUNIT_VERSION_DIR.md5")) {
    throw new Exception('it installs now');
}
`
/** Symfony's own `./phpunit` at the same commit, but for what it does with its arguments. */
const SYMFONY_SCRIPT = String.raw`#!/usr/bin/env php
<?php

if (!file_exists(__DIR__.'/vendor/symfony/phpunit-bridge/bin/simple-phpunit')) {
    echo "Unable to find the simple-phpunit script.\n";
    exit(1);
}
if (!getenv('SYMFONY_PHPUNIT_VERSION')) {
    putenv('SYMFONY_PHPUNIT_VERSION=13');

    if (!in_array('--fail-on-phpunit-notice', $_SERVER['argv'], true)) {
        $_SERVER['argv'][] = '--fail-on-phpunit-notice';
    }
}
if (getcwd() === realpath(__DIR__.'/src/Symfony/Bridge/PhpUnit')) {
    putenv('SYMFONY_DEPRECATIONS_HELPER=disabled');
}
putenv('SYMFONY_PHPUNIT_DIR='.__DIR__.'/.phpunit');
require __DIR__.'/vendor/symfony/phpunit-bridge/bin/simple-phpunit';
`
const md5 = (text: string): string =>
  createHash('md5').update(text).digest('hex')
/** The mark of an installation, worked out by the four texts Symfony joins, not by Codebook's code. */
const markFor = (removed: string, required = '', withoutHints = 0): string =>
  md5(`${md5(SIMPLE_PHPUNIT)}\n${removed}\n${required}\n${withoutHints}`)
const versionSource = (version: string): string =>
  `<?php self::$version = new VersionId('${version}', $path)->asString();\n`

/** A checkout whose `./phpunit` has the PHPUnit it wants. */
const SYMFONY_FILES = {
  'composer.json': '{}',
  phpunit: SYMFONY_SCRIPT,
  'vendor/symfony/phpunit-bridge/composer.json': '{}',
  'vendor/symfony/phpunit-bridge/DeprecationErrorHandler.php': '<?php',
  'vendor/symfony/phpunit-bridge/bin/simple-phpunit': '<?php',
  'vendor/symfony/phpunit-bridge/bin/simple-phpunit.php': SIMPLE_PHPUNIT,
  '.phpunit/phpunit-13-0/phpunit': '<?php',
  '.phpunit/phpunit-13-0/src/Runner/Version.php': versionSource('13.5.6'),
  '.phpunit/.phpunit-13-0.md5': markFor('phpspec/prophecy'),
}

/** Every path of a folder with its text and the time it was written, so any change shows. */
function stateOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .sort()
    .map((path) => {
      const entry = lstatSync(join(folder, path))
      return `${path} ${entry.mtimeMs} ${entry.isFile() ? readFileSync(join(folder, path), 'utf8') : ''}`
    })
}

/** Finds the PHPUnit of a checkout with these files; a text of `undefined` leaves a file out. Any change on disk fails the test. */
async function findIn(
  context: TestContext,
  files: Record<string, string | undefined>,
) {
  const project = await folderWith(
    Object.fromEntries(
      Object.entries(files).flatMap(([path, text]) =>
        text === undefined ? [] : [[path, text]],
      ),
    ),
  )
  context.after(() => project.dispose())
  const environment = buildPhpEnvironment(process.env)
  const checker = {
    php: (await findExecutable('php', environment.PATH ?? '')) ?? '',
    environment,
    folder: project.folder,
    signal: context.signal,
  }
  const before = stateOf(project.folder)
  const found = await readPhpunitSettings(checker, project.folder)
    .then((settings) =>
      findPhpunit(checker, { realPath: project.folder, path: '.' }, settings),
    )
    .catch((error: unknown) => {
      assert.ok(error instanceof StudyError)
      assert.equal(error.code, 'PHP_TEST_SOURCE_REFUSED')
      assert.equal(error.details?.sideEffects, 'none')
      return `${String(error.details?.reason)}: ${error.message}`
    })
  assert.deepEqual(stateOf(project.folder), before)
  return found
}

const php = { skip: NO_PHP }
const INSTALL =
  'and would install it now: what is there is missing or made for other settings. Run `./phpunit install` in ".", then start again. Nothing of the project was run.'
const NOT_STARTED =
  'A run must not install or change one, so it was not started. Nothing of the project was run.'

// Value: protects=a project that is installed runs with the PHPUnit it has, whichever command it uses; fails_when=Symfony's own checkout is refused, or its version is read from elsewhere, which picks the wrong option for the records; no_claim=that Symfony's rule stays as it is
test(
  'the PHPUnit that is installed for a project is found with its version',
  php,
  async (context) => {
    // Act
    const composer = await findIn(context, {
      'vendor/bin/phpunit': '<?php',
      'vendor/phpunit/phpunit/src/Runner/Version.php': versionSource('10.5.67'),
    })
    const symfony = await findIn(context, SYMFONY_FILES)

    // Assert
    assert.deepEqual(composer, {
      runner: 'phpunit',
      script: 'vendor/bin/phpunit',
      version: '10.5.67',
    })
    assert.deepEqual(symfony, {
      runner: 'simple-phpunit',
      script: './phpunit',
      version: '13.5.6',
    })
  },
)

// Value: protects=the learner agreed to one test, never to a download: whatever makes `./phpunit` want another installation is refused with the project's own command, and the disk stays as it is; fails_when=a changed setting, a changed bridge or a missing mark lets the run start, which removes the installation and calls Composer; no_claim=an installation that another program changes after the check
test(
  'a ./phpunit that would install another PHPUnit is refused, and nothing on disk changes',
  php,
  async (context) => {
    // Arrange
    const withSettings = (settings: string): string =>
      `<phpunit><php>${settings}</php></phpunit>`
    const cases = {
      'another version in ./phpunit': {
        phpunit: SYMFONY_SCRIPT.replace('VERSION=13', 'VERSION=12.5'),
      },
      'another REMOVE in phpunit.xml': {
        'phpunit.xml': withSettings(
          '<env name="SYMFONY_PHPUNIT_REMOVE" value="symfony/yaml"/>',
        ),
      },
      'a highest version in phpunit.xml.dist': {
        'phpunit.xml.dist': withSettings(
          '<server name="SYMFONY_MAX_PHPUNIT_VERSION" value="9.6"/>',
        ),
      },
      'return types taken away': {
        'phpunit.dist.xml': withSettings(
          '<env name="SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT" value="yes"/>',
        ),
      },
      'a changed bridge': {
        'vendor/symfony/phpunit-bridge/bin/simple-phpunit.php': `${SIMPLE_PHPUNIT}\n// a later release\n`,
      },
      'no mark': { '.phpunit/.phpunit-13-0.md5': undefined },
      'no installation': { '.phpunit/phpunit-13-0/phpunit': undefined },
      'the default folder': {
        phpunit: SYMFONY_SCRIPT.replace(
          "putenv('SYMFONY_PHPUNIT_DIR='.__DIR__.'/.phpunit');",
          '',
        ),
      },
    }

    // Act
    const answers = await Promise.all(
      Object.entries(cases).map(async ([name, files]) => [
        name,
        await findIn(context, { ...SYMFONY_FILES, ...files }),
      ]),
    )

    // Assert
    const missing = (version: string, folder = '.phpunit'): string =>
      `phpunit-missing: \`./phpunit\` wants PHPUnit ${version} in "${folder}" ${INSTALL}`
    assert.deepEqual(answers, [
      ['another version in ./phpunit', missing('12.5')],
      ['another REMOVE in phpunit.xml', missing('13')],
      ['a highest version in phpunit.xml.dist', missing('9.6')],
      ['return types taken away', missing('13')],
      ['a changed bridge', missing('13')],
      ['no mark', missing('13')],
      ['no installation', missing('13')],
      ['the default folder', missing('13', 'vendor/bin/.phpunit')],
    ])
  },
)

// Value: protects=the settings count in the bridge's own order: the script first, then <server>, then <env>, each of the configuration it reads; fails_when=Codebook refuses an installation that ./phpunit takes, or takes one that ./phpunit replaces; no_claim=a configuration given on the command line, which a run never gives
test(
  'an installation made for the settings of phpunit.xml passes, with the order in which Symfony reads them',
  php,
  async (context) => {
    // Act
    const found = await findIn(context, {
      ...SYMFONY_FILES,
      'phpunit.xml': `<phpunit><php>
        <env name="SYMFONY_PHPUNIT_VERSION" value="9.6"/>
        <env name="SYMFONY_PHPUNIT_REMOVE" value="symfony/yaml"/>
        <server name="SYMFONY_PHPUNIT_REMOVE" value=""/>
        <env name="SYMFONY_PHPUNIT_REQUIRE" value="nikic/php-parser"/>
        <env name="SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT" value="1"/>
      </php></phpunit>`,
      'phpunit.xml.dist':
        '<phpunit><php><server name="SYMFONY_PHPUNIT_REQUIRE" value="other/one"/></php></phpunit>',
      '.phpunit/phpunit-13-1/phpunit': '<?php',
      '.phpunit/phpunit-13-1/src/Runner/Version.php': versionSource('13.0.2'),
      '.phpunit/.phpunit-13-1.md5': markFor('', 'nikic/php-parser', 1),
    })

    // Assert
    assert.deepEqual(found, {
      runner: 'simple-phpunit',
      script: './phpunit',
      version: '13.0.2',
    })
  },
)

// Value: protects=what Codebook cannot follow for certain is refused, since a wrong guess would let ./phpunit install; fails_when=a value set in a branch, from a variable or by a loaded file is taken for certain or passed over, also in a comment; no_claim=every way PHP has to set a variable
test(
  'a ./phpunit or a bridge that Codebook cannot follow is refused as unknown',
  php,
  async (context) => {
    // Arrange
    const unconditional = "putenv('SYMFONY_PHPUNIT_VERSION=13');"
    const scripts = {
      branch: SYMFONY_SCRIPT.replace(
        unconditional,
        `if (\\PHP_VERSION_ID < 80200) { putenv('SYMFONY_PHPUNIT_VERSION=9.6'); }`,
      ),
      'without braces': SYMFONY_SCRIPT.replace(
        "if (!getenv('SYMFONY_PHPUNIT_VERSION')) {",
        "if (\\PHP_VERSION_ID < 80200) putenv('SYMFONY_PHPUNIT_VERSION=9.6'); {",
      ),
      variable: SYMFONY_SCRIPT.replace(
        unconditional,
        "putenv('SYMFONY_PHPUNIT_VERSION='.$version);",
      ),
      'in a text': SYMFONY_SCRIPT.replace(
        unconditional,
        'putenv("SYMFONY_PHPUNIT_VERSION=$version");',
      ),
      'any name': SYMFONY_SCRIPT.replace(unconditional, 'putenv($line);'),
      'another way': SYMFONY_SCRIPT.replace(
        unconditional,
        "$_ENV['SYMFONY_PHPUNIT_VERSION'] = '12';",
      ),
      'another file': SYMFONY_SCRIPT.replace(
        unconditional,
        "require __DIR__.'/config/bootstrap.php';",
      ),
      'a second bridge': SYMFONY_SCRIPT.replace(
        unconditional,
        "require __DIR__.'/old/bin/simple-phpunit';",
      ),
      'other brackets': SYMFONY_SCRIPT.replace(
        unconditional,
        'if ($old): foo(); endif;',
      ),
      'another configuration': SYMFONY_SCRIPT.replace(
        unconditional,
        "$_SERVER['argv'][] = '--configuration=ci.xml';",
      ),
    }

    // Act
    const answers = await Promise.all(
      Object.values(scripts).map((phpunit) =>
        findIn(context, { ...SYMFONY_FILES, phpunit }),
      ),
    )
    const newRule = await findIn(context, {
      ...SYMFONY_FILES,
      'vendor/symfony/phpunit-bridge/bin/simple-phpunit.php':
        SIMPLE_PHPUNIT.replace('md5(implode', "hash('xxh3', implode"),
    })
    const noVersion = await findIn(context, {
      'vendor/bin/phpunit': '<?php',
      'vendor/phpunit/phpunit/src/Runner/Version.php': '<?php // moved',
    })
    const bridgeAlone = await findIn(context, {
      'vendor/bin/simple-phpunit': '<?php',
    })
    const inComments = await findIn(context, {
      ...SYMFONY_FILES,
      phpunit: `${SYMFONY_SCRIPT}\n// putenv('SYMFONY_PHPUNIT_VERSION='.$x);\n/* SYMFONY_PHPUNIT_DIR */\n`,
    })

    // Assert
    const unknown = (what: string): string =>
      `phpunit-unknown: Codebook cannot tell which PHPUnit ./phpunit starts: ${what}. ${NOT_STARTED}`
    const versionUnknown = unknown(
      'it sets SYMFONY_PHPUNIT_VERSION in a way Codebook does not follow',
    )
    assert.deepEqual(answers, [
      versionUnknown,
      versionUnknown,
      versionUnknown,
      unknown('it sets a variable that Codebook cannot name'),
      unknown('it sets a variable that Codebook cannot name'),
      unknown(
        'it uses SYMFONY_PHPUNIT_VERSION in a way Codebook does not follow',
      ),
      unknown('it loads other files than simple-phpunit'),
      unknown('it loads other files than simple-phpunit'),
      unknown('its text has a "endif", which Codebook does not follow'),
      unknown(
        'it uses --configuration=ci.xml in a way Codebook does not follow',
      ),
    ])
    assert.equal(
      newRule,
      unknown(
        'this version of simple-phpunit decides by a rule that Codebook does not know',
      ),
    )
    assert.equal(
      noVersion,
      `phpunit-unknown: Codebook cannot tell which PHPUnit vendor/bin/phpunit starts: its source does not name its version. ${NOT_STARTED}`,
    )
    assert.equal(
      bridgeAlone,
      `phpunit-unknown: Codebook cannot tell which PHPUnit vendor/bin/simple-phpunit starts: this version of Codebook follows it only through a \`./phpunit\` of the project. ${NOT_STARTED}`,
    )
    assert.deepEqual(inComments, {
      runner: 'simple-phpunit',
      script: './phpunit',
      version: '13.5.6',
    })
  },
)

// Value: protects=a fresh clone is refused with the command that completes it, and a project whose PHPUnit lies elsewhere with what this version starts; fails_when=the run starts and ends with PHP's "Could not open input file", the wrong command is named, or a learner with a `bin-dir` of their own runs `composer install` again and again; no_claim=that the command succeeds
test(
  'a project without its dependencies is refused with the command that installs them',
  php,
  async (context) => {
    // Act
    const answers = [
      await findIn(context, { 'composer.json': '{}' }),
      await findIn(context, { 'composer.json': '{}', 'composer.lock': '{}' }),
      await findIn(context, { phpunit: SYMFONY_SCRIPT, 'composer.lock': '{}' }),
      await findIn(context, {
        'composer.json': '{"config":{"bin-dir":"bin"}}',
        'composer.lock': '{}',
        'bin/phpunit': '<?php',
        'vendor/autoload.php': '<?php',
      }),
    ]

    // Assert
    assert.deepEqual(answers, [
      'dependencies-missing: "." has no `vendor/bin/phpunit`. Run `composer update` in that folder, then start again. Nothing of the project was run.',
      'dependencies-missing: "." has no `vendor/bin/phpunit`. Run `composer install` in that folder, then start again. Nothing of the project was run.',
      'dependencies-missing: "." has no `vendor/symfony/phpunit-bridge`. Run `composer install` in that folder, then start again. Nothing of the project was run.',
      'dependencies-missing: The packages of "." are installed, but `vendor/bin/phpunit` is not there. This version of Codebook starts only that one, or a `./phpunit` that calls simple-phpunit: no PHPUnit in another folder (Composer\'s `bin-dir`), and none as a phar. If the development packages were left out, run `composer install` in that folder, then start again. Nothing of the project was run.',
    ])
  },
)
