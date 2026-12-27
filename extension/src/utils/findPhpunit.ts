import { createHash } from 'node:crypto'
import { access, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { z } from 'zod'

import type { PHPUNIT_RUNNERS } from '../constants'
import type { StudyError } from '../errors'

import { askPhpCheck, type PhpChecker } from './askPhpCheck'
import { phpTestRefusal } from './phpTestRefusal'
import type { PhpunitSetting } from './readPhpunitSettings'

/** The PHPUnit a run starts; it is installed already. */
export type PhpunitInstallation = {
  runner: (typeof PHPUNIT_RUNNERS)[number]
  /** The file PHP is given, relative to the package's folder: `vendor/bin/phpunit` or `./phpunit`. */
  script: string
  /** As it names itself: `13.4.8`. */
  version: string
}

/** The variables by which `simple-phpunit` chooses the installation it starts, and installs when it is not there. */
type BridgeSetting =
  | 'SYMFONY_PHPUNIT_VERSION'
  | 'SYMFONY_MAX_PHPUNIT_VERSION'
  | 'SYMFONY_PHPUNIT_DIR'
  | 'SYMFONY_PHPUNIT_REMOVE'
  | 'SYMFONY_PHPUNIT_REQUIRE'
  | 'SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT'

/** How `simple-phpunit` tells whether the installation on disk is the one it wants. Under another rule Codebook's comparison would mean nothing. */
const KNOWN_RULE = [
  String.raw`$configurationHash = md5(implode(\PHP_EOL, [md5_file(__FILE__), $SYMFONY_PHPUNIT_REMOVE, $SYMFONY_PHPUNIT_REQUIRE, (int) $PHPUNIT_REMOVE_RETURN_TYPEHINT]));`,
  `$PHPUNIT_VERSION_DIR = sprintf('phpunit-%s-%d', $PHPUNIT_VERSION, $PHPUNIT_REMOVE_RETURN_TYPEHINT);`,
  `if (!file_exists("$PHPUNIT_DIR/$PHPUNIT_VERSION_DIR/phpunit") || $configurationHash !== @file_get_contents("$PHPUNIT_DIR/.$PHPUNIT_VERSION_DIR.md5")) {`,
]
/** The configurations `simple-phpunit` looks for, in its order, which is not PHPUnit's. */
const BRIDGE_CONFIGURATIONS = ['.xml', '.xml.dist', '.dist.xml']
/** Where every release of PHPUnit says its version. */
const VERSION_IN_SOURCE = /new VersionId\(\s*'(\d[^']*)'/
const PLAIN_VERSION = /^\d+(?:\.\d+)*$/
/** What PHP's `FILTER_VALIDATE_BOOLEAN` takes for true. */
const TRUE_TEXT = /^\s*(?:1|true|on|yes)\s*$/i

const scriptAnswerSchema = z.union([
  z.object({
    values: z.record(z.string(), z.string()),
    included: z.string(),
  }),
  z.object({ unknown: z.string() }),
])

const readText = (path: string): Promise<string | undefined> =>
  readFile(path, 'utf8').catch(() => undefined)

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

function unknownPhpunit(runner: string, what: string): StudyError {
  return phpTestRefusal(
    'phpunit-unknown',
    `Codebook cannot tell which PHPUnit ${runner} starts: ${what}. A run must not install or change one, so it was not started.`,
    { runner },
  )
}

/** Names the command that installs a project's dependencies. */
async function installCommandOf(packageRoot: string): Promise<string> {
  const hasLock = await exists(join(packageRoot, 'composer.lock'))
  return `composer ${hasLock ? 'install' : 'update'}`
}

/** Refuses a project whose dependencies are not installed, with the command that installs them. */
async function missingDependencies(
  packageRoot: string,
  shownRoot: string,
  what: string,
): Promise<StudyError> {
  return phpTestRefusal(
    'dependencies-missing',
    `"${shownRoot}" has no \`${what}\`. Run \`${await installCommandOf(packageRoot)}\` in that folder, then start again.`,
    { packageRoot: shownRoot },
  )
}

/** Refuses a project without the PHPUnit that Codebook starts. Where its packages are there, an install helps only when the development ones were left out. */
async function missingPhpunit(
  packageRoot: string,
  shownRoot: string,
  script: string,
): Promise<StudyError> {
  if (!(await exists(join(packageRoot, 'vendor/autoload.php'))))
    return missingDependencies(packageRoot, shownRoot, script)
  return phpTestRefusal(
    'dependencies-missing',
    `The packages of "${shownRoot}" are installed, but \`${script}\` is not there. This version of Codebook starts only that one, or a \`./phpunit\` that calls simple-phpunit: no PHPUnit in another folder (Composer's \`bin-dir\`), and none as a phar. If the development packages were left out, run \`${await installCommandOf(packageRoot)}\` in that folder, then start again.`,
    { packageRoot: shownRoot },
  )
}

/** Reads the version a PHPUnit names in its own source. */
async function versionOf(
  phpunitFolder: string,
  runner: string,
): Promise<string> {
  const text = await readText(join(phpunitFolder, 'src/Runner/Version.php'))
  const version = VERSION_IN_SOURCE.exec(text ?? '')?.[1]
  if (version === undefined)
    throw unknownPhpunit(runner, 'its source does not name its version')
  return version
}

