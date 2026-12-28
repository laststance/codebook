import { dirname, resolve } from 'node:path'

import { isAtOrInsideFolder } from './isAtOrInsideFolder'
import type { RunnerCommand } from './readRunnerCommands'
import { repositoryPosixPath } from './repositoryPosixPath'

/** Jest's options without a value that a run of one test replaces, or that would run other tests, watch, measure, write or do something else than testing. */
const REPLACED_SWITCHES = [
  'all',
  'bail',
  'changedFilesWithAncestor',
  'ci',
  'clearCache',
  'collectCoverage',
  'collectTests',
  'coverage',
  'detectLeaks',
  'detectOpenHandles',
  'findRelatedTests',
  'forceExit',
  'help',
  'init',
  'json',
  'lastCommit',
  'listTests',
  'logHeapUsage',
  'notify',
  'onlyChanged',
  'onlyFailures',
  'passWithNoTests',
  'randomize',
  'runInBand',
  'runTestsByPath',
  'showConfig',
  'showSeed',
  'silent',
  'updateSnapshot',
  'verbose',
  'version',
  'waitForUnhandledRejections',
  'watch',
  'watchAll',
  'watchman',
  'workerThreads',
]

/** Jest's other options with that effect. */
const REPLACED_VALUES = [
  'changedSince',
  'collectCoverageFrom',
  'collectCoverageOnlyFrom',
  'coverageDirectory',
  'coveragePathIgnorePatterns',
  'coverageProvider',
  'coverageReporters',
  'coverageThreshold',
  'maxConcurrency',
  'maxWorkers',
  'notifyMode',
  'openHandlesTimeout',
  'outputFile',
  'reporters',
  'seed',
  'shard',
  'testFailureExitCode',
  'testNamePattern',
  'testPathPattern',
  'testPathPatterns',
  'testResultsProcessor',
  'testRunner',
  'testTimeout',
]

/** A script's own ones of these are left out. */
const REPLACED_OPTIONS: ReadonlySet<string> = new Set([
  ...REPLACED_SWITCHES,
  ...REPLACED_VALUES,
])

/** Jest's options without a value: a word behind one of them names tests, unless it is `true` or `false`. */
const SWITCHES: ReadonlySet<string> = new Set([
  ...REPLACED_SWITCHES,
  'automock',
  'cache',
  'clearMocks',
  'color',
  'colors',
  'debug',
  'errorOnDeprecated',
  'expand',
  'injectGlobals',
  'noStackTrace',
  'resetMocks',
  'resetModules',
  'restoreMocks',
  'skipFilter',
  'testLocationInResults',
  'useStderr',
])

/** Jest's options that take every word up to the next option; any other one takes one word. */
const LISTS: ReadonlySet<string> = new Set([
  'collectCoverageOnlyFrom',
  'coveragePathIgnorePatterns',
  'coverageReporters',
  'ignoreProjects',
  'moduleDirectories',
  'moduleFileExtensions',
  'modulePathIgnorePatterns',
  'modulePaths',
  'projects',
  'reporters',
  'roots',
  'selectProjects',
  'setupFiles',
  'setupFilesAfterEnv',
  'snapshotSerializers',
  'testMatch',
  'testPathIgnorePatterns',
  'testPathPattern',
  'testPathPatterns',
  'testRegex',
  'transformIgnorePatterns',
  'unmockedModulePathPatterns',
  'watchPathIgnorePatterns',
])

/** The options that name one Jest project or leave one out. */
const PROJECT_OPTIONS = ['ignoreProjects', 'selectProjects']

/** The options that decide which files are tests: those of a script do not fit a configuration it does not name. */
const FILE_OPTIONS = [
  'config',
  'filter',
  'projects',
  'rootDir',
  'roots',
  'testMatch',
  'testPathIgnorePatterns',
  'testRegex',
  ...PROJECT_OPTIONS,
]

