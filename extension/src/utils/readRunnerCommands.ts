import { posix } from 'node:path'

import { SCRIPT_COMMAND_LINES_LIMIT } from '../constants'
import { StudyError } from '../errors'
import type { PackageTestRunner } from '../packageTestRunnerConstants'

import { readShellWord } from './readShellWord'

/** How a test runner is called. */
export type RunnerCommand = {
  /** The package whose program the script starts: the runner itself, or `react-scripts`, whose `test` command configures Jest and starts it. */
  program: PackageTestRunner | 'react-scripts'
  /** The variables the script sets for the runner. */
  environment: Record<string, string>
  /** Node's own options, where the script starts the runner's file with `node`. */
  nodeArguments: string[]
  /** What the script gives the runner, up to a `--`. */
  runnerArguments: string[]
  /** The words behind that `--`: names of test files alone, whatever they begin with. The run of one test does without them; they tell which files the script was written for. */
  trailingFiles: string[]
  /** What the run does without and names: the words that only a shell can read, the variables without a value, and the call of a program that reads variables from a file. */
  leftOut: string[]
}

/** How a script of `package.json` calls a test runner. */
export type ScriptCommand = RunnerCommand & {
  /** The script's name. */
  script: string
}

/** What a script is read with. */
type ScriptReading = {
  scripts: Readonly<Record<string, string>>
  runner: PackageTestRunner
  /** The variables its words can name. */
  environment: Readonly<Record<string, string | undefined>>
  /** The words that the script's caller adds to its last command. */
  added: readonly string[]
  /** The scripts on the way to this one: a script that starts itself again ends there. */
  through: readonly string[]
  /** How many commands were read so far, in every place where a script is started; one count for the whole package. */
  read: { count: number }
}

/** The program words of each runner: its command, or the path of its file. */
const RUNNER_WORDS: Readonly<Record<PackageTestRunner, RegExp>> = {
  jest: /^(?:(?:.*\/)?jest(?:\.js)?|react-scripts)$/,
  mocha: /^(?:.*\/)?_?mocha(?:\.js)?$/,
}

/** Coverage tools, which a run does without. */
const COVERAGE_WORDS = ['nyc', 'c8']
/** Programs that read variables from a file for the command behind them. Codebook does not read that file: a test run hides a value by its name or shape, not because an env file holds it. */
const ENV_FILE_WORDS: ReadonlySet<string> = new Set([
  'dotenv',
  'dotenvx',
  'env-cmd',
])
/** Programs that start the command behind them: a package manager, one that sets variables, and the tools above. */
const WRAPPER_WORDS: ReadonlySet<string> = new Set([
  'cross-env',
  'cross-env-shell',
  'env',
  'npx',
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'bunx',
  'exec',
  'node',
  ...COVERAGE_WORDS,
  ...ENV_FILE_WORDS,
])
/** The package managers that run a script by its name. */
const SCRIPT_RUNNER_WORD = /^(?:npm|pnpm|yarn|bun)$/

const ASSIGNMENT_WORD = /^([A-Za-z_]\w*)=(.*)$/s
/** Commands of a package manager that start nothing of the words behind them: it installs those, or its own test runner takes them. */
const OTHER_COMMAND = /(?:^| )(?:i|install|add|bun test)(?: |$)/

/** One word of a shell line, with its quotes and what a shell runs inside it, or one of the marks between two commands. */
const SHELL_WORDS =
  /(?:"(?:\\.|[^"\\])*"|'[^']*'|\$\([^)]*\)|`[^`]*`|\\.|[^\s"'\\;&|])+|[;&|]+/g

/** Splits a script into its commands, each a list of raw words. @example commandsOf('tsc && mocha test') // => [['tsc'], ['mocha', 'test']] */
function commandsOf(script: string): string[][] {
  const commands: string[][] = [[]]
  for (const word of script.match(SHELL_WORDS) ?? [])
    if (/^[;&|]/.test(word)) commands.push([])
    else commands.at(-1)!.push(word)
  return commands
}

/** Names the program of a word, which can be the path of its file. @example programOf('./node_modules/nyc/bin/nyc.js') // => 'nyc' */
function programOf(word: string): string {
  return posix.basename(word, '.js')
}

