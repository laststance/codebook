import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { z } from 'zod'

import {
  HERD_XDEBUG_FOLDER,
  PHP_CHECK_TIMEOUT_MS,
  PHP_MINIMUM_VERSION,
  PHP_READER_FUNCTIONS,
  XDEBUG_INSTALL_PAGE,
  XDEBUG_MINIMUM_MAJOR,
} from '../constants'
import type { PhpCompiler } from '../phpDebugTypes'

import { askPhpCheck, type PhpChecker } from './askPhpCheck'
import { findExecutable } from './findExecutable'
import { isFile } from './isFile'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'
import { secondsText } from './secondsText'

/** The PHP of a run with what Codebook needs of it. */
export type PhpInstallation = {
  /** The first `php` of `PATH`, as found: a wrapper of the learner's may set what its PHP needs. */
  php: string
  /** The program that `php` leads to, as PHP itself names it, with its identity at the check: a version manager's `php` stays the same file. */
  binary: { path: string; identity: FileIdentity | undefined }
  version: string
  xdebug: {
    file: string
    /** Whether PHP loads it by its own settings; else the run loads it. */
    isLoaded: boolean
    version: string
  }
  /** Absent when OPcache is built into PHP. */
  opcacheFile?: string
  /** What PHP says it scans for settings; empty when it scans nothing. */
  scanPath: string
  /** Whether its `error_reporting` holds deprecations, as it does by default. */
  reportsDeprecations: boolean
  readingSettings: PhpCompiler['readingSettings']
}

/** Why no run can start with this machine's PHP: a sentence, and the version when PHP told it. */
type MissingPhp = { missing: string; version?: string }

/** What a PHP is looked for, as the sentences about a missing one say it. */
type PhpPurpose = {
  /** Who needs it: `a php-test run`, `a PHP stop`. */
  subject: string
  /** What runs, in the plural: `PHP tests`. */
  runs: string
}

/** What {@link readPhpInstallation} looks for unless it is told otherwise. */
const PHP_TEST_PURPOSE: PhpPurpose = {
  subject: 'a php-test run',
  runs: 'PHP tests',
}

/** What PHP is looked for when it only serves the pages of an application: no Xdebug. */
export const LARAVEL_PAGE_PURPOSE: PhpPurpose = {
  subject: 'a Laravel page run',
  runs: 'Laravel pages',
}
/** What PHP is looked for when a stop of a page run lies in PHP. */
export const LARAVEL_STOP_PURPOSE: PhpPurpose = {
  subject: 'a PHP stop',
  runs: 'Laravel pages',
}

/** The machine PHP is looked for on; a test names its own. */
export type PhpPlaces = {
  purpose?: PhpPurpose
  platform?: NodeJS.Platform
  herdFolder?: string
  /** How long PHP may take to answer; {@link PHP_CHECK_TIMEOUT_MS} by default. */
  timeoutMs?: number
}

const installationAnswerSchema = z.object({
  version: z.string(),
  binary: z.string(),
  system: z.string(),
  extensionDirectory: z.string(),
  xdebugVersion: z.string(),
  xdebugFiles: z.array(z.string()),
  hasOpcache: z.boolean(),
  opcacheFiles: z.array(z.string()),
  scanPath: z.string(),
  canTellScanPath: z.boolean(),
  disabledFunctions: z.string(),
  reportsDeprecations: z.boolean(),
  readingSettings: z.record(z.string(), z.string()),
})
type InstallationAnswer = z.infer<typeof installationAnswerSchema>

/** How PHP names the systems a run can start on. */
const SYSTEM_NAMES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'Darwin',
  linux: 'Linux',
}

/** Reads `8.10` of `8.10.2` as two numbers. @example isOlder('8.0.30', '8.1') // => true */
function isOlder(version: string, minimum: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  const [neededMajor = 0, neededMinor = 0] = minimum.split('.').map(Number)
  return major === neededMajor ? minor < neededMinor : major < neededMajor
}

function isReadableFile(path: string): Promise<boolean> {
  return access(path, constants.R_OK).then(
    () => true,
    () => false,
  )
}