/** The options behind Jest's short forms. */
const SHORT_FORMS: Readonly<Record<string, string>> = {
  b: 'bail',
  c: 'config',
  e: 'expand',
  f: 'onlyFailures',
  h: 'help',
  i: 'runInBand',
  o: 'onlyChanged',
  t: 'testNamePattern',
  u: 'updateSnapshot',
  w: 'maxWorkers',
}

/** One option as a command gives it. */
type JestOption = {
  /** Its name as Jest's documentation writes it, whichever way the command does. */
  name: string
  /** The name as the command writes it, `--no-` and a part behind a dot included. */
  written: string
  values: string[]
}

/**
 * Splits an option's word into the option and a value in the same word.
 * Called by {@link readJestWords}.
 *
 * @param word - A word that begins with a dash.
 * @returns The option; one without a name for short forms that Jest does not know.
 * @example optionOf('--max-workers=2') // => { name: 'maxWorkers', written: '--max-workers', values: ['2'] }
 * @example optionOf('-w2') // => { name: 'maxWorkers', written: '--maxWorkers', values: ['2'] }
 */
function optionOf(word: string): JestOption {
  const [, long, short = '', behindSign, behindForm] =
    /^(?:(--[^=]*)|-(?:[a-z]*([a-z]))?)(?:=([^]*)|([^]+))?$/i.exec(word) ?? []
  const value = behindSign ?? behindForm
  const written = long ?? `--${SHORT_FORMS[short] ?? ''}`
  const [name = ''] = written.replace(/^--(?:no-)?/, '').split('.')
  return {
    name: name.replace(/-([a-z])/g, (_dash, letter: string) =>
      letter.toUpperCase(),
    ),
    written,
    values: value === undefined ? [] : [value],
  }
}

/** Whether an option takes a word behind it as its value. Called by {@link readJestWords}. @example takesWord({ name: 'coverage', written: '--coverage', values: [] }, 'src') // => false */
function takesWord({ name, written, values }: JestOption, word: string) {
  if (LISTS.has(name)) return true
  if (values.length > 0) return false
  if (SWITCHES.has(name) || written.startsWith('--no-'))
    return word === 'true' || word === 'false'
  return true
}

/** Reads a command's words as Jest does: its options with their values, and the words that name tests. Called by the functions below. @example readJestWords(['--config', 'jest.unit.js', 'src']) // => { options: [{ name: 'config', written: '--config', values: ['jest.unit.js'] }], patterns: ['src'] } */
function readJestWords(words: readonly string[]): {
  options: JestOption[]
  patterns: string[]
} {
  const options: JestOption[] = []
  const patterns: string[] = []
  let open: JestOption | undefined
  for (const word of words)
    if (word.startsWith('-')) {
      open = optionOf(word)
      options.push(open)
    } else if (open && takesWord(open, word)) open.values.push(word)
    else {
      open = undefined
      patterns.push(word)
    }
  return { options, patterns }
}

/**
 * Keeps those arguments of a package's own `jest` command that say how a test file is loaded and which projects there are.
 * Called by {@link planPackageTestExecution}; the words that name tests and the options of {@link REPLACED_OPTIONS} belong to the whole suite's run and are left out.
 *
 * @param scriptArguments - What the script gives Jest.
 * @param declared - Whether the start declares a configuration file that the script does not name, or the project itself; either takes the place of the script's own choice.
 * @returns The kept options, each value in one word with its option, so that Jest takes no word behind it for another value.
 * @example jestScriptArguments(['--config', 'jest.unit.js', '--coverage', 'src'], { config: false, project: false }) // => ['--config=jest.unit.js']
 */
