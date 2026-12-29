// Reads and checks the plan of a stress run on GitHub's runner: the first job of .github/workflows/stress-ci.yml (Cycle
// 0155 task 2, where a test that fails only on CI is stress-run on the runner it fails on).
//
//   node extension/scripts/stress-ci-plan.mjs
//
// A push to a `stress/**` branch reads `stress-ci.json` at the root of the pushed commit. A manual run (`workflow_dispatch`)
// reads STRESS_INPUTS, the workflow's `toJSON(inputs)`, whose `files` names the files separated by spaces:
//
//   { "files": ["dist/tests/<name>.test.js", …], "jobs": 10, "runs": 20, "concurrency": 2, "coverage": false }
//
// `files` are compiled test files as `stress-tests.mjs` takes them from `extension/`, each built from a source in
// `extension/src/tests`. `jobs` parallel jobs (1 to 20) each run every file `runs` times, `concurrency` runs at once, within
// the bounds of `stress-tests.mjs`; `coverage: true` collects V8 coverage in every run, as the measured-health shards do.
// Every key is required and no other is taken, so a misspelt key is refused instead of ignored.
//
// The checked plan goes to GITHUB_OUTPUT as `jobs` (the matrix list `[1,…,n]`), `files` (separated by spaces), `runs`,
// `concurrency` and `coverage`, and as one sentence to GITHUB_STEP_SUMMARY and stdout; a variable that is not set is
// skipped, so a local call only prints the sentence.
//
// Exit 0: the plan holds. Exit 2: the plan was refused, named in one `::error` line on stdout; no output was written.
import { existsSync } from 'node:fs'
import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { MAX_CONCURRENCY, MAX_RUNS } from './stress-tests.mjs'
import { isRunAsScript } from './utils/isRunAsScript.mjs'

/** The plan file a push reads, at the root of the pushed commit. */
const PLAN_FILE = fileURLToPath(
  new URL('../../stress-ci.json', import.meta.url),
)
/** The folder of the sources the compiled test files are built from. */
const TEST_SOURCES = fileURLToPath(new URL('../src/tests/', import.meta.url))
/** The keys of a plan, in the order its refusals name them. */
const PLAN_KEYS = ['files', 'jobs', 'runs', 'concurrency', 'coverage']
/** The most parallel jobs of one stress run: the organization runs 60 jobs at once, and a pull request's head takes 37 of them. */
export const MAX_STRESS_JOBS = 20
/** A compiled test file as `stress-tests.mjs` takes it from `extension/`; the group is the test's name. */
const COMPILED_TEST_FILE = /^dist\/tests\/([\w.-]+)\.test\.js$/
/** The form of `stress-ci.json`, named by the refusal of a push without it. */
const PLAN_EXAMPLE =
  '{ "files": ["dist/tests/<name>.test.js"], "jobs": 10, "runs": 20, "concurrency": 2, "coverage": false }'

/** A plan that cannot run; its message is the sentence the refusal prints. */
export class StressPlanRefusal extends Error {}

/**
 * Parses a plan's text, or refuses it with the parser's own message.
 * @param text - The text of `stress-ci.json` or of the manual run's inputs.
 * @param source - What the text is, for the refusal.
 * @returns The parsed value, unchecked.
 * @throws {@link StressPlanRefusal} when the text is no JSON.
 * @example parsePlanText('{"jobs":1}', 'stress-ci.json') // => { jobs: 1 }
 */