/** Names a function that Codebook needs and this PHP turns off, or nothing. */
function turnedOffFunction(answer: InstallationAnswer): string | undefined {
  if (!answer.canTellScanPath) return 'phpinfo'
  const turnedOff = new Set(
    answer.disabledFunctions.toLowerCase().split(/[\s,]+/),
  )
  return PHP_READER_FUNCTIONS.find((name) => turnedOff.has(name))
}

/** Says why a PHP that answered cannot run here, before Xdebug is looked for. */
async function refusalOf(
  php: string,
  answer: InstallationAnswer,
  systemName: string,
  subject: string,
): Promise<string | undefined> {
  // A PHP in a container names a program that is not there, or another system.
  if (answer.system !== systemName || !(await isFile(answer.binary)))
    return inContainerSentence(php)
  if (isOlder(answer.version, PHP_MINIMUM_VERSION))
    return `The \`php\` on PATH (${php}) is PHP ${answer.version}; ${subject} needs PHP ${PHP_MINIMUM_VERSION} or later.`
  return undefined
}

/** Says which function that Codebook's debugger needs this PHP turns off, or nothing. */
function turnedOffSentence(
  php: string,
  answer: InstallationAnswer,
): string | undefined {
  const turnedOff = turnedOffFunction(answer)
  return turnedOff === undefined
    ? undefined
    : `PHP ${answer.version} (${php}) turns off \`${turnedOff}\` in its setting \`disable_functions\`. Codebook needs it to read ${turnedOff === 'phpinfo' ? "the folders of PHP's settings" : 'values without running code of the program'}.`
}

function inContainerSentence(php: string): string {
  return `The \`php\` on PATH (${php}) runs in a container or on another machine, where Codebook's debugger cannot follow it.`
}

/** Says why there is no answer. */
function noAnswerSentence(
  { php, timeoutMs = PHP_CHECK_TIMEOUT_MS }: PhpChecker,
  end: { failure: 'timeout' } | { failure: 'no-answer'; said: string },
): string {
  if (end.failure === 'timeout')
    return `The \`php\` on PATH (${php}) did not answer within ${secondsText(timeoutMs)}.`
  // Codebook's script lies outside of a container, so a PHP in one does not find it.
  return end.said.includes('Could not open input file')
    ? inContainerSentence(php)
    : `The \`php\` on PATH (${php}) ended without an answer to Codebook. Run \`php --version\` in a terminal to see why.`
}

/** Where PHP finds the extensions that its settings name without a folder. */
function extensionFolderOf(answer: InstallationAnswer, folder: string): string {
  return resolve(folder, answer.extensionDirectory)
}

/** The files that PHP's settings name as an extension. PHP takes a name without a folder from its extension folder, with or without its ending. */
function namedFiles(
  names: readonly string[],
  extensionFolder: string,
): string[] {
  return names
    .flatMap((name) => [name, `${name}.so`])
    .map((name) => resolve(extensionFolder, name))
}

/** The files that can be this PHP's Xdebug, the most certain one first. */
function xdebugCandidates(
  answer: InstallationAnswer,
  folder: string,
  herdFolder: string,
): string[] {
  const extensionFolder = extensionFolderOf(answer, folder)
  const inFolder = join(extensionFolder, 'xdebug.so')
  if (answer.xdebugVersion)
    return [...namedFiles(answer.xdebugFiles, extensionFolder), inFolder]
  const [major, minor] = answer.version.split('.')
  const machine = process.arch === 'arm64' ? 'arm64' : 'x86'
  return [inFolder, join(herdFolder, `xdebug-${major}${minor}-${machine}.so`)]
}

/** The files that can be this PHP's OPcache, the most certain one first. Homebrew's settings lead `extension_dir` to another folder than the one its OPcache lies in, and name that file in full. */
function opcacheCandidates(
  answer: InstallationAnswer,
  withoutSettings: InstallationAnswer,
  folder: string,
): string[] {
  const extensionFolder = extensionFolderOf(answer, folder)
  return [
    ...namedFiles(answer.opcacheFiles, extensionFolder),
    join(extensionFolder, 'opcache.so'),
    // PHP's built-in folder.
    join(extensionFolderOf(withoutSettings, folder), 'opcache.so'),
  ]
}

/** An extension's file that this PHP can load, and what PHP says of itself with that file and no settings. */
type FoundExtension = { file: string; answer: InstallationAnswer }

