import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { buildPhpEnvironment } from '../utils/buildPhpEnvironment'
import { findExecutable } from '../utils/findExecutable'
import { findPhpProject } from '../utils/findPhpProject'
import { findPhpunit } from '../utils/findPhpunit'
import { phpunitProgramsIn } from '../utils/phpunitProgramsIn'
import { readPhpunitSettings } from '../utils/readPhpunitSettings'

import { folderWith } from './utils/folderWith'
import { NO_PHP } from './utils/phpOnThisMachine'

/** The lines by which the package `symfony/phpunit-bridge` decides whether it installs a PHPUnit, the same from its release 5.4 on; around them each release has its own text. */
const RULE = String.raw`
$PHPUNIT_REMOVE_RETURN_TYPEHINT = filter_var($getEnvVar('SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT', '0'), \FILTER_VALIDATE_BOOLEAN);
$PHPUNIT_DIR = rtrim($getEnvVar('SYMFONY_PHPUNIT_DIR', $root.'/vendor/bin/.phpunit'), '/'.\DIRECTORY_SEPARATOR);
$SYMFONY_PHPUNIT_REQUIRE = $getEnvVar('SYMFONY_PHPUNIT_REQUIRE', '');
$configurationHash = md5(implode(\PHP_EOL, [md5_file(__FILE__), $SYMFONY_PHPUNIT_REMOVE, $SYMFONY_PHPUNIT_REQUIRE, (int) $PHPUNIT_REMOVE_RETURN_TYPEHINT]));
$PHPUNIT_VERSION_DIR = sprintf('phpunit-%s-%d', $PHPUNIT_VERSION, $PHPUNIT_REMOVE_RETURN_TYPEHINT);
if (!file_exists("$PHPUNIT_DIR/$PHPUNIT_VERSION_DIR/phpunit") || $configurationHash !== @file_get_contents("$PHPUNIT_DIR/.$PHPUNIT_VERSION_DIR.md5")) {
    exit('it installs now');
}
`
/** A stand-in for a release of today: one default version, three names of a configuration. */
const BRIDGE = String.raw`<?php
foreach (['.xml', '.xml.dist', '.dist.xml'] as $suffix) {}
$PHPUNIT_VERSION = $getEnvVar('SYMFONY_PHPUNIT_VERSION', '9.6') ?: '9.6';
$MAX_PHPUNIT_VERSION = $getEnvVar('SYMFONY_MAX_PHPUNIT_VERSION', false);
$SYMFONY_PHPUNIT_REMOVE = $getEnvVar('SYMFONY_PHPUNIT_REMOVE', 'phpspec/prophecy');
${RULE}`
/** A stand-in for a release before 7: the default version depends on the PHP, what is left out on the PHPUnit, and two names count. */
const OLDER_BRIDGE = String.raw`<?php
$file = $getPhpUnitConfig('phpunit.xml');
if (\PHP_VERSION_ID >= 80000) {
    $PHPUNIT_VERSION = $getEnvVar('SYMFONY_PHPUNIT_VERSION', '9.5') ?: '9.5';
} else {
    $PHPUNIT_VERSION = $getEnvVar('SYMFONY_PHPUNIT_VERSION', '7.5') ?: '7.5';
}
$MAX_PHPUNIT_VERSION = $getEnvVar('SYMFONY_MAX_PHPUNIT_VERSION', false);
$SYMFONY_PHPUNIT_REMOVE = $getEnvVar('SYMFONY_PHPUNIT_REMOVE', 'phpspec/prophecy'.($PHPUNIT_VERSION < 6.0 ? ' symfony/yaml' : ''));
${RULE}`
const BRIDGE_PATH = 'vendor/symfony/phpunit-bridge/bin/simple-phpunit.php'