export function jestScriptArguments(
  scriptArguments: readonly string[],
  declared: { config: boolean; project: boolean },
): string[] {
  const leftOut = new Set([
    // Short forms that Jest does not know have no name.
    '',
    ...REPLACED_OPTIONS,
    ...(declared.config ? FILE_OPTIONS : []),
    ...(declared.project ? PROJECT_OPTIONS : []),
  ])
  return readJestWords(scriptArguments)
    .options.filter(({ name }) => !leftOut.has(name))
    .flatMap(({ written, values }) =>
      values.length > 0
        ? values.map((value) => `${written}=${value}`)
        : [written],
    )
}

/** Whether a command picks a file: `perhaps` where only a `rootDir` of Jest's configuration can tell. */
export type JestPick = 'yes' | 'perhaps' | 'no'

/**
 * Says whether the words by which a `jest` command picks test files pick the cited one.
 * Called by {@link planPackageTestExecution} to ask the scripts written for the file first.
 *
 * @param command - What the script gives Jest.
 * @param folder - The folder Jest runs in.
 * @param testFile - The cited test's real path.
 * @returns `yes` also for a command that picks no files.
 * @example jestCommandPicks({ runnerArguments: ['--runInBand', 'e2e'], trailingFiles: [] }, '/repo', '/repo/test/unit/a.test.js') // => 'no'
 */
export function jestCommandPicks(
  {
    runnerArguments,
    trailingFiles,
  }: Pick<RunnerCommand, 'runnerArguments' | 'trailingFiles'>,
  folder: string,
  testFile: string,
): JestPick {
  const { options, patterns } = readJestWords(runnerArguments)
  const valuesOf = (option: RegExp): string[] =>
    options.flatMap(({ name, values }) => (option.test(name) ? values : []))
  const words = [...patterns, ...trailingFiles]
  // There the words are paths as they are: the brackets of `app/[id]/a.test.js` are no regular expression.
  const isByPath = options.some(({ name }) => name === 'runTestsByPath')
  const all = isByPath ? words : [...words, ...valuesOf(/^testPathPatterns?$/)]
  const [rootDir] = valuesOf(/^rootDir$/)
  const isPickedFrom = (root: string): boolean =>
    all.some((word) =>
      isByPath
        ? resolve(folder, word) === testFile
        : isPickedBy(word, root, testFile),
    )
  if (all.length === 0 || isPickedFrom(resolve(folder, rootDir ?? '')))
    return 'yes'
  return rootDir === undefined &&
    foldersBetween(folder, testFile).some(isPickedFrom)
    ? 'perhaps'
    : 'no'
}

/**
 * Lists the folders between the one Jest runs in and a file.
 *
 * Why it exists: a configuration can name any of them as its `rootDir`, from which Jest reads a pattern that begins with `./` or `^`.
 * Called by {@link jestCommandPicks} for a command that names no `rootDir`.
 *
 * @example foldersBetween('/repo', '/repo/src/unit/a.test.js') // => ['/repo/src/unit', '/repo/src']
 */
function foldersBetween(folder: string, testFile: string): string[] {
  const folders: string[] = []
  for (
    let above = dirname(testFile);
    above !== folder && isAtOrInsideFolder(folder, above);
    above = dirname(above)
  )
    folders.push(above)
  return folders
}

/**
 * Matches a file as Jest does: the word is a regular expression without regard to case, tried on the whole path and on the path inside Jest's `rootDir`, whose beginning `./` stands for.
 * Called by {@link jestCommandPicks}.
 *
 * @param pattern - The word.
 * @param root - The `rootDir`.
 * @param testFile - The cited test's real path.
 * @returns Whether the word picks the file.
 * @example isPickedBy('^E2E', '/repo', '/repo/e2e/a.test.js') // => true
 */
function isPickedBy(pattern: string, root: string, testFile: string): boolean {
  try {
    const written = new RegExp(pattern.replace(/^\.\//, '^'), 'i')
    return (
      written.test(testFile) ||
      written.test(repositoryPosixPath(root, testFile))
    )
  } catch {
    // Jest refuses such a word, or an earlier version escapes it.
    return testFile.includes(pattern.replace(/^\.\//, ''))
  }
}
