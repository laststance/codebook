import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { PROGRAM_RUNNING_TIMEOUT_MS } from '../constants'
import { StudyError } from '../errors'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  FOLLOWED_TEST_RUNNER_NAMES,
  MOCHA_COMMAND_ANSWER_VARIABLE,
  MOCHA_COMMAND_PROBE,
  packageTestFailedRecovery,
  type PackageTestRunner,
} from '../packageTestRunnerConstants'
import { REPOSITORY_RUN_TIMEOUT_MS } from '../runtimeSupport/constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { escapeRegExp } from './escapeRegExp'
import {
  findPackageTestFolder,
  readRunnerFolder,
  type PackageTestFolder,
} from './findPackageTestFolder'
import {
  jestCommandPicks,
  jestScriptArguments,
  type JestPick,
} from './jestScriptArguments'
import {
  listWithTestRunner,
  RunnerListingDeadlineError,
  RunnerListingFailedError,
  type RetryRunnerListingRelease,
  type RunnerListingReleaseFailure,
  type RunnerListingRequest,
} from './listWithTestRunner'
import { readJestSelection } from './readJestSelection'
import { mochaCommandPicks, readMochaCommand } from './readMochaCommand'
import type { RunnerCommand, ScriptCommand } from './readRunnerCommands'
import {
  resolveExplicitVitestConfig,
  resolveExplicitVitestPackageRoot,
} from './readVitestConfigEntries'
import { repositoryPosixPath } from './repositoryPosixPath'
import { requireNodeTestTitles } from './requireNodeTestTitles'
import {
  requirePackageTestRunner,
  type OwnedPackageProgram,
} from './requirePackageTestRunner'
import {
  resolveNodeOptions,
  type ResolvedNodeOptions,
} from './resolveNodeOptions'

/** The plan's facts added beside a Jest or Mocha configuration in the run manifest; repository-relative POSIX paths only. */
export type PackageTestExecutionSummary = {
  runner: PackageTestRunner
  runnerVersion: string
  /** The folder the runner runs in, `.` at the opened repository root. */
  workingFolder: string
  /** The script of `package.json` whose options and variables the run takes over; absent when no script calls the runner. */
  script?: string
  /** What the run leaves out of the script: words that only a shell can read, variables without a value, and the call of a program that reads variables from a file. */
  scriptWordsLeftOut?: string[]
  /** The Jest project the test runs in, when the configuration has several. */
  project?: string
  /** The declared start options of Node in the words of the command; absent without `nodeOptions`. */
  nodeOptions?: string[]
}

/** How one cited test runs under Jest or Mocha, worked out before the run's history begins and compared again before the launch ({@link preparePackageTestLaunch}). */
export type PackageTestExecutionPlan = {
  runner: PackageTestRunner
  /** Canonical real folder the runner runs in. */
  workingFolder: string
  /** Canonical real path of the cited test file. */
  testFile: string
  /** Node's options, before Codebook's own preload. */
  nodeArguments: string[]
  /** The runner's program and its arguments, without its reporter or test runner module. */
  command: string[]
  /** The variables the package's script sets. */
  environment: Record<string, string>
  /** The project's own module Codebook's preload stands in front of ({@link PackageTestRunnerSetup}). */
  runnerModule: string
  /** The files the plan was read from, which must be unchanged at the launch. */
  readFiles: { path: string; hash: string }[]
  summary: PackageTestExecutionSummary
}

/** What {@link planPackageTestExecution} plans from. */
type PackageTestPlanInput = {
  /** The opened repository's canonical real root. */
  root: string
  /** The cited test file's canonical real path inside `root`. */
  testFile: string
  configuration: NodeTestConfiguration & { adapter: PackageTestRunner }
  /** Finds the external Node that will run the test. */
  readNode: () => Promise<string>
  /** What bounds the preparation, and who hears of a question whose process could not be confirmed as ended. */
  control: {
    signal: AbortSignal
    deadlineAt: number
    now: () => number
    onListingNotReleased?: (
      failure: RunnerListingReleaseFailure,
      retryRelease: RetryRunnerListingRelease,
    ) => void
  }
}

/** What the ways to start the runner share. */
type RunnerPlace = {
  /** The folder the runner runs in. */
  folder: string
  /** The external Node. */
  node: string
  /** The declared start options of Node. */
  declared: ResolvedNodeOptions | undefined
}