function parsePlanText(text, source) {
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new StressPlanRefusal(
      `${source} is no valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * Makes the plan of a manual run from its inputs, the workflow's `toJSON(inputs)`.
 *
 * Why: an input holds no list, so `files` arrives as one text that names the files separated by spaces, and GitHub may hand a number input over as text. Called by {@link readStressPlan} for a `workflow_dispatch` run.
 *
 * @param inputs - The parsed inputs.
 * @returns The plan {@link checkStressPlan} checks; a value of another kind is passed on as it came, for the check to refuse.
 * @example
 * planOfInputs({ files: 'dist/tests/a.test.js dist/tests/b.test.js', jobs: 10, runs: '20', concurrency: 2, coverage: false })
 * // => { files: ['dist/tests/a.test.js', 'dist/tests/b.test.js'], jobs: 10, runs: 20, concurrency: 2, coverage: false }
 */
export function planOfInputs(inputs) {
  if (typeof inputs !== 'object' || inputs === null) return inputs
  // Digits only: a number input that arrives as text is that number; any other text stays text and is refused.
  const numberOf = (value) =>
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return {
    files:
      typeof inputs.files === 'string'
        ? inputs.files.split(/\s+/).filter((file) => file !== '')
        : inputs.files,
    jobs: numberOf(inputs.jobs),
    runs: numberOf(inputs.runs),
    concurrency: numberOf(inputs.concurrency),
    coverage: inputs.coverage,
  }
}

/**
 * Reads the plan of this run: the inputs of a manual run, else `stress-ci.json` of the pushed commit.
 *
 * Why: a push trigger runs the workflow file of the pushed commit, so an experiment commits its plan beside it; a manual run has no file of its own. Called by this script's `main` and by its tests.
 *
 * @param environment - The process environment: `GITHUB_EVENT_NAME`, and `STRESS_INPUTS` for a manual run.
 * @param planFile - The path of `stress-ci.json`.
 * @returns The parsed plan, unchecked.
 * @throws {@link StressPlanRefusal} when a push has no plan file, or the file or the inputs are no JSON.
 * @example
 * await readStressPlan({ GITHUB_EVENT_NAME: 'workflow_dispatch', STRESS_INPUTS: '{"files":"dist/tests/a.test.js","jobs":1,"runs":2,"concurrency":1,"coverage":false}' }, 'stress-ci.json')
 * // => { files: ['dist/tests/a.test.js'], jobs: 1, runs: 2, concurrency: 1, coverage: false }
 */
export async function readStressPlan(environment, planFile) {
  if (environment.GITHUB_EVENT_NAME === 'workflow_dispatch')
    return planOfInputs(
      parsePlanText(
        environment.STRESS_INPUTS ?? '',
        'The inputs of the manual run',
      ),
    )
  const text = await readFile(planFile, 'utf8').catch((error) => {
    // Only a missing file is the plan's fault; any other read error is the runner's and stays as it is.
    if (error?.code === 'ENOENT')
      throw new StressPlanRefusal(
        `stress-ci.json is missing at the root of the pushed commit; commit it on the stress branch: ${PLAN_EXAMPLE}`,
      )
    throw error
  })
  return parsePlanText(text, 'stress-ci.json')
}

/**
 * Refuses a plan value that is no whole number from 1 to `maximum`.
 * @param key - The plan's key, for the refusal.
 * @param value - Its value.
 * @param maximum - The largest value taken.
 * @throws {@link StressPlanRefusal} naming the key, the range and the value.
 * @example checkWholeNumber('jobs', 21, 20) // throws '"jobs" takes a whole number from 1 to 20, not 21.'
 */
function checkWholeNumber(key, value, maximum) {
  if (!Number.isInteger(value) || value < 1 || value > maximum)
    throw new StressPlanRefusal(
      `"${key}" takes a whole number from 1 to ${maximum}, not ${JSON.stringify(value)}.`,
    )
}

/**
 * Checks a stress plan and gives it back as the stress jobs read it, or refuses it with the sentence that says what to change.
 *
 * Why: a plan that cannot run must stop the workflow in its first job, once, before up to twenty stress jobs each set up a runner and fail alike. Called by this script's `main` and by its tests.
 *
 * @param plan - The parsed plan: `stress-ci.json`, or a manual run's inputs as {@link planOfInputs} makes them.
 * @param hasTestSource - Says whether `extension/src/tests/<name>.test.ts` exists for a test's name.
 * @returns The plan's five values, the files in the order given.
 * @throws {@link StressPlanRefusal} naming the first key that is unknown, missing or out of its range, or the first file that is no compiled test file of a source in the checkout.
 * @example
 * checkStressPlan({ files: ['dist/tests/a.test.js'], jobs: 10, runs: 20, concurrency: 2, coverage: false }, () => true)
 * // => { files: ['dist/tests/a.test.js'], jobs: 10, runs: 20, concurrency: 2, coverage: false }
 */
export function checkStressPlan(plan, hasTestSource) {
  if (typeof plan !== 'object' || plan === null || Array.isArray(plan))
    throw new StressPlanRefusal(
      `The stress plan must be an object with the keys ${PLAN_KEYS.join(', ')}: ${PLAN_EXAMPLE}`,
    )
  const unknownKey = Object.keys(plan).find((key) => !PLAN_KEYS.includes(key))
  if (unknownKey !== undefined)
    throw new StressPlanRefusal(
      `The stress plan has the unknown key "${unknownKey}"; it takes ${PLAN_KEYS.join(', ')}.`,
    )
  const missingKey = PLAN_KEYS.find((key) => !Object.hasOwn(plan, key))
  if (missingKey !== undefined)
    throw new StressPlanRefusal(
      `The stress plan lacks "${missingKey}"; every one of ${PLAN_KEYS.join(', ')} is required.`,
    )
  const { files, jobs, runs, concurrency, coverage } = plan
  if (!Array.isArray(files) || files.length === 0)
    throw new StressPlanRefusal(
      '"files" takes a list of at least one compiled test file, such as "dist/tests/chromeExtensionRealChrome.test.js".',
    )
  // Each file is checked in the order given, so the refusal names the first one that cannot run.
  for (const [index, file] of files.entries()) {
    const name =
      typeof file === 'string' ? COMPILED_TEST_FILE.exec(file)?.[1] : undefined
    if (name === undefined)
      throw new StressPlanRefusal(
        `"files" names ${JSON.stringify(file)}, which is no compiled test file of the form dist/tests/<name>.test.js.`,
      )
    if (files.indexOf(file) !== index)
      throw new StressPlanRefusal(
        `"files" names ${file} twice; "runs" already says how often each file runs.`,
      )
    if (!hasTestSource(name))
      throw new StressPlanRefusal(
        `"files" names ${file}, but its source extension/src/tests/${name}.test.ts is not in this commit.`,
      )
  }
  checkWholeNumber('jobs', jobs, MAX_STRESS_JOBS)
  checkWholeNumber('runs', runs, MAX_RUNS)
  checkWholeNumber('concurrency', concurrency, MAX_CONCURRENCY)
  if (typeof coverage !== 'boolean')
    throw new StressPlanRefusal(
      `"coverage" takes true or false, not ${JSON.stringify(coverage)}.`,
    )
  return { files, jobs, runs, concurrency, coverage }
}

/**
 * Renders a checked plan as the step outputs the stress jobs read and as the sentence the run's summary shows.
 *
 * Why: the matrix needs the jobs as a JSON list, and the stress command its values as plain words. Called by this script's `main` and by its tests.
 *
 * @param plan - The plan {@link checkStressPlan} gave back.
 * @returns `outputs`: one `key=value` line per output; `summary`: what the run does, in one sentence.
 * @example
 * describeStressPlan({ files: ['dist/tests/a.test.js'], jobs: 2, runs: 20, concurrency: 2, coverage: false }).outputs
 * // => ['jobs=[1,2]', 'files=dist/tests/a.test.js', 'runs=20', 'concurrency=2', 'coverage=false']
 */
export function describeStressPlan(plan) {
  const jobNumbers = Array.from({ length: plan.jobs }, (_, index) => index + 1)
  return {
    outputs: [
      `jobs=${JSON.stringify(jobNumbers)}`,
      `files=${plan.files.join(' ')}`,
      `runs=${plan.runs}`,
      `concurrency=${plan.concurrency}`,
      `coverage=${plan.coverage}`,
    ],
    summary: `Stress plan: ${plan.jobs} ${plan.jobs === 1 ? 'job runs' : 'jobs each run'} every file ${plan.runs} times, ${plan.concurrency} at once, with V8 coverage ${plan.coverage ? 'on' : 'off'}; ${plan.jobs * plan.runs} runs of each of ${plan.files.join(', ')}.`,
  }
}

/** Prints the refusal as a GitHub error annotation and ends the script with exit 2. @example refuse('"jobs" takes a whole number from 1 to 20, not 21.') */
function refuse(sentence) {
  // A workflow command takes its message on one line: `%` and line breaks are written escaped.
  const message = sentence
    .replaceAll('%', '%25')
    .replaceAll('\r', '%0D')
    .replaceAll('\n', '%0A')
  process.stdout.write(`::error title=Stress plan refused::${message}\n`)
  process.exit(2)
}

/** Reads and checks the plan, then writes it for the stress jobs. @example await main() */
async function main() {
  let plan
  try {
    plan = checkStressPlan(
      await readStressPlan(process.env, PLAN_FILE),
      (name) => existsSync(join(TEST_SOURCES, `${name}.test.ts`)),
    )
  } catch (error) {
    if (!(error instanceof StressPlanRefusal)) throw error
    refuse(error.message)
  }
  const { outputs, summary } = describeStressPlan(plan)
  // Outside a workflow step neither file is named, and the sentence on stdout is the whole answer.
  if (process.env.GITHUB_OUTPUT)
    await appendFile(process.env.GITHUB_OUTPUT, `${outputs.join('\n')}\n`)
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`)
  process.stdout.write(`${summary}\n`)
}

if (isRunAsScript(import.meta.url)) await main()
