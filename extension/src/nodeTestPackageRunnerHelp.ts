import {
  NODE_TEST_OWN_TIMEOUT_HELP,
  PACKAGE_TEST_RUNNER_API,
} from './constants'
import { NODE_SCRIPT_ARGS_MINIMUM_API } from './nodeScriptArgsConstants'
import { severalNodeNativeTestsEnteredText } from './nodeTestNativeConstants'
import {
  AVA_TEST_REFUSAL,
  FOLLOWED_TEST_RUNNER_NAMES,
  NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION,
  type PackageTestRunner,
} from './packageTestRunnerConstants'
import { testFileAdapterMismatchText } from './utils/assertTestFileFitsAdapter'
import { testReportRefusalsOf } from './utils/verifyNodeNativeTestResult'

/** What the help of the two runners says in each one's own words. */
const RUNNER_TEXTS: Readonly<
  Record<
    PackageTestRunner,
    { declare: string; options: string; command: string; refusals: string[] }
  >
> = {
  jest: {
    declare:
      'the package\'s test script runs jest or "react-scripts test", a jest.config.* or a "jest" key in package.json configures it, or the test file imports @jest/globals',
    options:
      'config names a configuration file that Jest does not find by itself ("config/jest.unit.config.js"); a script that names the same file gives the run its other options and variables. project is the displayName of one Jest project, needed when several projects run the same test file: the refusal lists them. packageRoot is the folder Jest starts in; without it Codebook takes the nearest folder at or above the test that configures Jest or calls it in a script. nodeOptions adds options of Node that no script and no configuration gives, for example { "flags": ["--experimental-vm-modules"] } for tests that are ES modules.',
    command:
      "Before the start Codebook asks the project's own Jest for its configuration (--showConfig) and whether it runs the cited file (--listTests); no test runs for that. It then starts one Node process: Jest with this file alone (--runTestsByPath, --runInBand), the anchored pattern of the test's titles, coverage and watching off, and its transforms, environment (node or jsdom), setup files and projects as configured. The options and variables of the script that runs the cited file apply too (test is asked first, then the package's other scripts that call Jest), apart from options that choose tests, measure, watch or write.",
    refusals: [
      "with the options of every script, no Jest project has the file in its roots, or testMatch, testRegex or testPathIgnorePatterns leaves it out: declare the configuration that runs it as config; the scripts' options that choose files then do not apply.",
      'the file belongs to several Jest projects: declare one as project, or, where they have no displayName, the configuration file of one as config.',
      "the project's testRunner is not jest-circus (Jest's own since version 27), or its runner is not Jest's own: Codebook cannot follow a test there.",
    ],
  },
  mocha: {
    declare:
      'the package\'s test script runs mocha, a .mocharc.* or a "mocha" key in package.json configures it, or the test file imports mocha',
    options:
      'config names a configuration file that Mocha does not find by itself ("test/.mocharc.integration.json"); a script that names the same file gives the run its other options and variables. packageRoot is the folder Mocha starts in, from which it reads relative paths; without it Codebook takes the nearest folder at or above the test that configures Mocha or calls it in a script. nodeOptions adds options of Node that no script and no configuration gives, for example { "imports": ["tsx"] }. Mocha has no projects.',
    command:
      "Before the start Codebook asks the project's own Mocha which command it would start; no test file loads for that. It then starts that one Node process with this file alone, the anchored pattern of the test's titles, parallel mode and watching off, and the modules (require, import), node options, setup files and interface (bdd, tdd, …) as configured. The options and variables of the script that runs the cited file apply too, or, where none does, those of the first script that calls Mocha (test before the others). Mocha prints with its spec reporter.",
    refusals: [],
  },
}

/**
 * The help sections `jest` and `mocha` of a node-test run.
 * Why it exists: their start, their refusals and their result differ from Vitest's, which the rest of the help describes; both share one text, so the two never say different things about the same rule.
 * Called by the node-test help.
 *
 * @param adapter - The runner.
 * @returns The section.
 * @example nodeTestPackageRunnerHelp('mocha').declare // => 'Declare adapter "mocha" (API 1.74 or later) when …'
 */