/** One way to start the runner: a script's call, or the runner by its own name. */
type RunnerStart = {
  command: RunnerCommand & Partial<ScriptCommand>
  /** The real path of the configuration file a start declares, where the command does not name it itself. */
  config: string | undefined
}

/** What the questions to the runner and the run itself share. */
type RunnerCall = {
  /** Asks the runner in its folder, with the script's variables, within what is left of the start's time. */
  ask: <Answer>(question: {
    task: string
    arguments: string[]
    environment?: (answerFile: string) => Record<string, string>
    answersOnOutput?: true
    read: (text: string) => Answer | undefined
  }) => Promise<Answer>
  command: RunnerStart['command']
  folder: string
  runner: OwnedPackageProgram
  nodeArguments: string[]
  /** The variables the package's script sets, without Node's own options. */
  environment: Record<string, string>
}

/** Finds the program of a start and how to ask it. */
type PrepareCall = (start: RunnerStart) => Promise<RunnerCall>

/** What one runner's planning adds to a plan. */
type PlannedCommand = Pick<
  PackageTestExecutionPlan,
  'command' | 'runnerModule'
> & {
  /** The call the run follows. */
  call: RunnerCall
  /** Node's options that the runner's own configuration holds. */
  nodeArguments?: string[]
  project?: string
}

/** What trying one start gave: a plan, with whether this start runs the cited file by itself, or why there is none (nothing where an earlier start was the same). */
type Attempt =
  { planned: PlannedCommand; runsFile: boolean } | { problem: unknown }

/** Takes out Node's debugger options, which belong to Codebook's own attach. @example withoutInspector(['--inspect-brk', '--import=tsx']) // => ['--import=tsx'] */
function withoutInspector(nodeArguments: readonly string[]): string[] {
  return nodeArguments.filter((argument) => !argument.startsWith('--inspect'))
}

/** Whether a failure is that of one script alone, so that another one can still run the test. Called by {@link firstThatRuns}. @example isOfOneScript(new RunnerListingFailedError('Jest could not …')) // => true */
function isOfOneScript(failure: unknown): boolean {
  return (
    failure instanceof RunnerListingFailedError ||
    (failure instanceof StudyError && failure.code === 'PREREQUISITE_MISSING')
  )
}

/**
 * Tries the ways to start a runner until one runs the cited test.
 *
 * Why it exists: a package has a script for each kind of its tests (`test`, `test:e2e`), and only the one that runs the file has the options and variables the file needs.
 * Called by {@link planJest} and {@link planMocha}.
 *
 * @param starts - The ways, in the order to try them.
 * @param attempt - Tries one.
 * @returns The plan of the first start that runs the file; without one, the first plan there is.
 * @throws The first problem, when no start gave a plan; at once what ends the whole start: a cancellation, a deadline or a refusal.
 * @example await firstThatRuns(starts, (start) => attemptMocha(start)) // => the plan of `test:e2e` for a file in e2e/
 */
async function firstThatRuns(
  starts: readonly RunnerStart[],
  attempt: (start: RunnerStart) => Promise<Attempt>,
): Promise<PlannedCommand> {
  let lastResort: PlannedCommand | undefined
  let problem: unknown
  for (const start of starts) {
    const outcome = await attempt(start).catch((failure: unknown) => {
      if (!isOfOneScript(failure)) throw failure
      return { problem: failure }
    })
    if ('problem' in outcome) problem ??= outcome.problem
    else if (outcome.runsFile) return outcome.planned
    else lastResort ??= outcome.planned
  }
  if (lastResort) return lastResort
  throw problem
}

/**
 * Finds the script whose Jest runs the cited test, and builds the command that runs this test alone.
 * Called by {@link planPackageTestExecution}.
 *
 * @param input - The start.
 * @param starts - The ways to start Jest, in the order to try them.
 * @param prepare - Finds the program of a start and how to ask it.
 * @param pattern - The regular expression that selects the test by its full title.
 * @returns The command, Jest's own test runner module and the project.
 * @throws A refusal when Jest does not run the file with any script's options.
 * @example await planJest(input, starts, prepare, '^basket adds the lines$') // => { command: ['/repo/node_modules/jest/bin/jest.js', …], runnerModule: '/repo/node_modules/jest-circus/build/runner.js', … }
 */