/** A made-up script of a project that starts simple-phpunit with settings of its own. */
const OWN_SCRIPT = String.raw`#!/usr/bin/env php
<?php
// Tests of the tea shop.
if (false === getenv('SYMFONY_PHPUNIT_VERSION')) {
    putenv('SYMFONY_PHPUNIT_VERSION=12');
}
putenv('SHOP_CURRENCY=EUR');
putenv('SYMFONY_PHPUNIT_DIR='.__DIR__.'/build/phpunit');
require __DIR__.'/vendor/symfony/phpunit-bridge/bin/simple-phpunit';
`
/** A made-up script that takes the PHPUnit of the packages where it is, and simple-phpunit elsewhere. */
const EITHER_SCRIPT = String.raw`<?php
if (is_file(dirname(__DIR__).'/vendor/phpunit/phpunit/phpunit')) {
    if (PHP_VERSION_ID < 80000) {
        require SHOP_OLD_PHPUNIT;
    } else {
        require dirname(__DIR__).'/vendor/phpunit/phpunit/phpunit';
    }
} else {
    if (!file_exists(\dirname(__DIR__, 1).\DIRECTORY_SEPARATOR.'vendor/symfony/phpunit-bridge/bin/simple-phpunit.php')) {
        exit('Install the packages first.');
    }
    require dirname(__DIR__).'/vendor/symfony/phpunit-bridge/bin/simple-phpunit.php';
}
`
const md5 = (text: string): string =>
  createHash('md5').update(text).digest('hex')
/** The mark of an installation, worked out by the four texts the bridge joins, not by Codebook's code. */
const markFor = (
  removed: string,
  { bridge = BRIDGE, required = '', withoutHints = 0 } = {},
): string => md5(`${md5(bridge)}\n${removed}\n${required}\n${withoutHints}`)
const versionSource = (version: string): string =>
  `<?php self::$version = new VersionId('${version}', $path)->asString();\n`
/** PHPUnit as Composer installs it, with the file Composer makes for its program. */
const COMPOSERS_PHPUNIT = {
  'vendor/bin/phpunit':
    "<?php return include __DIR__ . '/..'.'/phpunit/phpunit/phpunit';",
  'vendor/phpunit/phpunit/phpunit': '<?php',
  'vendor/phpunit/phpunit/src/Runner/Version.php': versionSource('12.5.4'),
}

