import { startsNextWithTurbopack } from './nextVersionSupport'
import type { NextDevScript } from './readNextDevPreparation'
import { BETWEEN_COMMANDS, type NamedScript } from './scriptsNamedIn'

/** The options of `next dev` that name a bundler, each with the bundler it names. */
const BUNDLER_OPTIONS = {
  '--turbopack': 'turbopack',
  '--turbo': 'turbopack',
  '--webpack': 'webpack',
  '--custom-webpack': 'webpack',
} as const

/** The option a run gives `next dev` for its bundler. */
export type NextBundlerOption = keyof typeof BUNDLER_OPTIONS

/** The bundler a run starts Next with, and why. */
export type NextBundler = Readonly<{
  bundler: 'turbopack' | 'webpack'
  /** The reason as whole sentences, for the learner. */
  reason: string
  /** The option `next dev` is given; absent where Next chooses this bundler by itself. */
  option?: NextBundlerOption
  /** Only where no single bundler could be read from the `dev` script, so that the application's author may start another one. */
  isAssumed?: true
  /** What to declare for a run on Turbopack, as whole sentences: only where a form of {@link FORMS_ON_WEBPACK} chose webpack against the application's own start. */
  instead?: string
}>

/** The names of the bundlers as their own projects write them. */
const BUNDLER_NAMES = { turbopack: 'Turbopack', webpack: 'webpack' } as const

/** Reads the one option of the words after `next dev` that names a bundler; nothing for none, for several and for one with a value, with which Next does not start. Called by {@link devScriptBundlerOf}. @example bundlerOptionOf(['-p', '4100', '--turbo']) // => '--turbo' */
function bundlerOptionOf(
  words: readonly string[],
): { option: NextBundlerOption | undefined } | undefined {
  const named = words.filter((word) =>
    Object.hasOwn(BUNDLER_OPTIONS, word.split('=')[0]!),
  )
  if (named.length === 0) return { option: undefined }
  const [option] = named
  return named.length === 1 && isBundlerOption(option!) ? { option } : undefined
}

/** A bundler option as a word of its own in a script's text: not `--webpack-config` and not `--webpack=true`. */
const BUNDLER_OPTION_IN_TEXT =
  /(?<![\w=-])--(?:custom-webpack|webpack|turbopack|turbo)(?![\w=-])/g