async function planJest(
  input: PackageTestPlanInput,
  starts: readonly RunnerStart[],
  prepare: PrepareCall,
  pattern: string,
): Promise<PlannedCommand> {
  const { root, testFile, configuration } = input
  const { project } = configuration
  const asked = new Set<string>()
  return firstThatRuns(starts, async (start) => {
    const call = await prepare(start)
    const shared = [
      ...jestScriptArguments(start.command.runnerArguments, {
        config: start.config !== undefined,
        project: project !== undefined,
      }),
      ...(start.config === undefined ? [] : [`--config=${start.config}`]),
    ]
    // `test` and `test:watch` often differ in nothing that the run keeps.
    const { runner, nodeArguments, environment } = call
    const kept = JSON.stringify([runner, nodeArguments, environment, shared])
    if (asked.has(kept)) return { problem: undefined }
    asked.add(kept)
    const selection = await readJestSelection({
      root,
      testFile,
      ...(project === undefined ? {} : { project }),
      advice:
        configuration.config === undefined
          ? "Declare the configuration file that takes it as config; the options by which the package's scripts choose files then do not apply. A package without such a file can declare its package.json."
          : 'Declare another configuration file as config: one that takes it.',
      ask: (task, extraArguments, read, ownConfig) =>
        call.ask({
          task,
          arguments: [
            ...nodeArguments,
            runner.program,
            ...(ownConfig === undefined ? shared : [`--config=${ownConfig}`]),
            // A look at the files leaves no watch behind in the learner's Watchman.
            '--watchman=false',
            ...extraArguments,
          ],
          answersOnOutput: true,
          read,
        }),
    })
    if ('refusal' in selection)
      return {
        problem: new StudyError(
          'INVALID_CONFIGURATION',
          `node-test preparation refused: ${selection.refusal}`,
        ),
      }
    const command = [
      runner.program,
      // The file stands first: Jest takes every word behind an option without "=" for the option's own.
      testFile,
      ...shared,
      ...(selection.project === undefined
        ? []
        : [`--selectProjects=${selection.project}`]),
      '--runTestsByPath',
      '--runInBand',
      `--testNamePattern=${pattern}`,
      `--testTimeout=${REPOSITORY_RUN_TIMEOUT_MS}`,
      '--coverage=false',
      '--ci',
      '--watch=false',
      '--watchAll=false',
      '--watchman=false',
      '--forceExit',
      '--reporters=default',
    ]
    return { planned: { ...selection, call, command }, runsFile: true }
  })
}

/**
 * Asks the package's own Mocha which command each script starts, and builds the one that runs the cited test alone.
 *
 * Why it exists: Mocha's launcher reads the configuration, sorts Node's options from its own and starts Node with both; only the launcher knows the sorting of the installed version.
 * Called by {@link planPackageTestExecution}.
 *
 * @param input - The start.
 * @param starts - The ways to start Mocha, in the order to try them.
 * @param prepare - Finds the program of a start and how to ask it.
 * @param pattern - The regular expression that selects the test by its full title.
 * @returns The command of the first script that runs the file, or of the first one, since Mocha runs every file it is given; with Node's options of the configuration and the `mocha` package's folder.
 * @example await planMocha(input, starts, prepare, '^basket adds the lines$') // => { nodeArguments: ['--import=tsx'], command: ['/repo/node_modules/mocha/lib/cli/cli.js', …], runnerModule: '/repo/node_modules/mocha', … }
 */
async function planMocha(
  { testFile }: PackageTestPlanInput,
  starts: readonly RunnerStart[],
  prepare: PrepareCall,
  pattern: string,
): Promise<PlannedCommand> {
  /** An option of Node without effect here, so that the launcher starts a process of its own also where the configuration has no option of Node. */
  const NODE_SWITCH = '--trace-sigint'
  return firstThatRuns(starts, async (start) => {
    const call = await prepare(start)
    const started = await call.ask({
      task: 'tell the command it starts',
      arguments: [
        ...call.nodeArguments,
        '--require',
        MOCHA_COMMAND_PROBE,
        call.runner.program,
        ...start.command.runnerArguments,
        ...(start.config === undefined ? [] : [`--config=${start.config}`]),
        `--grep=${pattern}`,
        '--timeout=0',
        '--parallel=false',
        '--watch=false',
        '--dry-run=false',
        '--invert=false',
        '--exit',
        NODE_SWITCH,
        // Behind "--" the launcher reads no option any more.
        '--',
        ...start.command.trailingFiles,
      ],
      environment: (answerFile) => ({
        [MOCHA_COMMAND_ANSWER_VARIABLE]: answerFile,
      }),
      read: readMochaCommand,
    })
    return {
      planned: {
        call,
        nodeArguments: withoutInspector(started.nodeArguments).filter(
          (word) => word !== NODE_SWITCH,
        ),
        // The cited file takes the place of those that the script and the configuration name.
        command: [started.program, testFile, ...started.options],
        runnerModule: call.runner.packageFolder,
      },
      runsFile: await mochaCommandPicks(started, call.folder, testFile),
    }
  })
}

