// Runs `fallow mutation` on the shipped code a branch changed: small changes (mutants) are made to the changed lines, one at
// a time, and each one that no test near it notices is reported with its line.
//
//   node extension/scripts/run-mutation.mjs [--base origin/main] [--budget-seconds 420] [--max-mutants 250] [--min-score 55]
//
// `pnpm --dir extension mutation` builds `dist`, which the tests run from, and calls it; the `mutation` job of
// .github/workflows/fallow.yml does the same for a pull request.
//
// 1. Fallow plans the mutants of the changed lines in `src` and `skills`; functions that write files, start processes or use
//    the network are left out (its default), and one mutant stays for each line.
// 2. The tests nearest to each changed file are chosen (chooseMutationTests.mjs names the ones that never run here and why).
//    A test file without a recorded time runs once first, and is dropped when it is slow.
// 3. Fallow runs the first `--max-mutants` mutants by its rank (conditions and comparisons in complex functions come first).
//    The number is fixed, so two runs of one commit try the same mutants. Their scores are equal unless a test file ends
//    near the limit of step 2, in one run below it and in the other above (two points at most when measured).
//    A mutant that ends at its time limit counts on neither side of the score: a slow machine ends one too.
// 4. The survivors go to stdout, on a runner also to the job summary and to their lines as warnings. So do the chosen test
//    files that fail without any change, and the files of the checkout that a test changed.
//
// The whole script ends within `--budget-seconds`; what did not run then is no failure as long as some mutants did.
// Exit 0: passed, or nothing to try: no mutant in the changed lines, or only ones Fallow leaves out by its own rules.
// Exit 1: the score of a whole run is below `--min-score`.
// Exit 2: the run could not start or broke, or it measured nothing: every chosen test fails without any change, none was
//    chosen or loaded the changed code, the time ran out before the first mutant was decided, or the plan names mutants in
//    words this script does not know. A run that broke off after some mutants ends with 2 too: their share is no score.
import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { chooseMutationTests } from './utils/chooseMutationTests.mjs'
import {
  describeEmptyPlan,
  describeMutationRun,
  describeNothingMeasured,
} from './utils/describeMutationRun.mjs'
import { dropSlowTests } from './utils/dropSlowTests.mjs'
import { parseSecondsOption } from './utils/parseSecondsOption.mjs'
import { readImports } from './utils/readImports.mjs'
import { readTestTimings } from './utils/readTestTimings.mjs'
import { runBuildWithLimit } from './utils/runBuildWithLimit.mjs'
import { TEST_TIMINGS_FILE } from './utils/testShardConstants.mjs'

const extension = fileURLToPath(new URL('../', import.meta.url))
/** Where the run keeps its settings and reports, relative to the extension; Git ignores it. */
const RUN_FOLDER = '.fallow/mutation-run'
const LOADER = new URL('./utils/mutationLoader.mjs', import.meta.url).href
/** How many tests are chosen: at most five near each changed file, none slower than 1 s, and 90 s for one run of all of them. */
const TEST_LIMITS = {
  testsPerFile: 5,
  slowestMs: 1_000,
  totalMs: 90_000,
  unrecordedMs: 500,
}
/** How long the first run of a test file without a recorded time may take. */
const TRIAL_LIMIT_MS = 2_000
/** The time kept free of the budget for the mutants that already run when Fallow starts no more of them, and for the report. */
const ENDING_MS = 45_000
/** The fewest mutants a score counts from: with fewer, one of them moves the score by more than two points. */
const FEWEST_MUTANTS = 50
/** More processes than this only share the runner's four cores. */
const MOST_PROCESSES = 4
const TEST_FILE =
  /^(?:src\/tests\/[^/]+\.test\.ts|scripts\/tests\/[^/]+\.test\.mjs)$/

/** Reads the command line; a mistake of the caller ends the script with code 2. @example readCommandLine(['--min-score', '60']) // => { base: 'origin/main', budgetMs: 420000, maxMutants: 250, minScore: 60 } */
function readCommandLine(argv) {
  try {
    const { values } = parseArgs({
      args: argv,
      options: {
        base: { type: 'string', default: 'origin/main' },
        'budget-seconds': { type: 'string', default: '420' },
        'max-mutants': { type: 'string', default: '250' },
        'min-score': { type: 'string' },
      },
    })
    const maxMutants = Number(values['max-mutants'])
    if (!Number.isInteger(maxMutants) || maxMutants < 1)
      throw new Error('--max-mutants takes a whole number of 1 or more.')
    const minScore =
      values['min-score'] === undefined
        ? undefined
        : Number(values['min-score'])
    if (minScore !== undefined && !(minScore >= 0 && minScore <= 100))
      throw new Error('--min-score takes a percentage from 0 to 100.')
    return {
      base: values.base,
      budgetMs:
        parseSecondsOption('--budget-seconds', values['budget-seconds']) * 1000,
      maxMutants,
      minScore,
    }
  } catch (error) {
    console.error(`run-mutation: ${error.message}`)
    process.exit(2)
  }
}

