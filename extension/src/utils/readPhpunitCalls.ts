import { basename, join } from 'node:path'

/** How a command of the project starts PHPUnit, or a program that runs tests on it. */
export type PhpunitCall = {
  /** The program as the command writes it: `phpunit`, `vendor/bin/pest`, `tools/phpunit.phar`. */
  program: string
  /** Where the command starts it, relative to the folder of its `composer.json`: `.`, or what a `cd` before it names. */
  folder: string
  /** What the command gives as `-c` or `--configuration`: a file, or a folder that holds one. */
  configuration: string | undefined
  /** What the command gives as `--bootstrap`. */
  bootstrap: string | undefined
  /** All words the command gives the program, the paths of its tests among them. */
  given: readonly string[]
}

/** The name of a program that starts PHPUnit: `phpunit`, `simple-phpunit`, `phpunit.phar` or `phpunit-11.5.phar`. */
const PHPUNIT_NAME = /^(?:simple-)?phpunit(?:-\d[\w.-]*?)?(?:\.phar)?$/
/** Programs of another name that run tests on PHPUnit and take its options. */
const OTHER_RUNNERS: ReadonlySet<string> = new Set(['pest', 'paratest'])
/** The signs between two commands, or one word of a command with its quotes. */
const SHELL_WORDS = /[;&|()\n]+|(?:"[^"]*"|'[^']*'|[^\s"';&|()])+/g
/** The option that names a configuration, with a value in the same word. PHPUnit also takes the beginning of a long name, such as `--config`. */
const CONFIGURATION_OPTION = /^(?:-c|--config\w*(?:=|$))(.*)$/s
/** The option that names a bootstrap file. */
const BOOTSTRAP_OPTION = /^--bootstrap(?:=|$)(.*)$/s

/**
 * Says whether a file has the name of a program that starts PHPUnit.
 * Called by {@link phpunitProgramsIn}.
 * @param path - The file's name or path.
 * @example isPhpunitProgram('tools/phpunit-11.5.phar') // => true
 */
export function isPhpunitProgram(path: string): boolean {
  return PHPUNIT_NAME.test(basename(path))
}

/** Gives the value of an option: the rest of its word, else the word behind it. Of several the last one counts, as for PHPUnit: a script can add its own to those of the script it calls. */
function valueOf(words: readonly string[], option: RegExp): string | undefined {
  const at = words.findLastIndex((word) => option.test(word))
  if (at === -1) return undefined
  return option.exec(words[at] ?? '')?.[1] || words[at + 1]
}

/** Lists the words a program is given as options; behind two dashes stand paths alone. */
function optionWords(words: readonly string[]): readonly string[] {
  const end = words.indexOf('--')
  return end === -1 ? words : words.slice(0, end)
}

/**
 * Reads how one command line of a project starts PHPUnit, Pest or ParaTest.
 *
 * Why it exists: a project that keeps its configuration elsewhere says so only in its script (`phpunit -c tests/phpunit.xml`), and a test that runs without it lacks its bootstrap file and can reach another database than its own.
 * Called by {@link phpunitProgramsIn} and {@link readPhpunitSettings} for each line of `scripts` in `composer.json`.
 *
 * @param command - The command line.
 * @returns The calls in their order; empty for a line that starts none of them.
 * @example readPhpunitCalls('cd app && ../vendor/bin/phpunit -c tests') // => [{ program: '../vendor/bin/phpunit', folder: 'app', configuration: 'tests', bootstrap: undefined, given: ['-c', 'tests'] }]
 */
export function readPhpunitCalls(command: string): PhpunitCall[] {
  const commands: string[][] = [[]]
  for (const word of command.match(SHELL_WORDS) ?? [])
    if (/^[;&|()\n]/.test(word)) commands.push([])
    else commands.at(-1)?.push(word.replaceAll(/["']/g, ''))
  const calls: PhpunitCall[] = []
  let folder = '.'
  for (const words of commands) {
    const [first, target] = words
    if (first === 'cd' && target !== undefined) folder = join(folder, target)
    const at = words.findIndex(
      (word) => isPhpunitProgram(word) || OTHER_RUNNERS.has(basename(word)),
    )
    const program = words[at]
    if (program === undefined) continue
    const given = words.slice(at + 1)
    const options = optionWords(given)
    calls.push({
      program,
      folder,
      configuration: valueOf(options, CONFIGURATION_OPTION),
      bootstrap: valueOf(options, BOOTSTRAP_OPTION),
      given,
    })
  }
  return calls
}
