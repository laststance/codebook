// What Codebook and its preloads for Jest and Mocha share: the two adapters' names, the preloads' files and what the run hands them.
// Imports only Node built-ins, so the bundled preloads (`jestTestBootstrap.ts`, `mochaTestBootstrap.ts`) stay without other code when the project's Node loads them.
import { join } from 'node:path'

/** The adapters whose runner is a package of the project that runs one test file in one Node process, and that Codebook starts with a preload of its own. */
export const PACKAGE_TEST_RUNNERS = ['jest', 'mocha'] as const

/** One of {@link PACKAGE_TEST_RUNNERS}. */
export type PackageTestRunner = (typeof PACKAGE_TEST_RUNNERS)[number]

/** The name of each runner that Codebook follows with a preload of its own, as the runner's documentation writes it; the sentences about a run and its report carry it. */
export const FOLLOWED_TEST_RUNNER_NAMES = {
  'node-native': 'Node',
  jest: 'Jest',
  mocha: 'Mocha',
} as const

/** An adapter whose run Codebook follows with a preload that keeps the test window and writes a private report. */
export type FollowedTestRunner = keyof typeof FOLLOWED_TEST_RUNNER_NAMES

/** Why a test of AVA cannot run: its command refuses a file that Node starts, and starts each one in a process or thread of its own, which no attach to one process follows. */
export const AVA_TEST_REFUSAL =
  'AVA starts every test file in a process or thread of its own, and Codebook follows one Node process: a test of AVA cannot run here.'

/** The file names each runner takes its configuration from by itself, in the runner's own order; a `jest` or `mocha` key in `package.json` configures it too. */
export const PACKAGE_TEST_RUNNER_CONFIG_FILES: Readonly<
  Record<PackageTestRunner, readonly string[]>
> = {
  jest: [
    'jest.config.js',
    'jest.config.ts',
    'jest.config.mjs',
    'jest.config.mts',
    'jest.config.cjs',
    'jest.config.cts',
    'jest.config.json',
  ],
  mocha: [
    '.mocharc.cjs',
    '.mocharc.js',
    '.mocharc.mjs',
    '.mocharc.yaml',
    '.mocharc.yml',
    '.mocharc.jsonc',
    '.mocharc.json',
  ],
}

/** The `version` a node-test history header is written with for a Jest or Mocha run: builds that know versions 1 to 7 only skip such a history and keep its files on disk. */
export const NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION = 8

/** Environment variable that carries a {@link PackageTestRunnerSetup} as JSON; the preload reads and deletes it before the project's code runs. */
export const PACKAGE_TEST_RUNNER_SETUP_VARIABLE = 'CODEBOOK_TEST_RUNNER_SETUP'

/** Environment variable that names the private file {@link MOCHA_COMMAND_PROBE} writes its answer to. */
export const MOCHA_COMMAND_ANSWER_VARIABLE = 'CODEBOOK_MOCHA_COMMAND_ANSWER'

/** What a run tells its preload. */
export type PackageTestRunnerSetup = {
  /** The private file the preload writes what ran to. */
  report: string
  /** The project's own module the preload stands in front of: Jest's `testRunner` module, or the folder of the `mocha` package, whose `spec` reporter prints the result. */
  runnerModule: string
}

/** File name of the preload for Jest, which is its `testRunner` too. */
export const JEST_TEST_BOOTSTRAP_FILE_NAME = 'jestTestBootstrap.js'

/** File name of the preload for Mocha, which is its reporter too. */
export const MOCHA_TEST_BOOTSTRAP_FILE_NAME = 'mochaTestBootstrap.js'

/** The compiled preload of each runner, beside this module in `dist/` and in the packaged extension. */
export const PACKAGE_TEST_RUNNER_BOOTSTRAPS: Readonly<
  Record<PackageTestRunner, string>
> = {
  jest: join(__dirname, 'jestTestBootstrap.js'),
  mocha: join(__dirname, 'mochaTestBootstrap.js'),
}

/** The preload that asks Mocha's own launcher which command it would start ({@link readMochaCommand}). */
export const MOCHA_COMMAND_PROBE = join(__dirname, 'mochaCommandProbe.js')

/**
 * What the learner does after a Jest or Mocha run ended before its first stop.
 * Set as {@link StudyError.recoveryOverride} by {@link planPackageTestExecution} and {@link OwnedNodeTestRun}, in place of the general `RUNTIME_FAILED` recovery, which is worded for a browser click.
 *
 * @param runner - The run's adapter.
 * @returns The recovery.
 * @example packageTestFailedRecovery('mocha') // => 'Mocha ended the run before the test's first stop; …'
 */
export function packageTestFailedRecovery(runner: PackageTestRunner): string {
  return `${FOLLOWED_TEST_RUNNER_NAMES[runner]} ended the run before the test's first stop; no stop was recorded and no learning was saved. Read the cause for the runner's own error (after a launch it is also in the Codebook test output) and fix what it names in the test's working folder: install a missing dependency, declare the project's own config, packageRoot or nodeOptions, move a stop into code that the cited test runs, or make testTitles name the cited test exactly. Then start a new run deliberately with a new key; never retry automatically.`
}