/**
 * Checks the declared start options of Node in the folder of the run.
 * Called by {@link planPackageTestExecution}.
 *
 * @param input - The start.
 * @param node - The external Node.
 * @param folder - The folder the runner runs in.
 * @returns The checked options; `undefined` for a start that declares none.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming the option that cannot be used.
 * @example await declaredNodeOptions(input, '/usr/bin/node', '/repo') // => { flags: ['--experimental-vm-modules'], imports: [], words: ['--experimental-vm-modules'] }
 */
async function declaredNodeOptions(
  input: PackageTestPlanInput,
  node: string,
  folder: string,
): Promise<ResolvedNodeOptions | undefined> {
  const { nodeOptions } = input.configuration
  if (!nodeOptions) return undefined
  return resolveNodeOptions(
    {
      node,
      workspace: input.root,
      folder,
      nodeOptions,
      signal: input.control.signal,
    },
    (problem) =>
      new StudyError(
        'INVALID_CONFIGURATION',
        `node-test preparation refused: nodeOptions ${problem}.`,
      ),
  )
}

/** The order in which the scripts of Jest are tried. Read by {@link startsOf}. */
const JEST_PICKS: readonly JestPick[] = ['yes', 'perhaps', 'no']

/** Whether a command names a configuration file by its options. Called by {@link startsOf}. @example await namesConfig('/repo', command, '/repo/jest.e2e.config.js') // => true for `jest --config jest.e2e.config.js` */
async function namesConfig(
  folder: string,
  { runnerArguments }: RunnerCommand,
  config: string,
): Promise<boolean> {
  const named = runnerArguments.flatMap((word, index) =>
    word === '--config' || word === '-c'
      ? (runnerArguments[index + 1] ?? [])
      : (/^(?:--config|-c)=(.+)$/s.exec(word)?.[1] ?? []),
  )
  const paths = await Promise.all(
    named.map((path) => realpath(resolve(folder, path)).catch(() => undefined)),
  )
  return paths.includes(config)
}

/**
 * Lists the ways to start the runner, in the order to try them.
 * Called by {@link planPackageTestExecution}.
 *
 * @param input - The planned run.
 * @param found - The runner's folder with the scripts that call it.
 * @param config - The real path of the declared configuration file.
 * @returns One start for each script's call, or one by the runner's own name; a script of Jest comes the later the less it says that it was written for the file. For a declared configuration first the scripts that name it, as they are, then every script with it.
 * @example await startsOf(input, found, '/repo/jest.e2e.config.js') // => first the start of `test:e2e`, whose variables the tests need
 */
async function startsOf(
  { testFile, configuration: { adapter } }: PackageTestPlanInput,
  { folder, commands }: PackageTestFolder,
  config: string | undefined,
): Promise<RunnerStart[]> {
  const placeOf = (command: RunnerCommand): number =>
    adapter === 'mocha'
      ? 0
      : JEST_PICKS.indexOf(jestCommandPicks(command, folder, testFile))
  const calls: RunnerStart['command'][] = commands.toSorted(
    (first, second) => placeOf(first) - placeOf(second),
  )
  // A package whose scripts do not call the runner has it started by its own name, with nothing added.
  if (calls.length === 0)
    calls.push({
      program: adapter,
      environment: {},
      nodeArguments: [],
      runnerArguments: [],
      trailingFiles: [],
      leftOut: [],
    })
  const all = calls.map((command) => ({ command, config }))
  if (config === undefined) return all
  const naming: RunnerStart[] = []
  for (const command of calls)
    if (await namesConfig(folder, command, config))
      naming.push({ command, config: undefined })
  return [...naming, ...all]
}