/** The bridge as a package, with one PHPUnit it installed in a folder. */
const bridgeFiles = (
  folder: string,
  name: string,
  version: string,
  bridge = BRIDGE,
): Record<string, string> => ({
  'composer.json': '{}',
  'vendor/symfony/phpunit-bridge/composer.json': '{}',
  'vendor/symfony/phpunit-bridge/DeprecationErrorHandler.php': '<?php',
  'vendor/symfony/phpunit-bridge/bin/simple-phpunit': '<?php',
  [BRIDGE_PATH]: bridge,
  [`${folder}/${name}/phpunit`]: '<?php',
  [`${folder}/${name}/src/Runner/Version.php`]: versionSource(version),
  [`${folder}/.${name}.md5`]: markFor('phpspec/prophecy', { bridge }),
})
/** A project whose own `./phpunit` has the PHPUnit it wants. */
const OWN_SCRIPT_FILES = {
  ...bridgeFiles('build/phpunit', 'phpunit-12-0', '12.5.6'),
  phpunit: OWN_SCRIPT,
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

/** Finds the PHPUnit of a project with these files; a text of `undefined` leaves a file out. Any change on disk fails the test. */
async function findIn(
  context: TestContext,
  files: Record<string, string | undefined>,
  packageRoot = '.',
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
  const folder = join(project.folder, packageRoot)
  const checker = {
    php: (await findExecutable('php', environment.PATH ?? '')) ?? '',
    environment,
    folder,
    signal: context.signal,
  }
  const place = { packageRoot: folder, repository: project.folder }
  const before = stateOf(project.folder)
  const found = await findPhpProject(
    place,
    async (own) => (await phpunitProgramsIn(own, project.folder)).length > 0,
  )
    .then(async (own) =>
      findPhpunit(
        checker,
        own,
        await readPhpunitSettings(checker, own, project.at('tests/ATest.php')),
      ),
    )
    .then(({ runner, script, version }) => `${runner} ${version} by ${script}`)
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
const NOT_STARTED =
  'A run must not install or change one, so it was not started. Nothing of the project was run.'

// Value: protects=a project runs with the PHPUnit it has, wherever Composer, a tool manager or the project itself put it; fails_when=only one place counts, a script before `test` decides, a package below the one `vendor` folder of its repository is refused, or the version is read from elsewhere, which picks the wrong option for the records; no_claim=a place that neither a script of composer.json nor a usual folder names
test(
  'the PHPUnit of a project is found where its own command calls it',
  php,
  async (context) => {
    // Arrange
    const phar = String.raw`<?php Phar::mapPhar('phpunit-11.5.8.phar'); __HALT_COMPILER();`
    const composer = (value: object) => ({
      'composer.json': JSON.stringify(value),
    })
    const cases: Record<string, Record<string, string>> = {
      "Composer's own place": COMPOSERS_PHPUNIT,
      'folders of the project’s own': {
        ...composer({
          config: { 'vendor-dir': 'packages', 'bin-dir': 'programs' },
        }),
        'programs/phpunit': '<?php',
        'packages/phpunit/phpunit/src/Runner/Version.php':
          versionSource('10.5.7'),
      },
      'a script that takes the packages’ one': {
        'bin/phpunit': EITHER_SCRIPT,
        'vendor/phpunit/phpunit/phpunit': '<?php',
        'vendor/phpunit/phpunit/src/Runner/Version.php':
          versionSource('11.4.2'),
      },
      'a script that takes simple-phpunit': {
        ...bridgeFiles('vendor/bin/.phpunit', 'phpunit-9.6-0', '9.6.20'),
        'bin/phpunit': EITHER_SCRIPT,
      },
      'a script in the folder itself': OWN_SCRIPT_FILES,
      'simple-phpunit alone': {
        ...bridgeFiles('vendor/bin/.phpunit', 'phpunit-9.6-0', '9.6.20'),
        'vendor/bin/simple-phpunit': String.raw`<?php
return include __DIR__ . '/..'.'/symfony/phpunit-bridge/bin/simple-phpunit';`,
      },
      'a phar among the tools': { 'tools/phpunit-11.5.phar': phar },
      'a tool without its ending': { 'tools/phpunit': phar },
      'a phar that a command names': {
        ...composer({
          scripts: {
            lint: 'pint',
            test: ['@php build/phpunit.phar --testdox'],
          },
        }),
        'build/phpunit.phar': phar,
        ...COMPOSERS_PHPUNIT,
      },
      'a bare name in a command': {
        ...composer({ scripts: { test: 'XDEBUG_MODE=off phpunit' } }),
        ...COMPOSERS_PHPUNIT,
      },
      'the script `test` behind another one': {
        ...composer({
          scripts: {
            'test:old-php': 'tools/phpunit-11.5.phar',
            'test:unit': 'phpunit',
            test: ['@lint', '@test:unit'],
            lint: 'pint',
          },
        }),
        'tools/phpunit-11.5.phar': phar,
        ...COMPOSERS_PHPUNIT,
      },
    }

    // Act
    const answers: Record<string, string> = {}
    for (const [name, files] of Object.entries(cases))
      answers[name] = await findIn(context, files)
    const ofPackage = await findIn(
      context,
      {
        ...COMPOSERS_PHPUNIT,
        'packages/tea/composer.json': JSON.stringify({
          scripts: { test: '../../vendor/bin/phpunit -c phpunit.xml' },
        }),
        'packages/tea/phpunit.xml': '<phpunit/>',
      },
      'packages/tea',
    )
    const above = {
      ...COMPOSERS_PHPUNIT,
      'composer.json': JSON.stringify({
        scripts: { test: 'phpunit -c packages/tea' },
      }),
      'packages/tea/composer.json': '{"require-dev":{"phpunit/phpunit":"*"}}',
      'packages/tea/phpunit.xml': '<phpunit/>',
    }
    const ofRepository = await findIn(context, above, 'packages/tea')
    const withItsOwn = await findIn(
      context,
      { ...above, 'packages/tea/vendor/autoload.php': '<?php' },
      'packages/tea',
    )

    // Assert
    assert.deepEqual(answers, {
      "Composer's own place": 'phpunit 12.5.4 by vendor/bin/phpunit',
      'folders of the project’s own': 'phpunit 10.5.7 by programs/phpunit',
      'a script that takes the packages’ one': 'phpunit 11.4.2 by bin/phpunit',
      'a script that takes simple-phpunit':
        'simple-phpunit 9.6.20 by bin/phpunit',
      'a script in the folder itself': 'simple-phpunit 12.5.6 by ./phpunit',
      'simple-phpunit alone':
        'simple-phpunit 9.6.20 by vendor/bin/simple-phpunit',
      'a phar among the tools': 'phpunit 11.5.8 by tools/phpunit-11.5.phar',
      'a tool without its ending': 'phpunit 11.5.8 by tools/phpunit',
      'a phar that a command names': 'phpunit 11.5.8 by build/phpunit.phar',
      'a bare name in a command': 'phpunit 12.5.4 by vendor/bin/phpunit',
      'the script `test` behind another one':
        'phpunit 12.5.4 by vendor/bin/phpunit',
    })
    assert.equal(ofPackage, 'phpunit 12.5.4 by ../../vendor/bin/phpunit')
    assert.equal(ofRepository, 'phpunit 12.5.4 by ../../vendor/bin/phpunit')
    assert.match(
      withItsOwn,
      /^dependencies-missing: The packages of "packages\/tea" are installed, and no PHPUnit is among them\./,
    )
  },
)

// Value: protects=the learner agreed to one test, never to a download: whatever makes simple-phpunit want another installation is refused with the project's own command, and the disk stays as it is; fails_when=a changed setting, a changed bridge or a missing mark lets the run start, which removes the installation and calls Composer; no_claim=an installation that another program changes after the check
test(
  'a project whose simple-phpunit would install another PHPUnit is refused, and nothing on disk changes',
  php,
  async (context) => {
    // Arrange
    const withSettings = (settings: string): string =>
      `<phpunit><php>${settings}</php></phpunit>`
    const cases = {
      'another version in the script': {
        phpunit: OWN_SCRIPT.replace('VERSION=12', 'VERSION=11.5'),
      },
      'another REMOVE in phpunit.xml': {
        'phpunit.xml': withSettings(
          '<env name="SYMFONY_PHPUNIT_REMOVE" value="shop/tea"/>',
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
      'a changed bridge': { [BRIDGE_PATH]: `${BRIDGE}\n// a later release\n` },
      'no mark': { 'build/phpunit/.phpunit-12-0.md5': undefined },
      'no installation': { 'build/phpunit/phpunit-12-0/phpunit': undefined },
      'the default folder': {
        phpunit: OWN_SCRIPT.replace(
          "putenv('SYMFONY_PHPUNIT_DIR='.__DIR__.'/build/phpunit');",
          '',
        ),
      },
      "another PHPUnit that is not the project's": {
        'build/phpunit/.phpunit-12-0.md5': undefined,
        'tools/phpunit.phar': "<?php Phar::mapPhar('phpunit-11.5.8.phar');",
      },
    }

    // Act
    const answers = await Promise.all(
      Object.entries(cases).map(async ([name, files]) => [
        name,
        await findIn(context, { ...OWN_SCRIPT_FILES, ...files }),
      ]),
    )
    const byComposer = await findIn(context, {
      ...bridgeFiles('vendor/bin/.phpunit', 'phpunit-9.6-0', '9.6.20'),
      'vendor/bin/.phpunit/.phpunit-9.6-0.md5': undefined,
      'vendor/bin/simple-phpunit':
        "<?php require __DIR__.'/../symfony/phpunit-bridge/bin/simple-phpunit';",
    })

    // Assert
    const missing = (
      version: string,
      folder = 'build/phpunit',
      script = './phpunit',
    ): string =>
      `phpunit-missing: \`${script}\` wants PHPUnit ${version} in "${folder}" and would install it now: what is there is missing or made for other settings. Run \`${script} install\` in ".", then start again. Nothing of the project was run.`
    assert.deepEqual(answers, [
      ['another version in the script', missing('11.5')],
      ['another REMOVE in phpunit.xml', missing('12')],
      ['a highest version in phpunit.xml.dist', missing('9.6')],
      ['return types taken away', missing('12')],
      ['a changed bridge', missing('12')],
      ['no mark', missing('12')],
      ['no installation', missing('12')],
      ['the default folder', missing('12', 'vendor/bin/.phpunit')],
      ["another PHPUnit that is not the project's", missing('12')],
    ])
    assert.equal(
      byComposer,
      missing('9.6', 'vendor/bin/.phpunit', 'vendor/bin/simple-phpunit'),
    )
  },
)

// Value: protects=the settings count in the bridge's own order, the script first, then <server>, then <env>, each of the configuration that release reads; fails_when=Codebook refuses an installation that the project's command takes, or takes one that it replaces; no_claim=none
test(
  'an installation made for the settings of a project passes, in the order in which its release of simple-phpunit reads them',
  php,
  async (context) => {
    // Act
    const today = await findIn(context, {
      ...OWN_SCRIPT_FILES,
      'phpunit.xml': `<phpunit><php>
        <env name="SYMFONY_PHPUNIT_VERSION" value="9.6"/>
        <env name="SYMFONY_PHPUNIT_REMOVE" value="shop/tea"/>
        <server name="SYMFONY_PHPUNIT_REMOVE" value=""/>
        <env name="SYMFONY_PHPUNIT_REQUIRE" value="shop/faker"/>
        <env name="SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT" value="1"/>
      </php></phpunit>`,
      'phpunit.xml.dist':
        '<phpunit><php><server name="SYMFONY_PHPUNIT_REQUIRE" value="other/one"/></php></phpunit>',
      'build/phpunit/phpunit-12-1/phpunit': '<?php',
      'build/phpunit/phpunit-12-1/src/Runner/Version.php':
        versionSource('12.0.2'),
      'build/phpunit/.phpunit-12-1.md5': markFor('', {
        required: 'shop/faker',
        withoutHints: 1,
      }),
    })
    const older = await findIn(context, {
      ...bridgeFiles(
        'vendor/bin/.phpunit',
        'phpunit-9.5-0',
        '9.5.28',
        OLDER_BRIDGE,
      ),
      'bin/phpunit': EITHER_SCRIPT,
      // A release before 7 does not look for this name.
      'phpunit.dist.xml':
        '<phpunit><php><server name="SYMFONY_PHPUNIT_VERSION" value="8.5"/></php></phpunit>',
    })
    const olderWithSetting = await findIn(context, {
      ...bridgeFiles(
        'vendor/bin/.phpunit',
        'phpunit-9.6-0',
        '9.6.20',
        OLDER_BRIDGE,
      ),
      'bin/phpunit': EITHER_SCRIPT,
      'phpunit.xml.dist':
        '<phpunit><php><server name="SYMFONY_PHPUNIT_VERSION" value="9.6"/></php></phpunit>',
    })

    const named = await findIn(context, {
      ...bridgeFiles('vendor/bin/.phpunit', 'phpunit-9.5-0', '9.5.28'),
      'bin/phpunit': EITHER_SCRIPT,
      'composer.json': '{"scripts":{"test":"bin/phpunit -c ci/phpunit.xml"}}',
      'ci/phpunit.xml':
        '<phpunit><php><env name="SYMFONY_PHPUNIT_VERSION" value="9.5"/></php></phpunit>',
      'phpunit.xml':
        '<phpunit><php><env name="SYMFONY_PHPUNIT_VERSION" value="8.5"/></php></phpunit>',
    })

    // Assert
    assert.equal(today, 'simple-phpunit 12.0.2 by ./phpunit')
    assert.equal(named, 'simple-phpunit 9.5.28 by bin/phpunit')
    assert.equal(older, 'simple-phpunit 9.5.28 by bin/phpunit')
    assert.equal(olderWithSetting, 'simple-phpunit 9.6.20 by bin/phpunit')
  },
)

// Value: protects=what Codebook cannot follow for certain is refused, since a wrong guess would let a script install, and another PHPUnit of the project is taken where there is one; fails_when=a value set in a branch, from a variable or by a loaded file is taken for certain or passed over, also in a comment, or one strange script keeps a project from running; no_claim=every way PHP has to set a variable
test(
  'a script or a bridge that Codebook cannot follow is refused as unknown, unless the project has another PHPUnit',
  php,
  async (context) => {
    // Arrange
    const unconditional = "putenv('SYMFONY_PHPUNIT_VERSION=12');"
    const scripts = {
      branch: OWN_SCRIPT.replace(
        unconditional,
        `if ($isOld) { putenv('SYMFONY_PHPUNIT_VERSION=9.6'); }`,
      ),
      'the other branch': OWN_SCRIPT.replace(
        unconditional,
        `if ($isOld) { foo(); } else { putenv('SYMFONY_PHPUNIT_VERSION=9.6'); }`,
      ),
      'without braces': OWN_SCRIPT.replace(
        "if (false === getenv('SYMFONY_PHPUNIT_VERSION')) {",
        "if ($isOld) putenv('SYMFONY_PHPUNIT_VERSION=9.6'); {",
      ),
      variable: OWN_SCRIPT.replace(
        unconditional,
        "putenv('SYMFONY_PHPUNIT_VERSION='.$version);",
      ),
      'in a text': OWN_SCRIPT.replace(
        unconditional,
        'putenv("SYMFONY_PHPUNIT_VERSION=$version");',
      ),
      'any name': OWN_SCRIPT.replace(unconditional, 'putenv($line);'),
      'another way': OWN_SCRIPT.replace(
        unconditional,
        "$_ENV['SYMFONY_PHPUNIT_VERSION'] = '12';",
      ),
      'another file': OWN_SCRIPT.replace(
        unconditional,
        "require __DIR__.'/config/shop.php';",
      ),
      'a second bridge': OWN_SCRIPT.replace(
        unconditional,
        "require __DIR__.'/old/bin/simple-phpunit';",
      ),
      'other brackets': OWN_SCRIPT.replace(
        unconditional,
        'if ($isOld): foo(); endif;',
      ),
      'another configuration': OWN_SCRIPT.replace(
        unconditional,
        "$_SERVER['argv'][] = '--configuration=ci.xml';",
      ),
      'no PHP at all': '#!/bin/sh\nexec docker compose run shop phpunit "$@"\n',
    }

    // Act
    const answers = await Promise.all(
      Object.values(scripts).map((phpunit) =>
        findIn(context, { ...OWN_SCRIPT_FILES, phpunit }),
      ),
    )
    const newRule = await findIn(context, {
      ...OWN_SCRIPT_FILES,
      [BRIDGE_PATH]: BRIDGE.replace('md5(implode', "hash('xxh3', implode"),
    })
    const noVersion = await findIn(context, {
      'vendor/bin/phpunit': '<?php',
      'vendor/phpunit/phpunit/src/Runner/Version.php': '<?php // moved',
    })
    const inComments = await findIn(context, {
      ...OWN_SCRIPT_FILES,
      phpunit: `${OWN_SCRIPT}\n// putenv('SYMFONY_PHPUNIT_VERSION='.$x);\n/* SYMFONY_PHPUNIT_DIR */\n`,
    })
    const withAnother = await findIn(context, {
      ...COMPOSERS_PHPUNIT,
      'composer.json': JSON.stringify({ scripts: { test: 'bin/phpunit' } }),
      'bin/phpunit': scripts['no PHP at all'],
    })

    // Assert
    const unknown = (what: string, script = './phpunit'): string =>
      `phpunit-unknown: Codebook cannot tell which PHPUnit ${script} starts: ${what}. ${NOT_STARTED}`
    const versionUnknown = unknown(
      'it sets SYMFONY_PHPUNIT_VERSION in a way Codebook does not follow',
    )
    const otherFiles = unknown('it loads other files than PHPUnit')
    assert.deepEqual(answers, [
      versionUnknown,
      versionUnknown,
      versionUnknown,
      versionUnknown,
      unknown('it sets a variable that Codebook cannot name'),
      unknown('it sets a variable that Codebook cannot name'),
      unknown(
        'it uses SYMFONY_PHPUNIT_VERSION in a way Codebook does not follow',
      ),
      otherFiles,
      otherFiles,
      unknown('its text has a "endif", which Codebook does not follow'),
      unknown(
        'it uses --configuration=ci.xml in a way Codebook does not follow',
      ),
      otherFiles,
    ])
    assert.equal(
      newRule,
      unknown(
        'this version of simple-phpunit decides by a rule that Codebook does not know',
      ),
    )
    assert.equal(
      noVersion,
      unknown('its source does not name its version', 'vendor/bin/phpunit'),
    )
    assert.equal(inComments, 'simple-phpunit 12.5.6 by ./phpunit')
    assert.equal(withAnother, 'phpunit 12.5.4 by vendor/bin/phpunit')
  },
)

// Value: protects=a fresh clone is refused with the command that completes it, and a project with its packages but no PHPUnit with where Codebook looked; fails_when=the run starts and ends with PHP's "Could not open input file", the wrong command is named, or a program outside the repository is taken; no_claim=that the command succeeds
test(
  'a project without its dependencies is refused with the command that installs them',
  php,
  async (context) => {
    // Act
    const answers = [
      await findIn(context, { 'composer.json': '{}' }),
      await findIn(context, { 'composer.json': '{}', 'composer.lock': '{}' }),
      await findIn(context, { phpunit: OWN_SCRIPT, 'composer.lock': '{}' }),
      await findIn(context, {
        'composer.json': JSON.stringify({
          config: { 'bin-dir': 'programs' },
          scripts: { test: '../../../phpunit' },
        }),
        'composer.lock': '{}',
        'vendor/autoload.php': '<?php',
      }),
    ]

    // Assert
    assert.deepEqual(answers, [
      'dependencies-missing: "." has no `vendor/bin/phpunit`. Run `composer update` in that folder, then start again. Nothing of the project was run.',
      'dependencies-missing: "." has no `vendor/bin/phpunit`. Run `composer install` in that folder, then start again. Nothing of the project was run.',
      'dependencies-missing: "." has no `vendor/symfony/phpunit-bridge`. Run `composer install` in that folder, then start again. Nothing of the project was run.',
      'dependencies-missing: The packages of "." are installed, and no PHPUnit is among them. Codebook looked for what the scripts of its composer.json call, for `programs/phpunit`, `bin/phpunit`, `./phpunit` and `programs/simple-phpunit`, and for a phar such as `tools/phpunit.phar`. If the development packages were left out, run `composer install` in that folder, then start again; if PHPUnit lies elsewhere in the repository, a script of composer.json that calls it leads there. Nothing of the project was run.',
    ])
  },
)