const { base, budgetMs, maxMutants, minScore } = readCommandLine(
  process.argv.slice(2),
)
const processes = Math.min(MOST_PROCESSES, availableParallelism())
/** The time left of the budget, counted from the start of this process. */
const msLeft = () => budgetMs - performance.now()

/** Prints one line of progress with the seconds since the start. @example say('80 test files chosen') // prints '[mutation 3 s] 80 test files chosen' */
function say(text) {
  console.log(`[mutation ${Math.round(performance.now() / 1000)} s] ${text}`)
}

/** Writes the settings of one Fallow run: the given tests are the only ones that can notice a change. @example await writeSettings(['src/tests/*.test.ts'], []) */
async function writeSettings(tests, ignored) {
  const settings = {
    // `.fallowrc.json` stays the one place of the shared settings; the measured health baseline pins its text.
    extends: ['../../.fallowrc.json'],
    ignorePatterns: ignored,
    framework: [
      {
        name: 'codebook-mutation-tests',
        detection: { type: 'fileExists', pattern: 'package.json' },
        entryPoints: tests,
        entryPointRole: 'test',
      },
    ],
    mutation: {
      runner: 'node-test',
      include: ['src/**', 'skills/**'],
      ignore: ['src/tests/**', 'scripts/**'],
    },
  }
  await writeFile(
    join(extension, RUN_FOLDER, 'fallow.json'),
    JSON.stringify(settings),
  )
}

/** Runs `fallow mutation` with the written settings and answers its report and whether it broke, or nothing when its time ended first. A report that names an error ends the script with code 2. @example (await runFallow('plan.json', ['--plan'], 60_000)).answer.counts // => { total: 5520, … } */
async function runFallow(reportName, options, timeoutMs) {
  const report = `${RUN_FOLDER}/${reportName}`
  const { status, timedOut } = await runBuildWithLimit({
    command: process.execPath,
    args: [
      join(extension, 'node_modules/fallow/bin/fallow'),
      'mutation',
      ...['--config', `${RUN_FOLDER}/fallow.json`],
      ...['--base', base],
      // A developer runs this before the commit; Fallow writes to no project file either way.
      '--allow-dirty',
      ...['--format', 'json', '--output-file', report, '--quiet'],
      ...options,
    ],
    cwd: extension,
    timeoutMs,
  })
  if (timedOut) return undefined
  const text = await readFile(join(extension, report), 'utf8').catch(() => '')
  const answer = text === '' ? { error: true } : JSON.parse(text)
  if (answer.error === true) {
    console.error(
      `run-mutation: Fallow could not run: ${answer.message ?? 'it wrote no report'}. ${answer.help ?? ''}`,
    )
    process.exit(2)
  }
  // Fallow ends with 0 also for a run its time or its limit ended; an interrupted one ends with 130, and a killed one with no code.
  return { answer, hasFailed: status !== 0 }
}

/** Runs one test file within a limit of time and answers whether it passed the limit. @example await runTrial('src/tests/new.test.ts', 2_000) // => { status: 0, …, timedOut: false } */
function runTrial(test, timeoutMs) {
  return runBuildWithLimit({
    command: process.execPath,
    args: [
      '--test',
      `--test-timeout=${Math.ceil(timeoutMs)}`,
      '--test-reporter=dot',
      `--test-reporter-destination=${RUN_FOLDER}/trial.txt`,
      test,
    ],
    cwd: extension,
    timeoutMs,
  })
}

/** Leaves out the chosen tests that turn out slow or that no time is left to try, and says so. @example await keepQuickTests(['src/tests/new.test.ts'], () => undefined) // => ['src/tests/new.test.ts'] */
async function keepQuickTests(tests, recordedMs) {
  const { kept, slow, untried } = await dropSlowTests({
    tests,
    recordedMs,
    processes,
    limitMs: TRIAL_LIMIT_MS,
    // The changes and the report still need their time.
    msLeft: () => msLeft() - ENDING_MS,
    runTrial,
  })
  const names = (paths) => paths.map((path) => basename(path)).join(', ')
  if (slow.length > 0)
    say(
      `${slow.length} test files take over ${TRIAL_LIMIT_MS / 1000} s and do not run: ${names(slow)}`,
    )
  if (untried.length > 0)
    say(
      `${untried.length} new test files do not run, because no time was left to try them: ${names(untried)}`,
    )
  return kept
}