/** Compares two versions of digits and dots as PHP's `version_compare` does. @example isLower('9.6', '13') // => true */
function isLower(version: string, other: string): boolean {
  const own = version.split('.').map(Number)
  const others = other.split('.').map(Number)
  const differsAt = own.findIndex((number, index) => number !== others[index])
  // Of two that begin alike the longer one is the later one.
  if (differsAt === -1) return own.length < others.length
  return (own[differsAt] ?? 0) < (others[differsAt] ?? -1)
}

/** Gives the folder whose `composer.json` is the project's, as `simple-phpunit` walks up to it: the bridge's own package has one too and is passed over. */
async function composerRootOf(folder: string): Promise<string | undefined> {
  for (let current = folder; ; current = dirname(current)) {
    if (
      (await exists(join(current, 'composer.json'))) &&
      !(await exists(join(current, 'DeprecationErrorHandler.php')))
    )
      return current
    if (dirname(current) === current) return undefined
  }
}

/** One question to the settings of `simple-phpunit`, answered in its own order: the script, `<server>`, `<env>`, its default. */
type BridgeAnswers = (name: BridgeSetting) => string

/**
 * Makes the answers `simple-phpunit` would find. A run's environment names none of its variables ({@link buildPhpEnvironment}), so the project's script and configuration decide.
 * @param input - The package's folder, the folder below which the default installation lies, what the script and the configurations set, and the text of `simple-phpunit.php`, which holds each default as a literal.
 */
async function bridgeAnswersOf(input: {
  packageRoot: string
  composerRoot: string
  scriptValues: Readonly<Record<string, string>>
  settings: readonly PhpunitSetting[]
  bridge: string
}): Promise<BridgeAnswers> {
  const configurations = BRIDGE_CONFIGURATIONS.filter((suffix) =>
    input.bridge.includes(`'${suffix}'`),
  ).map((suffix) => join(input.packageRoot, `phpunit${suffix}`))
  let inForce: string | undefined
  for (const path of configurations)
    if (await exists(path)) {
      inForce = path
      break
    }
  const own = input.settings.filter(({ file }) => file === inForce)
  const configured = (name: BridgeSetting): string | undefined =>
    ['server', 'env']
      .map((wanted) =>
        own.find(
          (setting) => setting.element === wanted && setting.name === name,
        ),
      )
      .find((setting) => setting !== undefined)?.value
  return (name) =>
    input.scriptValues[name] ??
    configured(name) ??
    defaultOf(name, input.bridge, input.composerRoot)
}

/** Reads what `simple-phpunit` takes where nothing sets a variable: a literal of its text, or `false`. */
function defaultOf(
  name: BridgeSetting,
  bridge: string,
  composerRoot: string,
): string {
  const asked = new RegExp(String.raw`getEnvVar\('${name}', ([^)]+)\)`, 'g')
  const defaults = new Set(
    [...bridge.matchAll(asked)].map(([, written]) => written),
  )
  const [written = ''] = defaults
  if (defaults.size !== 1)
    throw unknownPhpunit('./phpunit', `simple-phpunit has no plain ${name}`)
  if (written === 'false') return ''
  const [, isBelowRoot, literal] =
    /^(\$root\.)?'([^'\\]*)'$/.exec(written) ?? []
  if (literal === undefined)
    throw unknownPhpunit('./phpunit', `simple-phpunit has no plain ${name}`)
  return isBelowRoot ? composerRoot + literal : literal
}

/** The installation `simple-phpunit` wants: its folder, its version and the mark it leaves for the settings it was made with. */
async function wantedInstallation(
  answers: BridgeAnswers,
  packageRoot: string,
  bridgePath: string,
): Promise<{ folder: string; name: string; version: string; mark: string }> {
  const asked = answers('SYMFONY_PHPUNIT_VERSION')
  const highest = answers('SYMFONY_MAX_PHPUNIT_VERSION')
  if (![asked, highest || asked].every((text) => PLAIN_VERSION.test(text)))
    throw unknownPhpunit('./phpunit', `it wants PHPUnit "${asked}"`)
  const version = highest && isLower(highest, asked) ? highest : asked
  const withoutHints = TRUE_TEXT.test(
    answers('SYMFONY_PHPUNIT_REMOVE_RETURN_TYPEHINT'),
  )
    ? 1
    : 0
  const mark = createHash('md5')
    .update(
      [
        createHash('md5')
          .update(await readFile(bridgePath))
          .digest('hex'),
        answers('SYMFONY_PHPUNIT_REMOVE'),
        answers('SYMFONY_PHPUNIT_REQUIRE'),
        withoutHints,
      ].join('\n'),
    )
    .digest('hex')
  return {
    folder: resolve(packageRoot, answers('SYMFONY_PHPUNIT_DIR')),
    name: `phpunit-${version}-${withoutHints}`,
    version,
    mark,
  }
}

