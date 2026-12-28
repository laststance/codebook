import { createHash } from 'node:crypto'
import { access, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { z } from 'zod'

import type { PHPUNIT_RUNNERS } from '../constants'
import { StudyError } from '../errors'

import { askPhpCheck, type PhpChecker } from './askPhpCheck'
import type { PhpProject } from './findPhpProject'
import { isFile } from './isFile'
import { phpTestRefusal } from './phpTestRefusal'
import { phpunitProgramsIn } from './phpunitProgramsIn'
import type { PhpunitSettings } from './readPhpunitSettings'

/** The Pest of a project, with what its release does differently from another one. */
export type PestInstallation = {
  /** As it names itself: `4.7.8`. */
  version: string
  /** Whether the name of a test holds the titles of all `describe` blocks around it; before 3.5 it holds the innermost alone. */
  doesNameAllBlocks: boolean
  /** Whether it runs every test in one method, as Pest 1 does. A running test is then known by its name, with the row of a dataset behind it: `it adds with (4, 8)`. */
  hasOneMethod: boolean
  /** Whether it can leave out a test whose files did not change (`pest()->tia()`), and so has to be told not to. */
  canSkipUnchanged: boolean
  /** The folder with the project's `Pest.php`, relative to the folder that holds Pest's packages, where Pest would not look by itself. */
  testDirectory?: string
}

/** The PHPUnit a run starts; it is installed already. */
export type PhpunitInstallation = {
  runner: (typeof PHPUNIT_RUNNERS)[number]
  /** The file PHP is given, relative to the folder the test starts in: `vendor/bin/phpunit`, `../../vendor/bin/phpunit`, `./phpunit`, `tools/phpunit.phar` or `vendor/bin/pest`. */
  script: string
  /** As it names itself: `13.4.8`. */
  version: string
  /** The configuration and the bootstrap file it is given, as {@link loadingOptions} words them; absent where it finds both by itself. */
  options?: readonly string[]
  /** The Pest that starts it; only for the runner `pest`. */
  pest?: PestInstallation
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
/** The configurations each release of `simple-phpunit` looks for, in its order, which is not PHPUnit's, by a line of its text. */
const BRIDGE_CONFIGURATIONS = {
  "foreach (['.xml', '.xml.dist', '.dist.xml'] as $suffix)": [
    'phpunit.xml',
    'phpunit.xml.dist',
    'phpunit.dist.xml',
  ],
  "$getPhpUnitConfig('phpunit.xml')": ['phpunit.xml', 'phpunit.xml.dist'],
}
/** What releases before 7 leave out of a PHPUnit older than 6, which no PHP of a run can start; the default beside it is the plain one. */
const FOR_OLD_PHPUNIT = ".($PHPUNIT_VERSION < 6.0 ? ' symfony/yaml' : '')"
/** Where releases before 7 choose the default for a PHP of today, the first of several. */
const DEFAULTS_BY_PHP = String.raw`if (\PHP_VERSION_ID >= 80000) {`
/** Where every release of PHPUnit says its version. */
const VERSION_IN_SOURCE = /new VersionId\(\s*'(\d[^']*)'/
/** Where a phar of PHPUnit says it: in the name it gives itself, and in its list of packages. */
const VERSION_IN_PHAR =
  /(?:mapPhar\('phpunit-|phpunit\/phpunit: )(\d+(?:\.\d+)*)/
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

/** Gives the first of some paths that is there. */
async function firstExisting(
  paths: readonly string[],
): Promise<string | undefined> {
  for (const path of paths) if (await exists(path)) return path
  return undefined
}

function unknownPhpunit(runner: string, what: string): StudyError {
  return phpTestRefusal(
    'phpunit-unknown',
    `Codebook cannot tell which PHPUnit ${runner} starts: ${what}. A run must not install or change one, so it was not started.`,
    { runner },
  )
}

/** Names the command that installs a project's dependencies. */
export async function installCommandOf(folder: string): Promise<string> {
  const hasLock = await exists(join(folder, 'composer.lock'))
  return `composer ${hasLock ? 'install' : 'update'}`
}

/** Refuses a project whose dependencies are not installed, with the command that installs them. */
export async function missingDependencies(
  { path, shown }: PhpProject['home'],
  what: string,
): Promise<StudyError> {
  return phpTestRefusal(
    'dependencies-missing',
    `"${shown}" has no \`${what}\`. Run \`${await installCommandOf(path)}\` in that folder, then start again.`,
    { packageRoot: shown },
  )
}

/** Refuses a project in which no PHPUnit is found. Where its packages are there, an install helps only when the development ones were left out. */
async function missingPhpunit(home: PhpProject['home']): Promise<StudyError> {
  const { path, shown, composer } = home
  const { bin, vendor } = composer
  const script = `${bin}/phpunit`
  if (!(await exists(join(path, vendor, 'autoload.php'))))
    return missingDependencies(home, script)
  return phpTestRefusal(
    'dependencies-missing',
    `The packages of "${shown}" are installed, and no PHPUnit is among them. Codebook looked for what the scripts of its composer.json call, for \`${script}\`, \`bin/phpunit\`, \`./phpunit\` and \`${bin}/simple-phpunit\`, and for a phar such as \`tools/phpunit.phar\`. If the development packages were left out, run \`${await installCommandOf(path)}\` in that folder, then start again; if PHPUnit lies elsewhere in the repository, a script of composer.json that calls it leads there.`,
    { packageRoot: shown },
  )
}

/**
 * Words the configuration and the bootstrap file for the command line of PHPUnit, which Pest takes too.
 * Called by {@link findPhpunit} and {@link findPest}.
 * @param settings - What the project's own command starts its tests with.
 * @returns The options; empty where PHPUnit finds the configuration by itself.
 * @example loadingOptions({ settings: [], configuration: { path: '/repo/tests/phpunit.xml', isFoundByItself: false } }) // => ['--configuration', '/repo/tests/phpunit.xml']
 */
export function loadingOptions({
  configuration,
  bootstrap,
}: PhpunitSettings): string[] {
  return [
    ...(configuration && !configuration.isFoundByItself
      ? ['--configuration', configuration.path]
      : []),
    ...(bootstrap === undefined ? [] : ['--bootstrap', bootstrap]),
  ]
}

/** Reads the version a PHPUnit names in its own source. */
export async function versionOf(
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
export function isLower(version: string, other: string): boolean {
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
 * @param input - The project's command, the package's folder, the folder below which the default installation lies, what the script and the configurations set, and the text of `simple-phpunit.php`, which holds each default as a literal.
 */
async function bridgeAnswersOf(input: {
  script: string
  packageRoot: string
  composerRoot: string
  scriptValues: Readonly<Record<string, string>>
  settings: PhpunitSettings
  bridge: string
}): Promise<BridgeAnswers> {
  const names = Object.entries(BRIDGE_CONFIGURATIONS).find(([line]) =>
    input.bridge.includes(line),
  )?.[1]
  if (names === undefined) throw unknownRule(input.script)
  const { settings, configuration } = input.settings
  // One that the run names counts for the bridge too; it looks for the others by itself.
  const inForce =
    configuration && !configuration.isFoundByItself
      ? configuration.path
      : await firstExisting(names.map((name) => join(input.packageRoot, name)))
  const own = settings.filter(({ file }) => file === inForce)
  const configured = (name: BridgeSetting): string | undefined =>
    ['server', 'env']
      .map((wanted) =>
        own.find(
          (setting) => setting.element === wanted && setting.name === name,
        ),
      )
      .find((setting) => setting !== undefined)?.value
  return (name) =>
    input.scriptValues[name] ?? configured(name) ?? defaultOf(name, input)
}

/** Refuses a release of `simple-phpunit` whose text decides in another way than the ones Codebook reads. */
function unknownRule(script: string): StudyError {
  return unknownPhpunit(
    script,
    'this version of simple-phpunit decides by a rule that Codebook does not know',
  )
}

/** Reads what `simple-phpunit` takes where nothing sets a variable: a literal of its text, or `false`. */
function defaultOf(
  name: BridgeSetting,
  {
    bridge,
    composerRoot,
    script,
  }: { bridge: string; composerRoot: string; script: string },
): string {
  const asked = new RegExp(String.raw`getEnvVar\('${name}', ([^)]+)\)`, 'g')
  const defaults = new Set(
    [...bridge.replaceAll(FOR_OLD_PHPUNIT, '').matchAll(asked)].map(
      ([, written]) => written,
    ),
  )
  // Of several the first is for PHP 8 or later, which every run has.
  const [written = ''] = defaults
  if (defaults.size !== 1 && !bridge.includes(DEFAULTS_BY_PHP))
    throw unknownRule(script)
  if (written === 'false') return ''
  const [, isBelowRoot, literal] =
    /^(\$root\.)?'([^'\\]*)'$/.exec(written) ?? []
  if (literal === undefined) throw unknownRule(script)
  return isBelowRoot ? composerRoot + literal : literal
}

/** The installation `simple-phpunit` wants: its folder, its version and the mark it leaves for the settings it was made with. */
async function wantedInstallation(
  answers: BridgeAnswers,
  { script, packageRoot }: { script: string; packageRoot: string },
  bridgePath: string,
): Promise<{ folder: string; name: string; version: string; mark: string }> {
  const asked = answers('SYMFONY_PHPUNIT_VERSION')
  const highest = answers('SYMFONY_MAX_PHPUNIT_VERSION')
  if (![asked, highest || asked].every((text) => PLAIN_VERSION.test(text)))
    throw unknownPhpunit(script, `it wants PHPUnit "${asked}"`)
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

/** A project whose PHPUnit is looked for. */
type PhpunitSearch = {
  checker: PhpChecker
  project: PhpProject
  settings: PhpunitSettings
}

/** Compares the installation `simple-phpunit` wants with the one on disk; any difference would make it remove that one and install another. */
async function findBridgePhpunit(
  { project, settings }: PhpunitSearch,
  script: string,
  started: { bridge: string; values: Readonly<Record<string, string>> },
): Promise<PhpunitInstallation> {
  const { start, home } = project
  const packageRoot = start.path
  const path = await realpath(started.bridge).catch(() => undefined)
  if (path === undefined)
    throw await missingDependencies(home, 'vendor/symfony/phpunit-bridge')
  const bridge = await readFile(path, 'utf8')
  if (!KNOWN_RULE.every((line) => bridge.includes(line)))
    throw unknownRule(script)
  const wanted = await wantedInstallation(
    await bridgeAnswersOf({
      script,
      packageRoot,
      composerRoot:
        (await composerRootOf(dirname(path))) ??
        (await composerRootOf(packageRoot)) ??
        packageRoot,
      scriptValues: started.values,
      settings,
      bridge,
    }),
    { script, packageRoot },
    path,
  )
  const installed = join(wanted.folder, wanted.name)
  const mark = await readText(join(wanted.folder, `.${wanted.name}.md5`))
  if (mark !== wanted.mark || !(await exists(join(installed, 'phpunit'))))
    throw phpTestRefusal(
      'phpunit-missing',
      `\`${script}\` wants PHPUnit ${wanted.version} in "${relative(packageRoot, wanted.folder)}" and would install it now: what is there is missing or made for other settings. Run \`${script} install\` in "${start.shown}", then start again.`,
      { packageRoot: start.shown },
    )
  return {
    runner: 'simple-phpunit',
    script,
    version: await versionOf(installed, script),
  }
}

/** Tells what a file is by its real place: PHPUnit's own program, with its source beside it, or Symfony's `simple-phpunit`. */
async function knownProgram(
  path: string,
): Promise<{ phpunitFolder: string } | { bridge: string } | undefined> {
  const real = await realpath(path).catch(() => path)
  const folder = dirname(real)
  if (['simple-phpunit', 'simple-phpunit.php'].includes(basename(real)))
    return { bridge: join(folder, 'simple-phpunit.php') }
  return basename(real) === 'phpunit' &&
    (await isFile(join(folder, 'src/Runner/Version.php')))
    ? { phpunitFolder: folder }
    : undefined
}

/** Follows a script to the program it loads: PHP reads its text and runs none of it. */
async function followScript(
  checker: PhpChecker,
  script: string,
  path: string,
): Promise<{
  program: { phpunitFolder: string } | { bridge: string }
  values: Readonly<Record<string, string>>
}> {
  const own = await knownProgram(path)
  // Composer's own file for simple-phpunit has its name and not its place.
  if (own && (!('bridge' in own) || (await isFile(own.bridge))))
    return { program: own, values: {} }
  const asked = await askPhpCheck(
    checker,
    { ask: 'phpunit-script', files: [path] },
    scriptAnswerSchema,
  )
  if ('failure' in asked) throw unknownPhpunit(script, 'PHP could not read it')
  if ('unknown' in asked.answer)
    throw unknownPhpunit(script, asked.answer.unknown)
  const { included, values } = asked.answer
  const program = await knownProgram(included)
  if (program === undefined)
    throw unknownPhpunit(script, 'it loads other files than PHPUnit')
  return { program, values }
}

/** Gives the folder of the PHPUnit that Composer's own file for the package starts; `undefined` for any other file, and for one of the project's that stands in its place and calls simple-phpunit. */
async function composersPhpunitFolder(
  { path, composer }: PhpProject['home'],
  program: string,
  text: string,
): Promise<string | undefined> {
  if (program !== join(path, composer.bin, 'phpunit')) return undefined
  if (text.includes('simple-phpunit')) return undefined
  const folder = join(path, composer.vendor, 'phpunit/phpunit')
  return (await exists(folder)) ? folder : undefined
}

/** Reads which PHPUnit one file of the project starts. */
async function phpunitOf(
  search: PhpunitSearch,
  path: string,
  script: string,
): Promise<PhpunitInstallation> {
  const text = (await readText(path)) ?? ''
  if (script.endsWith('.phar') || text.includes('__HALT_COMPILER')) {
    const version = VERSION_IN_PHAR.exec(text)?.[1]
    if (version === undefined)
      throw unknownPhpunit(script, 'its source does not name its version')
    return { runner: 'phpunit', script, version }
  }
  const phpunitFolder = await composersPhpunitFolder(
    search.project.home,
    path,
    text,
  )
  const { program, values } = phpunitFolder
    ? { program: { phpunitFolder }, values: {} }
    : await followScript(search.checker, script, path)
  if ('bridge' in program)
    return findBridgePhpunit(search, script, { bridge: program.bridge, values })
  const version = await versionOf(program.phpunitFolder, script)
  return { runner: 'phpunit', script, version }
}

/**
 * Finds the PHPUnit that a project's own command would start, without starting, installing or changing anything.
 *
 * Why it exists: a project calls PHPUnit where Composer put it, by a script of its own, through Symfony's `simple-phpunit` or as a phar, and the first of them that is there is the one it uses. `simple-phpunit` removes its PHPUnit and downloads another one whenever a setting changed, and a learner who agreed to one test did not agree to that: so what it wants is worked out from the script, the configuration and its own rule, and compared with what is on disk.
 * Called by {@link readPhpProjectSettings}, before the learner is asked and once more right before the test starts.
 *
 * @param checker - The PHP of the run, whose tokenizer reads a script.
 * @param project - Where the test starts, and the folder whose packages bring PHPUnit.
 * @param settings - What the project's PHPUnit configurations set, and which one is in force.
 * @returns The installation in force.
 * @throws `PHP_TEST_SOURCE_REFUSED`: `phpunit-missing` when the project's command would install one first, `phpunit-unknown` when Codebook cannot follow any that is there, `dependencies-missing` when none is.
 * @example await findPhpunit(checker, project, settings) // => { runner: 'phpunit', script: 'vendor/bin/phpunit', version: '13.4.8', options: [] }
 */
export async function findPhpunit(
  checker: PhpChecker,
  project: PhpProject,
  settings: PhpunitSettings,
): Promise<PhpunitInstallation> {
  const { start, repository, home } = project
  const search = { checker, project, settings }
  let refusal: StudyError | undefined
  for (const path of await phpunitProgramsIn(home, repository)) {
    const relativePath = relative(start.path, path)
    // PHP's messages and the project's own guides name a file of the folder itself with its dot.
    const script = relativePath.includes('/')
      ? relativePath
      : `./${relativePath}`
    try {
      const found = await phpunitOf(search, path, script)
      return { ...found, options: loadingOptions(settings) }
    } catch (error) {
      // One that would install its PHPUnit first is the project's own: the learner installs it. One that cannot be followed leaves the others.
      if (
        !(error instanceof StudyError) ||
        error.details?.reason === 'phpunit-missing'
      )
        throw error
      refusal ??= error
    }
  }
  throw refusal ?? (await missingPhpunit(home))
}