/** Whether a command starts the program at a place: it stands first, or behind a program that starts another one. @example isStartedAt(['TZ=UTC', 'npx', 'mocha'], 2) // => true */
function isStartedAt(plain: readonly string[], at: number): boolean {
  const first = plain.findIndex((word) => !ASSIGNMENT_WORD.test(word))
  return (
    at >= 0 &&
    (first === at || WRAPPER_WORDS.has(programOf(plain[first] ?? '')))
  )
}

/** Where a command starts the runner. */
type RunnerStart = Pick<RunnerCommand, 'program'> & {
  /** The index of the word that names the program. */
  at: number
  /** The index of the first word the runner is given. */
  argumentsAt: number
}

/**
 * Finds the word of a command that starts the runner.
 * Called by {@link readCommand}.
 *
 * @param plain - The command's words without their quotes.
 * @param runner - The runner looked for.
 * @returns The start; `undefined` for a command that does not name the runner, or names it without starting it (`npm install mocha`, `eslint jest`).
 * @example runnerStartIn(['TZ=UTC', 'react-scripts', 'test', '--ci'], 'jest') // => { program: 'react-scripts', at: 1, argumentsAt: 3 }
 */
function runnerStartIn(
  plain: readonly string[],
  runner: PackageTestRunner,
): RunnerStart | undefined {
  const at = plain.findIndex((word) => RUNNER_WORDS[runner].test(word))
  if (!isStartedAt(plain, at)) return undefined
  if (OTHER_COMMAND.test(plain.slice(0, at).join(' '))) return undefined
  if (plain[at] !== 'react-scripts')
    return { program: runner, at, argumentsAt: at + 1 }
  // Its other commands build or serve the application.
  return plain[at + 1] === 'test'
    ? { program: 'react-scripts', at, argumentsAt: at + 2 }
    : undefined
}

/** Where a command starts another script of the package. */
type ScriptStart = {
  script: string
  /** The package manager. */
  manager: string
  /** The index of the script's name. */
  at: number
}

/** Gives the script that a package manager starts by its name alone: npm only the script `test`; `bun test` is Bun's own test runner. Called by {@link scriptStartIn}. @example startedWithoutRun('npm', { script: 'jest', at: 1 }) // => undefined */
function startedWithoutRun(
  manager: string,
  named: Omit<ScriptStart, 'manager'> | undefined,
): Omit<ScriptStart, 'manager'> | undefined {
  const isTest = named?.script === 'test'
  if (manager === 'npm' && !isTest) return undefined
  if (manager === 'bun' && isTest) return undefined
  return named
}

/**
 * Finds the script of the package that a command starts: `npm run jest`, `yarn jest`, `pnpm test`.
 *
 * Why it exists: `yarn jest` starts the script `jest` where the package has one, with that script's options, and the runner only where it has none.
 * Called by {@link readCommand}.
 *
 * @param plain - The command's words without their quotes.
 * @param scripts - The scripts.
 * @returns The start; `undefined` for a command that starts no script of this package.
 * @example scriptStartIn(['yarn', 'jest', '--ci'], { jest: 'jest -c unit.js' }) // => { script: 'jest', manager: 'yarn', at: 1 }
 */
function scriptStartIn(
  plain: readonly string[],
  scripts: ScriptReading['scripts'],
): ScriptStart | undefined {
  const managerAt = plain.findIndex((word) => SCRIPT_RUNNER_WORD.test(word))
  if (!isStartedAt(plain, managerAt)) return undefined
  const manager = plain[managerAt]!
  const words = plain.flatMap((word, at) =>
    at > managerAt && !word.startsWith('-') ? { script: word, at } : [],
  )
  const named = /^run(?:-script)?$/.test(words[0]?.script ?? '')
    ? words[1]
    : startedWithoutRun(manager, words[0])
  return named && Object.hasOwn(scripts, named.script)
    ? { ...named, manager }
    : undefined
}

/** Keeps the words that a package manager hands on to the script: npm keeps the options before `--` for itself. @example handedOn('npm', ['--silent', '--', '--ci']) // => ['--ci'] */
function handedOn(manager: string, words: readonly string[]): string[] {
  const end = words.indexOf('--')
  const before = end < 0 ? words : words.slice(0, end)
  return [
    ...before.filter((word) => manager !== 'npm' || !word.startsWith('-')),
    ...(end < 0 ? [] : words.slice(end + 1)),
  ]
}

