/** One of the scripts of a `package.json`. */
export type NamedScript = Readonly<{ name: string; text: string }>

/** A word in quotes of its own, such as a pattern that the shell must not read. */
const QUOTED_WORD = /(["'`])([^\s"'`]+)\1/g
/** A runner of many scripts with what it is given, up to the end of its command: words, and scripts with their own arguments in quotes (`run-p "dev:web -- -p 4000" dev:api`). */
const COMMAND_OF_MANY =
  /(?<![\w-])(?:run-p|run-s|npm-run-all2?)(?:\s+(?:"[^"]*"|'[^']*'|[^\s"'`;&|()]+))+/g
/** A script with its arguments, as such a runner takes it. */
const SCRIPT_WITH_ARGUMENTS = /(["'])\s*([^\s"']+)[^"']*\1/g
/** What stands between the commands of a script; `concurrently` takes each of its own in quotes. */
export const BETWEEN_COMMANDS = /["'`;&|()\n]+/
/** How `concurrently` writes a script of the project: `npm:dev:next`. */
const RUNNER_REFERENCE = /^(?:npm|pnpm|yarn|bun|node):/
/** Programs that run every script they are given. */
const RUNNERS_OF_MANY: ReadonlySet<string> = new Set([
  'run-p',
  'run-s',
  'npm-run-all',
  'npm-run-all2',
])
/** Programs that run one script; all but `npm` also without `run`. */
const RUNNERS_OF_ONE: ReadonlySet<string> = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
])
const RUN_COMMANDS: ReadonlySet<string> = new Set(['run', 'run-script'])
/** The scripts that `npm` runs without `run`. */
const NPM_OWN_SCRIPTS: ReadonlySet<string> = new Set([
  'start',
  'test',
  'stop',
  'restart',
])
/** The options of the runners behind which a value stands as a word of its own. */
const OPTIONS_WITH_VALUE: ReadonlySet<string> = new Set([
  '--filter',
  '-F',
  '--dir',
  '-C',
  '--prefix',
  '--cwd',
  '--workspace',
])
/** How Node runs a script of the `package.json` itself. */
const NODE_RUN_OPTION = '--run'
/** How pnpm takes a pattern: a regular expression between slashes, read here as far as it is plain text with `.*` and its two ends. */
const PNPM_PATTERN = /^\/(\^?)([\w:.*-]+)(\$?)\/$/

/** A piece of a pattern: plain text, or a star, which stands for any text or for one without a colon. */
type PatternPart = string | { mayHoldColon: boolean }

/** Lists the places of a name that a star reaches from those before it. Called by {@link fitsPattern}. */
function placesBehindStar(
  name: string,
  before: readonly number[],
  mayHoldColon: boolean,
): number[] {
  const starts = new Set(before)
  const reached: number[] = []
  for (let place = 0; place <= name.length; place += 1) {
    const isNext =
      reached.at(-1) === place - 1 && (mayHoldColon || name[place - 1] !== ':')
    if (isNext || starts.has(place)) reached.push(place)
  }
  return reached
}

/**
 * Whether a name fits a pattern as a whole. It is read once from left to right, with every place that the parts so far can end at, so a pattern of many stars costs no more than its length times the name's.
 * Called by {@link namesMeantBy}; the pattern comes from a `package.json` that nobody has read yet.
 * @example fitsPattern('dev:next', ['dev:', { mayHoldColon: false }]) // => true
 */
function fitsPattern(name: string, parts: readonly PatternPart[]): boolean {
  let places = [0]
  for (const part of parts)
    places =
      typeof part === 'string'
        ? places
            .filter((place) => name.startsWith(part, place))
            .map((place) => place + part.length)
        : placesBehindStar(name, places, part.mayHoldColon)
  return places.includes(name.length)
}

/** Reads a pattern with stars; `isAnyText` where one star stands for a colon too, as two do everywhere. Called by {@link namesMeantBy}. @example starPartsOf('dev:*', false) // => ['dev:', { mayHoldColon: false }, ''] */
const starPartsOf = (wanted: string, isAnyText: boolean): PatternPart[] =>
  wanted
    .split(/(\*+)/)
    .map((part) =>
      part.startsWith('*')
        ? { mayHoldColon: isAnyText || part.length > 1 }
        : part,
    )

/** Reads pnpm's pattern, which is open on each side that it does not close. Called by {@link namesMeantBy}. @example pnpmPartsOf('^', 'dev:', '') // => ['', 'dev:', { mayHoldColon: true }] */
const pnpmPartsOf = (
  start: string,
  body: string,
  end: string,
): PatternPart[] => [
  start === '' ? { mayHoldColon: true } : '',
  ...body
    .split('.*')
    .flatMap((text, index): PatternPart[] =>
      index === 0 ? [text] : [{ mayHoldColon: true }, text],
    ),
  end === '' ? { mayHoldColon: true } : '',
]

/**
 * Lists the scripts that a reference means: the one of its name, or all that its pattern fits.
 * Called by {@link scriptsNamedIn} for each reference.
 * @returns The names. In `concurrently`'s `npm:dev:*` the star stands for any text, in `run-p dev:*` for a text without a colon, there with two stars for any text; pnpm writes `/^dev:/`.
 * @example namesMeantBy('npm:dev:*', new Map([['dev:next', 'next dev']])) // => ['dev:next']
 */
function namesMeantBy(
  reference: string,
  scripts: ReadonlyMap<string, string>,
): string[] {
  const [, start, body, end] = PNPM_PATTERN.exec(reference) ?? []
  const wanted = reference.replace(RUNNER_REFERENCE, '')
  if (body === undefined && !wanted.includes('*'))
    return scripts.has(wanted) ? [wanted] : []
  const parts =
    body === undefined
      ? starPartsOf(wanted, RUNNER_REFERENCE.test(reference))
      : pnpmPartsOf(start!, body, end!)
  return [...scripts.keys()].filter((name) => fitsPattern(name, parts))
}

/** Leaves out the options in front of a runner's script; `-w` takes a value with `npm` alone. @example behindOptions('pnpm', ['--filter', 'web', 'dev']) // => ['dev'] */
function behindOptions(
  runner: string,
  words: readonly string[],
): readonly string[] {
  const [first] = words
  if (!first?.startsWith('-')) return words
  const hasValue =
    OPTIONS_WITH_VALUE.has(first) || (first === '-w' && runner === 'npm')
  return behindOptions(runner, words.slice(hasValue ? 2 : 1))
}

/** Reads the script behind a program that runs one; nothing for another command of it, such as `npm install`. Called by {@link referencesOf}. @example scriptBehind('pnpm', ['--filter', 'web', 'run', 'dev:next', '--', '-p', '4000']) // => ['dev:next'] */
function scriptBehind(runner: string, rest: readonly string[]): string[] {
  const words = behindOptions(runner, rest)
  const isRun = RUN_COMMANDS.has(words[0] ?? '')
  const [script] = isRun ? behindOptions(runner, words.slice(1)) : words
  const isScript =
    script !== undefined &&
    (isRun || runner !== 'npm' || NPM_OWN_SCRIPTS.has(script))
  return isScript ? [script] : []
}

/**
 * Lists the words of one command that stand where a script's name does: behind a runner, or marked as `concurrently` does. Every other word can be the name of a program, as `next` is.
 * Called by {@link scriptsNamedIn} for each command of a text.
 * @example referencesOf('NODE_ENV=test npm run dev:next -- -p 4000') // => ['dev:next']
 */
function referencesOf(command: string): string[] {
  const words = command.split(/\s+/).filter(Boolean)
  const marked = words.filter(
    (word, index) =>
      RUNNER_REFERENCE.test(word) || words[index - 1] === NODE_RUN_OPTION,
  )
  // `pnpm exec run-p dev:*` starts the second one.
  const many = words.findIndex((word) => RUNNERS_OF_MANY.has(word))
  if (many >= 0)
    return words.slice(many + 1).filter((word) => !word.startsWith('-'))
  const one = words.findIndex((word) => RUNNERS_OF_ONE.has(word))
  return one < 0
    ? marked
    : [...marked, ...scriptBehind(words[one]!, words.slice(one + 1))]
}

/**
 * Lists the project's own scripts that the text of one names, by name or by pattern, and those that they name in turn.
 *
 * Why it exists: a runner (`run-p dev:*`, `concurrently "npm:dev:*"`, `pnpm run "/^dev:/"`) and a delegation with arguments (`npm run dev:next -- -p 4000`) cannot be followed to one command, and the script that starts Next stands beside them. Called by {@link readNextDevScript}.
 * @param first - The script whose text is read.
 * @param scripts - All scripts of the `package.json`.
 * @returns The named scripts without the first, each once, the nearest first.
 * @example scriptsNamedIn({ name: 'dev', text: 'run-p dev:*' }, { dev: 'run-p dev:*', 'dev:next': 'next dev' }) // => [{ name: 'dev:next', text: 'next dev' }]
 */
export function scriptsNamedIn(
  first: NamedScript,
  scripts: Readonly<Record<string, unknown>>,
): NamedScript[] {
  const found = [first]
  const others = new Map(
    Object.entries(scripts).flatMap(([name, text]) =>
      typeof text === 'string' && name !== first.name ? [[name, text]] : [],
    ),
  )
  // The list grows while it is walked: a named script can name others.
  for (const { text } of found)
    for (const reference of text
      .replace(COMMAND_OF_MANY, (command) =>
        command.replace(SCRIPT_WITH_ARGUMENTS, '$2'),
      )
      .replace(QUOTED_WORD, '$2')
      .split(BETWEEN_COMMANDS)
      .flatMap(referencesOf))
      for (const name of namesMeantBy(reference, others)) {
        found.push({ name, text: others.get(name)! })
        others.delete(name)
      }
  return found.slice(1)
}