/**
 * Asks the runner one question, and ends the whole preparation when a process of the question could not be ended.
 *
 * Why it exists: {@link firstThatRuns} goes on with the next script after a runner's own failure, and no script, let alone the test, starts beside a process that may still run.
 * Called for every question of {@link prepareRunnerCall}.
 *
 * @param question - The question.
 * @returns The answer.
 * @throws The failure of {@link listWithTestRunner}; in the place of the runner's own failure to answer, an error that names the process group, when that group could not be ended either.
 * @example await askUntilReleased({ runner: 'Mocha', task: 'tell the command it starts', … }) // => the command
 */
async function askUntilReleased<Answer>(
  question: RunnerListingRequest<Answer>,
): Promise<Answer> {
  let left: RunnerListingReleaseFailure | undefined
  try {
    return await listWithTestRunner({
      ...question,
      onReleaseFailed: (failure, retryRelease) => {
        left = failure
        question.onReleaseFailed?.(failure, retryRelease)
      },
    })
  } catch (failure) {
    // A cancellation keeps its reason, and the refusal of an answer already names the group.
    const isUnanswered =
      failure instanceof RunnerListingFailedError ||
      failure instanceof RunnerListingDeadlineError
    if (!left || !isUnanswered) throw failure
    throw new Error(
      `Codebook could not end the process group ${left.processGroup} in which it asked ${question.runner} to ${question.task} (${left.reason}), so a process of that group may still run. No further script was asked, the test was not started, and the folder ${left.directory} is kept. Start the run again. What ${question.runner} said: ${failure.message}`,
      { cause: failure },
    )
  }
}

/**
 * Finds the program and the options of one start, and binds the questions to them.
 * Called by {@link planPackageTestExecution} for each start that is tried.
 *
 * @param input - The planned run.
 * @param place - Where the runner runs, and with which Node.
 * @param start - The start.
 * @returns What the questions and the run share.
 * @throws The refusal of a missing runner.
 * @example await prepareRunnerCall(input, place, start) // => { runner: { version: '30.5.2', … }, environment: { TZ: 'UTC' }, … }
 */
async function prepareRunnerCall(
  { root, configuration, control }: PackageTestPlanInput,
  { folder, node, declared }: RunnerPlace,
  { command }: RunnerStart,
): Promise<RunnerCall> {
  const { NODE_OPTIONS: scriptNodeOptions = '', ...environment } =
    command.environment
  return {
    command,
    folder,
    environment,
    runner: await requirePackageTestRunner(root, folder, command.program),
    nodeArguments: withoutInspector([
      ...(declared?.flags ?? []),
      ...scriptNodeOptions.split(/\s+/).filter(Boolean),
      ...command.nodeArguments,
      ...(declared?.imports ?? []).map(({ url }) => `--import=${url}`),
    ]),
    ask: ({ environment: added, arguments: words, ...question }) =>
      askUntilReleased({
        ...question,
        runner: FOLLOWED_TEST_RUNNER_NAMES[configuration.adapter],
        node,
        arguments: () => words,
        folder,
        environment: (answerFile) => ({
          ...environment,
          ...added?.(answerFile),
        }),
        signal: control.signal,
        // At least one millisecond: a deadline that has passed ends the question as one that passes during it.
        timeoutMs: Math.max(
          1,
          Math.min(
            PROGRAM_RUNNING_TIMEOUT_MS,
            control.deadlineAt - control.now(),
          ),
        ),
        ...(control.onListingNotReleased
          ? { onReleaseFailed: control.onListingNotReleased }
          : {}),
      }),
  }
}

/** Finds the folder the runner runs in: the one a start declares as `packageRoot`, else the nearest one above the test that uses the runner. Called by {@link planPackageTestExecution}. @example await runnerFolderOf(input) // => { folder: '/repo/packages/a', configFiles: ['.mocharc.json'], commands: [] } */
async function runnerFolderOf({
  root,
  testFile,
  configuration,
  control,
}: PackageTestPlanInput): Promise<PackageTestFolder> {
  const { adapter, packageRoot } = configuration
  if (packageRoot === undefined)
    return findPackageTestFolder(root, testFile, adapter, control.signal)
  const { realPath } = await resolveExplicitVitestPackageRoot(root, packageRoot)
  const { configFiles, commands } = await readRunnerFolder(realPath, adapter)
  return { folder: realPath, configFiles, commands }
}

