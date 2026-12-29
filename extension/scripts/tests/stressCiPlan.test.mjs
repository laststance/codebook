import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  checkStressPlan,
  describeStressPlan,
  readStressPlan,
  StressPlanRefusal,
} from '../stress-ci-plan.mjs'

const SCRIPT = fileURLToPath(new URL('../stress-ci-plan.mjs', import.meta.url))

/** A test source that every plan below may name: `hasTestSource` answers yes for it only. */
const KNOWN_TEST = 'chromeExtensionRealChrome'

/** Says whether a test's source is in the commit, as the plan command asks the checkout; only {@link KNOWN_TEST} is. @example hasOnlyKnownSource('chromeExtensionRealChrome') // => true */
function hasOnlyKnownSource(name) {
  return name === KNOWN_TEST
}

/** Creates a temporary folder that the test context removes. @example const directory = await createFolder(context) */
async function createFolder(context) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-stress-ci-plan-'))
  context.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/** Answers the sentence a plan is refused with, or `undefined` when the plan holds. @example refusalOf({ jobs: 1 }) // => 'The stress plan lacks "files"; …' */
function refusalOf(plan) {
  try {
    checkStressPlan(plan, hasOnlyKnownSource)
    return undefined
  } catch (error) {
    assert.ok(error instanceof StressPlanRefusal)
    return error.message
  }
}

/**
 * Runs the plan command as a manual run's step would, with its inputs and both step files in a folder of the test's own.
 * @param directory - The folder for the step's output and summary files.
 * @param inputs - The manual run's inputs, as the workflow's `toJSON(inputs)` writes them.
 * @returns `{ code, stdout, outputs, summary }`; a step file the command did not write reads as an empty text.
 * @example await runPlanCommand(directory, { files: 'dist/tests/a.test.js', jobs: 1, runs: 1, concurrency: 1, coverage: false })
 */
async function runPlanCommand(directory, inputs) {
  const outputFile = join(directory, 'output.txt')
  const summaryFile = join(directory, 'summary.md')
  const result = spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      STRESS_INPUTS: JSON.stringify(inputs),
      GITHUB_OUTPUT: outputFile,
      GITHUB_STEP_SUMMARY: summaryFile,
    },
  })
  const readStepFile = (path) => readFile(path, 'utf8').catch(() => '')
  return {
    code: result.status,
    stdout: result.stdout,
    outputs: await readStepFile(outputFile),
    summary: await readStepFile(summaryFile),
  }
}

// protects=the stress experiment of a push: stress-ci.json of the pushed commit becomes the matrix of its jobs and the values of the stress command; fails_when=the matrix has another number of jobs, the files reach the stress step in another form, or a value is changed on the way; no_claim=that GitHub reads the outputs as the workflow expects (a stress run on CI shows that)
test('a pushed plan of one test file, ten jobs of twenty runs at two at once, becomes ten stress jobs that each run the file twenty times', async (context) => {
  // Arrange
  const directory = await createFolder(context)
  const planFile = join(directory, 'stress-ci.json')
  await writeFile(
    planFile,
    '{ "files": ["dist/tests/chromeExtensionRealChrome.test.js"], "jobs": 10, "runs": 20, "concurrency": 2, "coverage": false }\n',
  )
  // Act
  const plan = checkStressPlan(
    await readStressPlan({ GITHUB_EVENT_NAME: 'push' }, planFile),
    hasOnlyKnownSource,
  )
  const described = describeStressPlan(plan)
  // Assert
  assert.deepEqual(described.outputs, [
    'jobs=[1,2,3,4,5,6,7,8,9,10]',
    'files=dist/tests/chromeExtensionRealChrome.test.js',
    'runs=20',
    'concurrency=2',
    'coverage=false',
  ])
  assert.equal(
    described.summary,
    'Stress plan: 10 jobs each run every file 20 times, 2 at once, with V8 coverage off; 200 runs of each of dist/tests/chromeExtensionRealChrome.test.js.',
  )
})