/** Another command of Next's, up to the end of the command: the option of a `next build` says nothing about `next dev`. */
const OTHER_NEXT_COMMAND = /(?<![\w@.:-])next\s+(?!dev\b)[a-z][^;&|"'\n]*/g
/** A `next dev`. */
const NEXT_DEV_IN_TEXT = /(?<![\w@.:-])next\s+dev(?![\w:-])/
/** The `next` with options, which means the same unless a runner is given it as a script's name: `npm run next -- -p 4000`. */
const NEXT_WITH_OPTIONS_IN_TEXT = /(?<![\w@.:-])next\s+-/

/** Lists the bundler options that a text names, each once, without those of Next's other commands. Called for a script that Codebook cannot follow. @example bundlerOptionsInText('next build --webpack && next dev --turbo') // => ['--turbo'] */
function bundlerOptionsInText(text: string): NextBundlerOption[] {
  const named = text
    .replace(OTHER_NEXT_COMMAND, '')
    .match(BUNDLER_OPTION_IN_TEXT)
  return [...new Set(named)].filter(isBundlerOption)
}

/** Whether a text starts Next more than once and names a bundler for some of them alone: nobody can say which one is the learner's. Called by {@link bundlerInTexts}. @example isBundlerOpen('next dev & next dev --webpack', (command) => /next dev/.test(command)) // => true */
function isBundlerOpen(
  text: string,
  startsNext: (command: string) => boolean,
): boolean {
  const starts = text.split(BETWEEN_COMMANDS).filter(startsNext)
  return (
    starts.length > 1 &&
    starts.some((command) => bundlerOptionsInText(command).length === 0)
  )
}

/** Gives the bundler on which the scripts agree that a text names and that start Next. Called by {@link bundlerInTexts}. @example bundlerOfNamed([{ name: 'dev:next', text: 'next dev --webpack' }], (text) => /next dev/.test(text))?.option // => '--webpack' */
function bundlerOfNamed(
  named: readonly NamedScript[],
  startsNext: (command: string) => boolean,
): NextBundler | undefined {
  const starts = named.filter(({ text }) => startsNext(text))
  // A script without an option, or with several, agrees with none.
  const options = new Set(
    starts.map(({ text }) => {
      const [option, ...others] = bundlerOptionsInText(text)
      return others.length > 0 || isBundlerOpen(text, startsNext)
        ? undefined
        : option
    }),
  )
  const [option] = options
  return option !== undefined && options.size === 1
    ? bundlerOfOption(
        option,
        `Codebook cannot follow the dev script, and the script \`${starts[0]!.name}\` that it names runs \`next dev ${option}\`.`,
      )
    : undefined
}

/** Gives the bundler of the one option that a script names which Codebook cannot follow. Without one the project's scripts that it names decide, when those that start Next agree on one option. Called by {@link devScriptBundlerOf}. @example bundlerInTexts({ state: 'unread', text: 'run-p dev:*', named: [{ name: 'dev:next', text: 'next dev --webpack' }] })?.option // => '--webpack' */
function bundlerInTexts({
  text = '',
  named = [],
}: Extract<NextDevScript, { state: 'unread' }>): NextBundler | undefined {
  const isNextAScript = named.some(({ name }) => name === 'next')
  const startsNext = (script: string): boolean =>
    NEXT_DEV_IN_TEXT.test(script) ||
    (!isNextAScript && NEXT_WITH_OPTIONS_IN_TEXT.test(script))
  const [own, ...others] = bundlerOptionsInText(text)
  if (own === undefined)
    // A `next dev` of its own without an option starts what Next chooses, whatever the scripts beside it start.
    return startsNext(text) ? undefined : bundlerOfNamed(named, startsNext)
  return others.length > 0 || isBundlerOpen(text, startsNext)
    ? undefined
    : bundlerOfOption(
        own,
        `Codebook cannot follow the dev script, and its text names \`${own}\`.`,
      )
}

/** Gives the bundler that an option names, with the option. @example bundlerOfOption('--turbo', 'The dev script runs `next dev --turbo`.').bundler // => 'turbopack' */
const bundlerOfOption = (
  option: NextBundlerOption,
  reason: string,
): NextBundler => ({ bundler: BUNDLER_OPTIONS[option], option, reason })

/** Gives the bundler of a `next dev` that was read: of its one option, else of the variable `TURBOPACK`, which Next reads as that option. Called by {@link devScriptBundlerOf}. @example bundlerOfCommand({ words: ['--turbo'], environmentNames: [], … })?.option // => '--turbo' */
function bundlerOfCommand({
  words,
  environmentNames,
}: Extract<NextDevScript, { state: 'read' }>['nextDev']):
  NextBundler | undefined {
  const option = bundlerOptionOf(words)?.option
  if (option)
    return bundlerOfOption(
      option,
      `The dev script runs \`next dev ${option}\`.`,
    )
  return environmentNames.includes('TURBOPACK')
    ? bundlerOfOption(
        '--turbopack',
        'The dev script sets `TURBOPACK` for `next dev`.',
      )
    : undefined
}

/** Whether a word is one of {@link BUNDLER_OPTIONS}. Called by {@link bundlerOptionOf}. @example isBundlerOption('--webpack=true') // => false */
function isBundlerOption(word: string): word is NextBundlerOption {
  return Object.hasOwn(BUNDLER_OPTIONS, word)
}

/**
 * Says with which bundler the project's own `dev` script starts Next.
 *
 * Why it exists: a learner sees the application as its author does. Called by {@link nextBundlerOf}, which knows what still needs webpack.
 * @param script - The project's `dev` script, followed to its `next dev` ({@link readNextDevScript}).
 * @param version - The installed `next` version, when read; an unread one is taken for a current Next.
 * @returns
 * - the bundler of the script's own option, with that option
 * - without one, the bundler this version starts with by itself ({@link startsNextWithTurbopack}), without an option
 * - the one of the variable `TURBOPACK` that the script sets
 * - for a script that cannot be followed, the bundler of the one option that its text names, or that the scripts agree on which it names, with that option; the reason says where it was read
 * - Next's own choice for a script from which no single bundler can be read and for a project without one, marked as assumed, and the reason says so
 * @example
 * devScriptBundlerOf(script, '16.5.3') // => { bundler: 'turbopack', reason: 'The dev script names no bundler, and Next 16.5.3 starts with Turbopack by itself.' } for "next dev"
 * devScriptBundlerOf(script, '16.5.3') // => { bundler: 'webpack', option: '--webpack', reason: 'The dev script runs `next dev --webpack`.' } for "next dev --webpack"
 */
export function devScriptBundlerOf(
  script: NextDevScript,
  version: string | undefined,
): NextBundler {
  const named =
    script.state === 'read'
      ? bundlerOfCommand(script.nextDev)
      : script.state === 'unread'
        ? bundlerInTexts(script)
        : undefined
  return named ?? bundlerByItself(script, version)
}

/** Says why no option of the project's decides, and whether its author may start another bundler than Next's own choice. Called by {@link bundlerByItself}. @example unnamedBundlerOf({ state: 'absent' }).why // => 'The project has no dev script' */
function unnamedBundlerOf(script: NextDevScript): {
  why: string
  isAssumed: boolean
} {
  if (script.state === 'absent')
    return { why: 'The project has no dev script', isAssumed: true }
  if (script.state === 'unread' || !bundlerOptionOf(script.nextDev.words))
    return {
      why: 'Codebook can read no single bundler from the dev script',
      isAssumed: true,
    }
  return script.nextDev.environmentNames.includes('NEXT_RSPACK')
    ? {
        why: 'The dev script sets `NEXT_RSPACK`, with which Codebook does not start Next',
        isAssumed: true,
      }
    : { why: 'The dev script names no bundler', isAssumed: false }
}

/** Gives the bundler that a version of Next starts with when nothing names one. Called by {@link devScriptBundlerOf}. @example bundlerByItself(script, '16.5.3').bundler // => 'turbopack' */
function bundlerByItself(
  script: NextDevScript,
  version: string | undefined,
): NextBundler {
  const bundler = startsNextWithTurbopack(version) ? 'turbopack' : 'webpack'
  const next = version === undefined ? 'a current Next' : `Next ${version}`
  const { why, isAssumed } = unnamedBundlerOf(script)
  return {
    bundler,
    reason: `${why}, and ${next} starts with ${BUNDLER_NAMES[bundler]} by itself.`,
    ...(isAssumed && { isAssumed }),
  }
}