/**
 * Notes the bytes of the files a plan was read from, so that the launch can tell whether one changed.
 * Called by {@link planPackageTestExecution} and by {@link verifyPackageTestFiles}.
 *
 * @param paths - The files.
 * @returns Each file with its SHA-256; a file that is not there is left out.
 * @example await hashesOf(['/repo/package.json']) // => [{ path: '/repo/package.json', hash: '9f86…' }]
 */
export async function hashesOf(
  paths: readonly string[],
): Promise<{ path: string; hash: string }[]> {
  const read = await Promise.all(
    paths.map(async (path) => {
      const bytes = await readFile(path).catch(() => undefined)
      return bytes ? [{ path, hash: sha256(bytes) }] : []
    }),
  )
  return read.flat()
}

/** Turns the runner's own failure to answer into the start's error; a refusal and a cancelled start keep their own words. Called by {@link planPackageTestExecution}. @example throw planFailure(new Error('Jest could not show its configuration (exit code 1): …'), configuration, signal) */
function planFailure(
  failure: unknown,
  { adapter, testFile }: PackageTestPlanInput['configuration'],
  signal: AbortSignal,
): unknown {
  if (failure instanceof StudyError || signal.aborted) return failure
  return new StudyError(
    'RUNTIME_FAILED',
    `The node-test run was not started: ${FOLLOWED_TEST_RUNNER_NAMES[adapter]} did not say how it runs ${testFile}.`,
    failure instanceof Error ? failure.message : String(failure),
    packageTestFailedRecovery(adapter),
  )
}

/**
 * Plans one run of a cited test under the project's own Jest or Mocha: the folder, the options of the package's script and configuration, and the command that runs this one test in one process.
 *
 * Why it exists: every question whose answer may refuse the start is asked before the run's history begins, so a refusal leaves nothing behind.
 * Called by the study environment for `adapter: "jest"` and `adapter: "mocha"`.
 *
 * @param input - The repository, the test, the configuration, the external Node and what bounds the preparation.
 * @returns The plan.
 * @throws The refusals of the parts, a `RUNTIME_FAILED` {@link StudyError} when the runner itself fails to answer, or the cancellation.
 * @example await planPackageTestExecution({ root: '/repo', testFile: '/repo/test/add.test.ts', configuration, readNode, control }) // => { runner: 'jest', workingFolder: '/repo', … }
 */
export async function planPackageTestExecution(
  input: PackageTestPlanInput,
): Promise<PackageTestExecutionPlan> {
  const { root, testFile, configuration } = input
  const { adapter } = configuration
  const pattern = `^${requireNodeTestTitles(configuration).map(escapeRegExp).join(' ')}$`
  const found = await runnerFolderOf(input)
  const { folder, configFiles } = found
  const config =
    configuration.config === undefined
      ? undefined
      : (await resolveExplicitVitestConfig(root, configuration.config)).realPath
  const starts = await startsOf(input, found, config)
  const node = await input.readNode()
  const declared = await declaredNodeOptions(input, node, folder)
  const prepare: PrepareCall = (start) =>
    prepareRunnerCall(input, { folder, node, declared }, start)
  const plan = adapter === 'jest' ? planJest : planMocha
  const {
    call: { command, runner, environment, nodeArguments: callArguments },
    project,
    nodeArguments = [],
    ...planned
  } = await plan(input, starts, prepare, pattern).catch((failure: unknown) => {
    throw planFailure(failure, configuration, input.control.signal)
  })
  return {
    runner: adapter,
    workingFolder: folder,
    testFile,
    nodeArguments: [...callArguments, ...nodeArguments],
    ...planned,
    environment,
    readFiles: await hashesOf([
      join(folder, 'package.json'),
      ...configFiles.map((file) => join(folder, file)),
      ...(config === undefined ? [] : [config]),
    ]),
    summary: {
      runner: adapter,
      runnerVersion: runner.version,
      workingFolder: repositoryPosixPath(root, folder),
      ...(command.script === undefined ? {} : { script: command.script }),
      ...(command.leftOut.length > 0
        ? { scriptWordsLeftOut: [...new Set(command.leftOut)] }
        : {}),
      ...(project === undefined ? {} : { project }),
      ...(declared ? { nodeOptions: declared.words } : {}),
    },
  }
}