// protects=a manual run from main: its inputs name the files in one text and may hand numbers over as text, and give the same plan a pushed file does; fails_when=the files text is not split at spaces, a number given as text is refused, or the coverage switch is lost; no_claim=the form GitHub's inputs take on a real dispatch (its documentation leaves the number type open)
test('a manual run’s inputs name their files separated by spaces and may give numbers as text', async () => {
  // Arrange
  const environment = {
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    STRESS_INPUTS: JSON.stringify({
      files: ' dist/tests/chromeExtensionRealChrome.test.js ',
      jobs: '3',
      runs: 40,
      concurrency: '4',
      coverage: true,
    }),
  }
  // Act
  const plan = checkStressPlan(
    await readStressPlan(environment, 'no-plan-file-is-read.json'),
    hasOnlyKnownSource,
  )
  // Assert
  assert.deepEqual(plan, {
    files: ['dist/tests/chromeExtensionRealChrome.test.js'],
    jobs: 3,
    runs: 40,
    concurrency: 4,
    coverage: true,
  })
})

// protects=an experiment that runs as its plan says: a misspelt or missing key stops the run in its first job; fails_when=an unknown key is ignored (a "job" typo would run the experiment with no jobs value at all) or a missing coverage key falls back to a mode the plan did not name; no_claim=the order in which a plan with several faults names them beyond the first
test('a plan with a misspelt key or without coverage is refused by the key’s name', () => {
  // Arrange
  const misspelt = {
    files: ['dist/tests/chromeExtensionRealChrome.test.js'],
    job: 10,
    runs: 20,
    concurrency: 2,
    coverage: false,
  }
  const withoutCoverage = {
    files: ['dist/tests/chromeExtensionRealChrome.test.js'],
    jobs: 10,
    runs: 20,
    concurrency: 2,
  }
  // Act
  const misspeltRefusal = refusalOf(misspelt)
  const withoutCoverageRefusal = refusalOf(withoutCoverage)
  // Assert
  assert.equal(
    misspeltRefusal,
    'The stress plan has the unknown key "job"; it takes files, jobs, runs, concurrency, coverage.',
  )
  assert.equal(
    withoutCoverageRefusal,
    'The stress plan lacks "coverage"; every one of files, jobs, runs, concurrency, coverage is required.',
  )
})

// protects=the runners other runs need (a stress run takes at most 20 of the organization's 60 concurrent jobs) and the stress command's own bounds: a plan out of range never starts a job; fails_when=21 jobs, 0 runs, a fractional or too large concurrency, or coverage written as text pass the check; no_claim=that GitHub runs twenty jobs at once (the organization's plan decides that)
test('more than twenty jobs, zero runs, a fractional or too large concurrency and coverage written as text are each refused', () => {
  // Arrange
  const plan = {
    files: ['dist/tests/chromeExtensionRealChrome.test.js'],
    jobs: 10,
    runs: 20,
    concurrency: 2,
    coverage: false,
  }
  // Act
  const tooManyJobs = refusalOf({ ...plan, jobs: 21 })
  const noRuns = refusalOf({ ...plan, runs: 0 })
  const fractionalConcurrency = refusalOf({ ...plan, concurrency: 1.5 })
  const tooLargeConcurrency = refusalOf({ ...plan, concurrency: 1001 })
  const coverageAsText = refusalOf({ ...plan, coverage: 'true' })
  const validPlan = refusalOf(plan)
  // Assert
  assert.equal(tooManyJobs, '"jobs" takes a whole number from 1 to 20, not 21.')
  assert.equal(noRuns, '"runs" takes a whole number from 1 to 100000, not 0.')
  assert.equal(
    fractionalConcurrency,
    '"concurrency" takes a whole number from 1 to 1000, not 1.5.',
  )
  assert.equal(
    tooLargeConcurrency,
    '"concurrency" takes a whole number from 1 to 1000, not 1001.',
  )
  assert.equal(coverageAsText, '"coverage" takes true or false, not "true".')
  assert.equal(validPlan, undefined)
})

// protects=stress jobs that run the files the plan means: a file the stress command cannot run is refused before twenty runners start; fails_when=a source path, a file named twice or a compiled file without its source in the commit passes the check (every run of it would then fail as a crash, counted like a reproduced failure); no_claim=that the build emits the file (the stress job's build does)
test('a file that is no compiled test file, a file named twice and a file whose source is not in the commit are each refused by name', () => {
  // Arrange
  const plan = {
    files: ['dist/tests/chromeExtensionRealChrome.test.js'],
    jobs: 10,
    runs: 20,
    concurrency: 2,
    coverage: false,
  }
  // Act
  const sourcePath = refusalOf({
    ...plan,
    files: ['src/tests/chromeExtensionRealChrome.test.ts'],
  })
  const namedTwice = refusalOf({
    ...plan,
    files: [
      'dist/tests/chromeExtensionRealChrome.test.js',
      'dist/tests/chromeExtensionRealChrome.test.js',
    ],
  })
  const withoutSource = refusalOf({
    ...plan,
    files: ['dist/tests/renamedAway.test.js'],
  })
  const noFiles = refusalOf({ ...plan, files: [] })
  // Assert
  assert.equal(
    sourcePath,
    '"files" names "src/tests/chromeExtensionRealChrome.test.ts", which is no compiled test file of the form dist/tests/<name>.test.js.',
  )
  assert.equal(
    namedTwice,
    '"files" names dist/tests/chromeExtensionRealChrome.test.js twice; "runs" already says how often each file runs.',
  )
  assert.equal(
    withoutSource,
    '"files" names dist/tests/renamedAway.test.js, but its source extension/src/tests/renamedAway.test.ts is not in this commit.',
  )
  assert.equal(
    noFiles,
    '"files" takes a list of at least one compiled test file, such as "dist/tests/chromeExtensionRealChrome.test.js".',
  )
})