/** Tries each file in a PHP that reads no settings; one built for another PHP does not load. */
async function findExtension(
  checker: PhpChecker,
  candidates: readonly string[],
  isLoaded: (answer: InstallationAnswer) => boolean,
): Promise<FoundExtension | undefined> {
  for (const file of new Set(candidates)) {
    if (!(await isReadableFile(file))) continue
    const asked = await askPhpCheck(
      checker,
      {
        ask: 'installation',
        phpArguments: ['-n', '-d', `zend_extension=${file}`],
      },
      installationAnswerSchema,
    )
    if ('answer' in asked && isLoaded(asked.answer))
      return { file, answer: asked.answer }
  }
  return undefined
}

/** Whether a version of Xdebug is too old for a run. */
function isOldXdebug(version: string): boolean {
  return Number.parseInt(version, 10) < XDEBUG_MINIMUM_MAJOR
}

/**
 * Finds the first `php` of `PATH`, its Xdebug and its OPcache, and refuses a PHP that a run could not trust; or says what is missing.
 *
 * Why it exists: Codebook installs nothing and changes no `php.ini`, so everything a pause needs has to be found, and proven to load, before the learner is asked. PHP itself is asked for it: the folder of its settings and its extensions differ between Homebrew, Laravel Herd and the distributions.
 * Called by {@link planPhpTestExecution} for each run, never with an answer of an earlier one: an Xdebug that went away since would let the test run without a pause. Called by the environment for `codebook_status` and a start's prerequisites.
 *
 * @param environment - The run's environment ({@link buildPhpEnvironment}).
 * @param folder - Where the test will start.
 * @param signal - Ends the checks.
 * @param places - What PHP is looked for, the system, Laravel Herd's folder of Xdebug files, and PHP's time to answer.
 * @returns The installation, or the sentence that names what is missing.
 * @throws The signal's reason when the run was stopped.
 * @example await readPhpInstallation({ PATH: '/opt/homebrew/bin' }, '/repo', signal) // => { php: '/opt/homebrew/bin/php', version: '8.5.13', xdebug: { … }, … }
 */
export async function readPhpInstallation(
  environment: Readonly<Record<string, string>>,
  folder: string,
  signal: AbortSignal,
  places: PhpPlaces = {},
): Promise<PhpInstallation | MissingPhp> {
  const asked = await askInstalledPhp(environment, folder, signal, places)
  if ('missing' in asked) return asked
  const { checker, answer } = asked
  const missing = turnedOffSentence(checker.php, answer)
  if (missing) return { missing, version: answer.version }
  return withExtensions(checker, answer, places)
}

/**
 * Finds the first `php` of `PATH` for a program that runs without a debugger, or says what is missing; no Xdebug is looked for.
 *
 * Why it exists: a page run without a PHP stop, and the server of a saved session, need the learner's PHP alone.
 * Called by {@link planLaravelRun}, and by {@link createPhpStatusCheck} for the readiness of `laravel-dev`.
 * @param environment - The run's environment ({@link buildPhpEnvironment}).
 * @param folder - Where PHP will start.
 * @param signal - Ends the check.
 * @param places - As for {@link readPhpInstallation}.
 * @returns Its path as found and its version, or the sentence that names what is missing.
 * @throws The signal's reason when the run was stopped.
 * @example await readPlainPhp({ PATH: '/opt/homebrew/bin' }, '/repo', signal) // => { php: '/opt/homebrew/bin/php', version: '8.5.13' }
 */
export async function readPlainPhp(
  environment: Readonly<Record<string, string>>,
  folder: string,
  signal: AbortSignal,
  places: PhpPlaces = {},
): Promise<{ php: string; version: string } | MissingPhp> {
  const asked = await askInstalledPhp(environment, folder, signal, places)
  return 'missing' in asked
    ? asked
    : { php: asked.checker.php, version: asked.answer.version }
}