export function nodeTestPackageRunnerHelp(adapter: PackageTestRunner) {
  const runner = FOLLOWED_TEST_RUNNER_NAMES[adapter]
  const texts = RUNNER_TEXTS[adapter]
  const refusals = testReportRefusalsOf(adapter)
  return {
    declare: `Declare adapter "${adapter}" (API ${PACKAGE_TEST_RUNNER_API} or later) when ${texts.declare}. codebook_status lists the folders that use it under node-test's ${adapter}.`,
    prerequisite: `External Node.js 24 or later (codebook.nodeExecutable) and ${runner} in a node_modules folder of the opened repository. Neither Vitest nor Bun is needed.`,
    options: texts.options,
    titles: `testTitles lists every enclosing describe title, outermost first, then the test's title, as ${runner} prints them. Two tests whose joined titles are the same both run, and the run then attributes its stops to no test.`,
    command: `${texts.command} The run does without a script's words that only a shell can read ($(…)), a variable that has no value in the run ($NAME), and the env file that dotenv, dotenvx or env-cmd loads for the runner: Codebook does not load it. The run's manifest names each as scriptWordsLeftOut, and the script as script; when the test needs such a variable, tell the learner that it is missing.`,
    refusals: [
      ...texts.refusals,
      `${runner} is not installed in the repository, or its installation has no node_modules folders (Yarn Plug'n'Play).`,
      testFileAdapterMismatchText(adapter, '<testFile>', 'vitest'),
    ],
    results: `A stop counts when the cited test's own work reaches it: its calls, awaits, timers and the request handlers of a server it opened. A pause while the file loads, in a hook or in another test is resumed and not counted (node-test.stop-outside-test). At the end ${runner}'s own result must show exactly the cited test; otherwise the run says why, for example "${refusals.noMatch('<testFile>')}", "${refusals.skipped('<testFile>')}" or "${refusals.retried('<testFile>')}" When a second test had started before a stop, the stops belong to no test ("${severalNodeNativeTestsEnteredText('<N>', '<testFile>', '<K>', adapter)}"). A failed assertion stands in the run's output with what was expected and what came.`,
    timeouts: NODE_TEST_OWN_TIMEOUT_HELP,
    history: `A saved history of adapter "${adapter}" has header version ${NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION}; an earlier Codebook skips it and keeps its files.`,
  }
}

/**
 * The help section `otherRunners` of a node-test run: runners without an adapter, and what runs a test of theirs instead.
 * Called by the node-test help.
 *
 * @returns The section.
 * @example nodeTestOtherRunnersHelp().fileRunsByItself // => 'tape, uvu, tap …'
 */
export function nodeTestOtherRunnersHelp() {
  return {
    fileRunsByItself:
      "A test file of tape, uvu or tap, and a file that only calls assert, is a program that Node runs by itself. Use the profile node-script with that file as entry (and packageRoot as the folder its package runs it in): codebook://help/node-script. The whole file runs, every test in it, so declare the stop where the test you explain is the first to reach it, or name in the chat which test each pause belongs to. The runner prints each result; the script ends with exit code 0 when all passed, and with another one when a test failed: nodeScript.end holds the code and the last output. A TypeScript file runs through the repository's tsx.",
    jasmine: `Jasmine runs its spec files in one process, so node-script starts its program: entry "node_modules/jasmine/bin/jasmine.js" and args (API ${NODE_SCRIPT_ARGS_MINIMUM_API}) with the spec file, and --filter=<title> for one spec. The entry must lie inside packageRoot by its real path.`,
    ava: `${AVA_TEST_REFUSAL} Say so, and explain the code from its source, labeled as such.`,
    status:
      "codebook_status lists the folders that declare one of them under node-test's otherRunners.",
  }
}