// protects=a push to a stress branch that forgot its plan or wrote it wrong: the first job names the file and its form instead of failing deep in a stress job; fails_when=a missing file or a JSON syntax error reaches the jobs, or the refusal does not say what to commit; no_claim=the exact wording of Node's JSON parser, which the second refusal quotes
test('a push without stress-ci.json, or with one that is no JSON, is refused with the plan’s form named', async (context) => {
  // Arrange
  const directory = await createFolder(context)
  const brokenPlanFile = join(directory, 'broken.json')
  await writeFile(brokenPlanFile, '{ "files": [ }\n')
  // Act
  const missing = await readStressPlan(
    { GITHUB_EVENT_NAME: 'push' },
    join(directory, 'stress-ci.json'),
  ).then(
    () => undefined,
    (error) => error,
  )
  const broken = await readStressPlan(
    { GITHUB_EVENT_NAME: 'push' },
    brokenPlanFile,
  ).then(
    () => undefined,
    (error) => error,
  )
  // Assert
  assert.ok(missing instanceof StressPlanRefusal)
  assert.equal(
    missing.message,
    'stress-ci.json is missing at the root of the pushed commit; commit it on the stress branch: { "files": ["dist/tests/<name>.test.js"], "jobs": 10, "runs": 20, "concurrency": 2, "coverage": false }',
  )
  assert.ok(broken instanceof StressPlanRefusal)
  assert.match(broken.message, /^stress-ci\.json is no valid JSON: /)
})

// protects=the step of the workflow's first job: the command writes the matrix and the stress values to GITHUB_OUTPUT and the plan's sentence to the run's summary, and checks the files against the real checkout; fails_when=the command exits non-zero for a valid plan, writes another output form, or skips the summary; no_claim=that GitHub turns the outputs into the matrix (a stress run on CI shows that)
test('the plan command writes the matrix and the stress values to the step outputs and the plan to the run’s summary', async (context) => {
  // Arrange
  const directory = await createFolder(context)
  // Act
  const result = await runPlanCommand(directory, {
    files: 'dist/tests/chromeExtensionRealChrome.test.js',
    jobs: 2,
    runs: 20,
    concurrency: 2,
    coverage: true,
  })
  // Assert
  assert.equal(result.code, 0)
  assert.equal(
    result.outputs,
    'jobs=[1,2]\nfiles=dist/tests/chromeExtensionRealChrome.test.js\nruns=20\nconcurrency=2\ncoverage=true\n',
  )
  assert.equal(
    result.summary,
    'Stress plan: 2 jobs each run every file 20 times, 2 at once, with V8 coverage on; 40 runs of each of dist/tests/chromeExtensionRealChrome.test.js.\n',
  )
})

// protects=a refused plan stopping the run in its first job with the reason shown on the run's page; fails_when=the command exits 0 or 1 for a refused plan, prints no error annotation, or still writes outputs the stress jobs would start from; no_claim=how GitHub renders the annotation
test('a refused plan ends the plan command with exit 2 and one error annotation, and writes no step output', async (context) => {
  // Arrange
  const directory = await createFolder(context)
  // Act
  const result = await runPlanCommand(directory, {
    files: 'dist/tests/chromeExtensionRealChrome.test.js',
    jobs: 25,
    runs: 20,
    concurrency: 2,
    coverage: false,
  })
  // Assert
  assert.equal(result.code, 2)
  assert.equal(
    result.stdout,
    '::error title=Stress plan refused::"jobs" takes a whole number from 1 to 20, not 25.\n',
  )
  assert.equal(result.outputs, '')
  assert.equal(result.summary, '')
})