/** Finds the first `php` of `PATH` and asks it about itself; a PHP that is too old, or no program of this machine, is refused. */
async function askInstalledPhp(
  environment: Readonly<Record<string, string>>,
  folder: string,
  signal: AbortSignal,
  places: PhpPlaces,
): Promise<{ checker: PhpChecker; answer: InstallationAnswer } | MissingPhp> {
  const { timeoutMs, purpose = PHP_TEST_PURPOSE } = places
  const systemName = SYSTEM_NAMES[places.platform ?? process.platform]
  if (systemName === undefined)
    return {
      missing: `${purpose.runs} run on macOS and Linux only in this version.`,
    }
  const php = await findExecutable('php', environment.PATH ?? '')
  if (php === undefined)
    return {
      missing: `No \`php\` was found on PATH. Install PHP ${PHP_MINIMUM_VERSION} or later, or start the editor where \`php\` is found.`,
    }
  const checker = { php, environment, folder, signal, timeoutMs }
  const asked = await askPhpCheck(
    checker,
    { ask: 'installation' },
    installationAnswerSchema,
  )
  if ('failure' in asked) return { missing: noAnswerSentence(checker, asked) }
  const { answer } = asked
  const missing = await refusalOf(php, answer, systemName, purpose.subject)
  return missing ? { missing, version: answer.version } : { checker, answer }
}

/** Gives the Xdebug that was found, or says what is the matter with it, or that there is none. */
function usableXdebug(
  named: string,
  { extensionDirectory, xdebugVersion: loaded }: InstallationAnswer,
  found: FoundExtension | undefined,
  subject: string,
): FoundExtension | string {
  const version = loaded || found?.answer.xdebugVersion
  if (version && isOldXdebug(version))
    return `${named} has Xdebug ${version}; ${subject} needs Xdebug ${XDEBUG_MINIMUM_MAJOR}.`
  if (found) return found
  return loaded
    ? `${named} loads Xdebug ${loaded}, but Codebook found its file neither in PHP's settings nor in ${extensionDirectory}. Codebook needs the file to check the stops before anything runs.`
    : `${named} has no Xdebug: it is not loaded, not in ${extensionDirectory}, and Laravel Herd ships none for it. Install Xdebug ${XDEBUG_MINIMUM_MAJOR} for this PHP: ${XDEBUG_INSTALL_PAGE}`
}

/** Says that OPcache's file was not found, and whether PHP loads one all the same. */
function noOpcacheSentence(
  named: string,
  { extensionDirectory, hasOpcache }: InstallationAnswer,
): string {
  return hasOpcache
    ? `${named} loads OPcache, but Codebook found its file neither in PHP's settings nor in ${extensionDirectory}. Codebook needs the file to ask PHP which lines hold code before anything runs.`
    : `${named} has no OPcache, by which Codebook asks PHP which lines hold code before anything runs. Install the OPcache of this PHP.`
}

/** Completes a PHP that can run a test with its Xdebug and its OPcache. */
async function withExtensions(
  checker: PhpChecker,
  answer: InstallationAnswer,
  { herdFolder = HERD_XDEBUG_FOLDER, purpose = PHP_TEST_PURPOSE }: PhpPlaces,
): Promise<PhpInstallation | MissingPhp> {
  const { version } = answer
  const named = `PHP ${version} (${checker.php})`
  const xdebug = usableXdebug(
    named,
    answer,
    await findExtension(
      checker,
      xdebugCandidates(answer, checker.folder, herdFolder),
      ({ xdebugVersion }) => xdebugVersion !== '',
    ),
    purpose.subject,
  )
  if (typeof xdebug === 'string') return { version, missing: xdebug }
  const hasOwnOpcache = xdebug.answer.hasOpcache
  const opcache = hasOwnOpcache
    ? undefined
    : await findExtension(
        checker,
        opcacheCandidates(answer, xdebug.answer, checker.folder),
        ({ hasOpcache }) => hasOpcache,
      )
  if (!hasOwnOpcache && !opcache)
    return { version, missing: noOpcacheSentence(named, answer) }
  return {
    php: checker.php,
    binary: { path: answer.binary, identity: readFileIdentity(answer.binary) },
    version,
    xdebug: {
      file: xdebug.file,
      isLoaded: answer.xdebugVersion !== '',
      version: answer.xdebugVersion || xdebug.answer.xdebugVersion,
    },
    ...(opcache ? { opcacheFile: opcache.file } : {}),
    scanPath: answer.scanPath,
    reportsDeprecations: answer.reportsDeprecations,
    readingSettings: answer.readingSettings,
  }
}
