import { stat } from 'node:fs/promises'
import { matchesGlob, posix, resolve } from 'node:path'

import { parseJsonText } from './parseJsonText'
import { repositoryPosixPath } from './repositoryPosixPath'

/** The command that Mocha's launcher starts for a script and a configuration, in its parts. */
type MochaCommand = {
  /** Node's options. */
  nodeArguments: string[]
  /** The path of `lib/cli/cli.js`. */
  program: string
  /** Mocha's options, without those that choose tests. */
  options: string[]
  /** The files, folders and patterns it would run. */
  files: string[]
  /** The endings of the files it would take from a folder. */
  extensions: string[]
  /** The patterns of the files it would leave out. */
  ignored: string[]
}

/** The file that Mocha's launcher starts with Node. */
const PROGRAM = /[\\/]cli[\\/]cli\.js$/
/** Mocha's options that choose tests beside the run's own `--grep`, which `--fgrep` may not stand beside. Mocha writes a value in the option's word or behind it. */
const CHOOSING_OPTION = /^--(extension|ignore|fgrep)(?:=([^]*))?$/
/** The endings that Mocha's documentation names for a command without `--extension`; one with it takes only its own. */
const DEFAULT_EXTENSIONS = ['js', 'cjs', 'mjs']

/**
 * Takes the command apart that {@link MOCHA_COMMAND_PROBE} wrote, so that the cited file can stand in the place of the files it names.
 * Called by {@link planPackageTestExecution} with the launcher's answer.
 *
 * @param text - The command's words as JSON.
 * @returns The parts; `undefined` for a text that holds no command of Mocha.
 * @example readMochaCommand('["--import=tsx","/repo/node_modules/mocha/lib/cli/cli.js","test","--fgrep","adds","--ui","bdd"]') // => { nodeArguments: ['--import=tsx'], program: '/repo/…/cli.js', options: ['--ui', 'bdd'], files: ['test'], extensions: [], ignored: [] }
 */
export function readMochaCommand(text: string): MochaCommand | undefined {
  const words = parseJsonText(text)
  if (!Array.isArray(words) || !words.every((word) => typeof word === 'string'))
    return undefined
  const at = words.findIndex((word) => PROGRAM.test(word))
  if (at < 0) return undefined
  const own = words.slice(at + 1)
  // The launcher writes the files first.
  const firstOption = own.findIndex((word) => word.startsWith('-'))
  const command: MochaCommand = {
    nodeArguments: words.slice(0, at),
    program: words[at]!,
    options: [],
    files: firstOption < 0 ? own : own.slice(0, firstOption),
    extensions: [],
    ignored: [],
  }
  const rest = own.slice(command.files.length).values()
  for (const word of rest) {
    const choosing = CHOOSING_OPTION.exec(word)
    if (!choosing) {
      command.options.push(word)
      continue
    }
    const value = choosing[2] ?? rest.next().value
    if (value === undefined) continue
    if (choosing[1] === 'extension') command.extensions.push(value)
    if (choosing[1] === 'ignore') command.ignored.push(value)
  }
  return command
}

/**
 * Says whether a command of Mocha would run a file by itself.
 * Called by {@link planPackageTestExecution} to take the options of the script that runs the cited file, where a package has several.
 *
 * @param command - The command.
 * @param folder - The folder Mocha runs in.
 * @param testFile - The file's real path.
 * @returns Whether one of its files, folders or patterns takes the file and none leaves it out; without any, Mocha runs the folder `test`.
 * @example await mochaCommandPicks({ files: ['test/unit'], extensions: ['js'], ignored: [], options: [], … }, '/repo', '/repo/test/e2e/a.test.js') // => false
 */
export async function mochaCommandPicks(
  { files, extensions, ignored, options }: MochaCommand,
  folder: string,
  testFile: string,
): Promise<boolean> {
  // Inside the folder, not from the root of the disk: a folder's own name can hold signs of a pattern (`app/[id]`).
  const insideFolder = (path: string): string =>
    repositoryPosixPath(folder, resolve(folder, path))
  const path = insideFolder(testFile)
  const endings = (extensions.length > 0 ? extensions : DEFAULT_EXTENSIONS).map(
    (extension) => `.${extension.replace(/^\./, '')}`,
  )
  const matches = (pattern: string): boolean =>
    pattern === path || matchesGlob(path, pattern)
  /** Whether the file stands in a folder; Mocha looks into the folders below it only when it is told to. */
  const isIn = (parent: string): boolean =>
    posix.dirname(path) === parent ||
    (options.includes('--recursive') &&
      (parent === '.' || path.startsWith(`${parent}/`)))
  const takes = async (file: string): Promise<boolean> => {
    if (matches(file)) return true
    if (endings.some((ending) => path.endsWith(ending) && isIn(file)))
      return true
    // A file can be named without its ending, but not beside a folder of that name, which Mocha reads instead.
    return (
      endings.some((ending) => path === file + ending) &&
      (await stat(resolve(folder, file)).catch(() => undefined)) === undefined
    )
  }
  if (ignored.map(insideFolder).some(matches)) return false
  const taken = await Promise.all(
    (files.length > 0 ? files : ['test']).map(insideFolder).map(takes),
  )
  return taken.includes(true)
}