/** Names the call of a program that reads variables from a file, in the words before the runner. @example envFileCallIn(['npx', 'dotenv', '-e', '.env.test', '--']) // => ['dotenv -e .env.test'] */
function envFileCallIn(plain: readonly string[]): string[] {
  const from = plain.findIndex((word) => ENV_FILE_WORDS.has(programOf(word)))
  if (from < 0) return []
  const end = plain.findIndex(
    (word, index) =>
      index > from && (word === '--' || WRAPPER_WORDS.has(programOf(word))),
  )
  return [plain.slice(from, end < 0 ? undefined : end).join(' ')]
}

/** The words of one command. */
type CommandWords = {
  /** Without their quotes, as far as they can be read without a variable. */
  plain: string[]
  /** As the program receives them; `undefined` for a word that it does not receive. */
  given: (string | undefined)[]
  /** What of them the run does without. */
  leftOut: string[]
}

/** Reads the words of a command with the variables of the run. Called by {@link readCommand}. @example readWords(['mocha', '$MORE'], {}) // => { plain: ['mocha', ''], given: ['mocha', undefined], leftOut: ['$MORE'] } */
function readWords(
  words: readonly string[],
  environment: ScriptReading['environment'],
): CommandWords {
  const read = words.map((word) => readShellWord(word, environment))
  return {
    plain: words.map((word) => readShellWord(word, {})?.text ?? word),
    // A word without quotes that comes to nothing is none for a shell.
    given: read.map((word, index) =>
      word?.text === '' && !/["']/.test(words[index]!) ? undefined : word?.text,
    ),
    leftOut: words.flatMap((word, index) => read[index]?.unset ?? word),
  }
}

/** Keeps the words of a part of a command that its program receives. @example receivedOf({ given: ['mocha', undefined, 'test'], … }, 1) // => ['test'] */
function receivedOf(
  { given }: CommandWords,
  from: number,
  to?: number,
): string[] {
  return given.slice(from, to).filter((word) => word !== undefined)
}

/** Reads the variables that the words before a program set. @example variablesIn(['cross-env', 'TZ=UTC']) // => { TZ: 'UTC' } */
function variablesIn(words: readonly string[]): Record<string, string> {
  const variables: Record<string, string> = {}
  for (const word of words) {
    const assignment = ASSIGNMENT_WORD.exec(word)
    if (assignment) variables[assignment[1]!] = assignment[2]!
  }
  return variables
}

/** Finds the options that a script gives Node: those of a `node` that starts the runner's file itself. One that starts a coverage tool gives them to the tool's process. @example nodeArgumentsOf(words, 3) // => ['--expose-gc'] for `node --expose-gc node_modules/.bin/mocha` */
function nodeArgumentsOf(words: CommandWords, runnerAt: number): string[] {
  const starters = words.plain.slice(0, runnerAt).map(programOf)
  const nodeAt = starters.lastIndexOf('node')
  const isOfTool = starters
    .slice(nodeAt + 1)
    .some((name) => COVERAGE_WORDS.includes(name))
  return nodeAt < 0 || isOfTool ? [] : receivedOf(words, nodeAt + 1, runnerAt)
}

/** Reads what the words before a program say: the variables they set, and what the run does without. Called by {@link readCommand} and {@link callsThrough}. @example settingsBefore(words, 2) // => { environment: { TZ: 'UTC' }, leftOut: ['dotenv -e .env.test'] } */
function settingsBefore(
  words: CommandWords,
  at: number,
): Pick<RunnerCommand, 'environment' | 'leftOut'> {
  return {
    environment: variablesIn(receivedOf(words, 0, at)),
    leftOut: [...envFileCallIn(words.plain.slice(0, at)), ...words.leftOut],
  }
}

/** Reads the calls of the runner in a script that a command starts, with the variables and words the command adds. Called by {@link readCommand}. @example callsThrough({ script: 'jest', manager: 'yarn', at: 1 }, words, reading) */
function callsThrough(
  { script, manager, at }: ScriptStart,
  words: CommandWords,
  reading: ScriptReading,
): RunnerCommand[] {
  if (reading.through.includes(script)) return []
  const { environment, leftOut } = settingsBefore(words, at)
  const calls = readScript(script, {
    ...reading,
    environment: { ...reading.environment, ...environment },
    added: handedOn(manager, [...receivedOf(words, at + 1), ...reading.added]),
  })
  return calls.map((call) => ({
    ...call,
    environment: { ...environment, ...call.environment },
    leftOut: [...leftOut, ...call.leftOut],
  }))
}

/**
 * Reads one command of a script.
 * Called by {@link readScript}.
 *
 * @param command - The command's raw words.
 * @param reading - What the script is read with.
 * @returns The calls of the runner: one for a command that starts it, those of the script for one that starts a script, none for any other.
 * @example readCommand(['cross-env', 'TZ=UTC', 'mocha', 'test'], reading) // => [{ program: 'mocha', environment: { TZ: 'UTC' }, runnerArguments: ['test'], trailingFiles: [], … }]
 */
function readCommand(
  command: readonly string[],
  reading: ScriptReading,
): RunnerCommand[] {
  const words = readWords(command, reading.environment)
  const script = scriptStartIn(words.plain, reading.scripts)
  if (script) return callsThrough(script, words, reading)
  const start = runnerStartIn(words.plain, reading.runner)
  if (!start) return []
  const { program, at, argumentsAt } = start
  const given = [...receivedOf(words, argumentsAt), ...reading.added]
  const end = given.indexOf('--')
  return [
    {
      program,
      ...settingsBefore(words, at),
      nodeArguments: nodeArgumentsOf(words, at),
      runnerArguments: end < 0 ? given : given.slice(0, end),
      trailingFiles: end < 0 ? [] : given.slice(end + 1),
    },
  ]
}

/**
 * Reads the calls of the runner in one script.
 * Called by {@link readRunnerCommands}, and by {@link callsThrough} for a script that another one starts.
 *
 * @param name - The script.
 * @param reading - What it is read with.
 * @returns The calls in their order.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} for scripts that come to more than {@link SCRIPT_COMMAND_LINES_LIMIT} commands.
 * @example readScript('test', reading)
 */
function readScript(name: string, reading: ScriptReading): RunnerCommand[] {
  const commands = commandsOf(reading.scripts[name]!)
  reading.read.count += commands.length
  if (reading.read.count > SCRIPT_COMMAND_LINES_LIMIT)
    throw new StudyError(
      'INVALID_CONFIGURATION',
      `node-test preparation refused: the scripts of package.json start each other so often that they come to over ${SCRIPT_COMMAND_LINES_LIMIT.toLocaleString('en-US')} commands. Codebook stops reading there, and without all of them it cannot tell how the test is started. Let the scripts start each other less often, then start again.`,
    )
  return commands.flatMap((command, index) =>
    readCommand(command, {
      ...reading,
      through: [...reading.through, name],
      // The caller's words stand at the end of the whole line.
      added: index === commands.length - 1 ? reading.added : [],
    }),
  )
}

/**
 * Finds how a package's own scripts call its test runner.
 *
 * Why it exists: many packages write their runner's options in the script alone (`mocha -r ts-node/register "test/*.ts"`, `NODE_OPTIONS=--experimental-vm-modules jest`), so a test run without them could not even load the file.
 * Called by {@link readRunnerFolder}. The script `test` comes first, then the others in their own order; which of them runs the cited test is for {@link planPackageTestExecution} to find out.
 *
 * @param scripts - The `scripts` of `package.json`.
 * @param runner - The runner.
 * @param environment - The variables of the run, which a script's words can name.
 * @returns Every call; none when no script starts the runner.
 * @throws The refusal of {@link readScript} for scripts that multiply without end.
 * @example readRunnerCommands({ test: 'cross-env TZ=UTC mocha -r tsx "test/*.ts" && eslint .' }, 'mocha', {}) // => [{ script: 'test', program: 'mocha', environment: { TZ: 'UTC' }, nodeArguments: [], runnerArguments: ['-r', 'tsx', 'test/*.ts'], trailingFiles: [], leftOut: [] }]
 */
export function readRunnerCommands(
  scripts: Readonly<Record<string, string>>,
  runner: PackageTestRunner,
  environment: Readonly<Record<string, string | undefined>>,
): ScriptCommand[] {
  const names = Object.keys(scripts)
  const ordered = [
    ...names.filter((name) => name === 'test'),
    ...names.filter((name) => name !== 'test'),
  ]
  const read = { count: 0 }
  return ordered.flatMap((script) =>
    readScript(script, {
      scripts,
      runner,
      environment,
      added: [],
      through: [],
      read,
    }).map((call) => ({ script, ...call })),
  )
}