/** Finds the bridge a project's `./phpunit` starts, and refuses a text of either that Codebook does not know. */
async function readBridge(
  checker: PhpChecker,
  packageRoot: string,
  shownRoot: string,
): Promise<{
  path: string
  text: string
  scriptValues: Readonly<Record<string, string>>
}> {
  const asked = await askPhpCheck(
    checker,
    { ask: 'phpunit-script', files: [join(packageRoot, 'phpunit')] },
    scriptAnswerSchema,
  )
  if ('failure' in asked)
    throw unknownPhpunit('./phpunit', 'PHP could not read it')
  if ('unknown' in asked.answer)
    throw unknownPhpunit('./phpunit', asked.answer.unknown)
  const { included, values } = asked.answer
  if (!['simple-phpunit', 'simple-phpunit.php'].includes(basename(included)))
    throw unknownPhpunit(
      './phpunit',
      'it loads other files than simple-phpunit',
    )
  const path = await realpath(
    join(dirname(included), 'simple-phpunit.php'),
  ).catch(() => undefined)
  if (path === undefined)
    throw await missingDependencies(
      packageRoot,
      shownRoot,
      'vendor/symfony/phpunit-bridge',
    )
  const text = await readFile(path, 'utf8')
  if (!KNOWN_RULE.every((line) => text.includes(line)))
    throw unknownPhpunit(
      './phpunit',
      'this version of simple-phpunit decides by a rule that Codebook does not know',
    )
  return { path, text, scriptValues: values }
}

/** Compares the installation `./phpunit` wants with the one on disk; any difference would make it remove that one and install another. */
async function findSymfonyPhpunit(
  checker: PhpChecker,
  packageRoot: string,
  shownRoot: string,
  settings: readonly PhpunitSetting[],
): Promise<PhpunitInstallation> {
  const bridge = await readBridge(checker, packageRoot, shownRoot)
  const wanted = await wantedInstallation(
    await bridgeAnswersOf({
      packageRoot,
      composerRoot:
        (await composerRootOf(dirname(bridge.path))) ??
        (await composerRootOf(packageRoot)) ??
        packageRoot,
      scriptValues: bridge.scriptValues,
      settings,
      bridge: bridge.text,
    }),
    packageRoot,
    bridge.path,
  )
  const installed = join(wanted.folder, wanted.name)
  const mark = await readText(join(wanted.folder, `.${wanted.name}.md5`))
  if (mark !== wanted.mark || !(await exists(join(installed, 'phpunit'))))
    throw phpTestRefusal(
      'phpunit-missing',
      `\`./phpunit\` wants PHPUnit ${wanted.version} in "${relative(packageRoot, wanted.folder)}" and would install it now: what is there is missing or made for other settings. Run \`./phpunit install\` in "${shownRoot}", then start again.`,
      { packageRoot: shownRoot },
    )
  return {
    runner: 'simple-phpunit',
    script: './phpunit',
    version: await versionOf(installed, './phpunit'),
  }
}

/**
 * Finds the PHPUnit that a project's own command would start, without starting, installing or changing anything.
 *
 * Why it exists: Symfony's `./phpunit` removes its PHPUnit and downloads another one whenever a setting changed, and a learner who agreed to one test did not agree to that. So what it wants is worked out from the script, the configuration and `simple-phpunit`'s own rule, and compared with what is on disk; whatever Codebook cannot follow for certain is refused.
 * Called by {@link planPhpTestExecution}, and once more right before the test starts.
 *
 * @param checker - The PHP of the run, whose tokenizer reads `./phpunit`.
 * @param packageRoot - The real folder PHPUnit starts in, and how sentences name it.
 * @param settings - What the project's PHPUnit configurations set.
 * @returns The installation in force.
 * @throws `PHP_TEST_SOURCE_REFUSED` with `dependencies-missing`, `phpunit-missing` or `phpunit-unknown`.
 * @example await findPhpunit(checker, { realPath: '/repo', path: '.' }, settings) // => { runner: 'phpunit', script: 'vendor/bin/phpunit', version: '13.4.8' }
 */
export async function findPhpunit(
  checker: PhpChecker,
  {
    realPath: packageRoot,
    path: shownRoot,
  }: { realPath: string; path: string },
  settings: readonly PhpunitSetting[],
): Promise<PhpunitInstallation> {
  const own = await readText(join(packageRoot, 'phpunit'))
  if (own?.includes('simple-phpunit'))
    return findSymfonyPhpunit(checker, packageRoot, shownRoot, settings)
  const script = 'vendor/bin/phpunit'
  if (!(await exists(join(packageRoot, script)))) {
    // `composer install` would not help a project whose only PHPUnit is the one the bridge downloads.
    if (await exists(join(packageRoot, 'vendor/bin/simple-phpunit')))
      throw unknownPhpunit(
        'vendor/bin/simple-phpunit',
        'this version of Codebook follows it only through a `./phpunit` of the project',
      )
    throw await missingPhpunit(packageRoot, shownRoot, script)
  }
  return {
    runner: 'phpunit',
    script,
    version: await versionOf(
      join(packageRoot, 'vendor/phpunit/phpunit'),
      script,
    ),
  }
}