/** Writes the result to stdout and, on GitHub's runner, to the job summary and to the changed lines. @example await publish({ summary: '## Mutation', annotations: [] }) */
async function publish({ summary, annotations }) {
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
  if (process.env.GITHUB_ACTIONS === 'true')
    for (const annotation of annotations) console.log(annotation)
}

/** Says that the time ended before Fallow reported anything, and answers the exit code. @example await publishTimeOut() // => 2 */
async function publishTimeOut() {
  const result = describeNothingMeasured(
    'The time ran out before Fallow reported a result.',
  )
  await publish(result)
  return result.exitCode
}

/** Counts the mutants of each changed file and answers the files, most mutants first. @example changedFilesOf(plan) // => ['src/a.ts', 'skills/codebook/b.mjs'] */
function changedFilesOf(plan) {
  const counts = new Map()
  for (const { file, disposition } of plan.mutants ?? [])
    if (disposition === 'planned') counts.set(file, (counts.get(file) ?? 0) + 1)
  return [...counts]
    .toSorted((left, right) => right[1] - left[1])
    .map(([file]) => file)
}

/** Chooses the tests of this run and tells which kinds of test were left out. @example await testsFor(['src/a.ts']) // => { all: [1700 paths], chosen: [6 paths] } */
async function testsFor(changedFiles) {
  const imports = await readImports(extension)
  const all = [...imports.keys()].filter((path) => TEST_FILE.test(path))
  const { files: timings } = await readTestTimings(
    join(extension, TEST_TIMINGS_FILE),
  )
  // The timings name the compiled files.
  const recordedMs = (test) =>
    timings[basename(test).replace(/\.ts$/, '.js')]?.totalMs
  const changedPaths = execFileSync(
    'git',
    ['diff', '--name-only', '--relative', '--merge-base', base],
    { cwd: extension, encoding: 'utf8' },
  )
  const { chosen, leftOut } = chooseMutationTests({
    changedFiles,
    tests: all.toSorted(),
    imports,
    changedTests: new Set(changedPaths.split('\n')),
    recordedMs,
    limits: TEST_LIMITS,
  })
  say(
    `${changedFiles.length} changed files, ${chosen.length} test files near them, ${leftOut.size} slower or heavier ones left out`,
  )
  return { all, chosen: await keepQuickTests(chosen, recordedMs) }
}

/** Runs the script; see the head of this file. @example await main() // => 0 */
async function main() {
  await rm(join(extension, RUN_FOLDER), { recursive: true, force: true })
  await rm(join(extension, '.fallow/compiled-mutants'), {
    recursive: true,
    force: true,
  })
  await mkdir(join(extension, RUN_FOLDER), { recursive: true })
  await writeSettings(['src/tests/*.test.ts'], [])
  const plan = await runFallow('plan.json', ['--plan'], msLeft())
  if (plan === undefined) return publishTimeOut()
  const changedFiles = changedFilesOf(plan.answer)
  if (changedFiles.length === 0) {
    const result = describeEmptyPlan(plan.answer, {
      hasFallowFailed: plan.hasFailed,
    })
    await publish(result)
    return result.exitCode
  }
  // Every test process from here on, those of Fallow too, runs the compiled tests through the loader.
  process.env.NODE_OPTIONS =
    `${process.env.NODE_OPTIONS ?? ''} --import ${LOADER}`.trim()
  const { all, chosen } = await testsFor(changedFiles)
  await writeSettings(
    chosen.filter((test) => test.startsWith('src/')),
    // Fallow finds the script tests by itself, so the ones that were not chosen are hidden from it.
    all.filter((test) => test.startsWith('scripts/') && !chosen.includes(test)),
  )
  say(`up to ${maxMutants} mutants run now, ${processes} at a time`)
  const report = await runFallow(
    'report.json',
    [
      ...['--max-mutants', String(maxMutants), '--mutants-per-line', '1'],
      ...[
        '--time-budget',
        `${Math.max(1, Math.floor((msLeft() - ENDING_MS) / 1000))}s`,
      ],
      ...['--mutant-time-cap', '30s', '--retry-scope', 'covering'],
      ...['--concurrency', String(processes)],
      // Texts and tables that are built while a module loads belong to no test, and each of their mutants runs every test.
      '--ignore-static',
      // A repeated run measures again instead of reading the results of the last one.
      '--no-cache',
    ],
    msLeft(),
  )
  if (report === undefined) return publishTimeOut()
  const result = describeMutationRun(report.answer, {
    minScore,
    fewestMutants: FEWEST_MUTANTS,
    testFiles: chosen.length,
    hasFallowFailed: report.hasFailed,
    sources: new Map(
      await Promise.all(
        changedFiles.map(async (file) => [
          file,
          await readFile(join(extension, file)),
        ]),
      ),
    ),
  })
  await publish(result)
  say('done')
  return result.exitCode
}

process.exitCode = await main()
