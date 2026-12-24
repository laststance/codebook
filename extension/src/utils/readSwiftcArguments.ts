import { realpath, stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

import { isInsideFolder } from './isInsideFolder'
import { swiftBuildError } from './swiftBuildError'

/** The recorded compile as Codebook repeats it. */
export type SwiftCompilePlan = {
  /** The folder the command called `swiftc` in, which relative names count from. */
  cwd: string
  /** Canonical paths of the compiled `.swift` files, in the command's order. */
  sources: string[]
  /** The command's own flags Codebook passes on, with absolute paths, and its other inputs (object files, libraries). */
  flags: string[]
  /** The file name the command gave the program; it decides the module's name when no flag does. */
  programName: string
  /** Where the command wanted the program. */
  output: string
}

/** Flags that turn on optimization, under which the debugger shows wrong values. */
const OPTIMIZING_FLAGS = new Set([
  '-O',
  '-Osize',
  '-Ounchecked',
  '-Oplayground',
])

/** Flags Codebook sets itself, so the command's are left out. */
const REPLACED_FLAGS = new Set([
  '-g',
  '-gnone',
  '-gline-tables-only',
  '-gdwarf-types',
  '-Onone',
  '-emit-executable',
  '-incremental',
])
/** Flags with a value that Codebook leaves out: the program's place, and how the compiler spreads and caches its work. */
const REPLACED_FLAGS_WITH_VALUE = new Set([
  '-o',
  '-module-cache-path',
  '-num-threads',
  '-j',
])

/** Flags without a value that change neither where files go nor what the debugger reads. */
const PLAIN_FLAGS = new Set([
  '-wmo',
  '-whole-module-optimization',
  '-no-whole-module-optimization',
  '-parse-as-library',
  '-enable-testing',
  '-enable-bare-slash-regex',
  '-warnings-as-errors',
  '-no-warnings-as-errors',
  '-suppress-warnings',
  '-suppress-remarks',
  '-static-stdlib',
  '-application-extension',
  '-color-diagnostics',
  '-no-color-diagnostics',
])

/** Flags whose value is a word, passed on as it is. */
const WORD_FLAGS = new Set([
  '-swift-version',
  '-module-name',
  '-package-name',
  '-target',
  '-framework',
  '-D',
  '-default-isolation',
  '-enable-upcoming-feature',
  '-disable-upcoming-feature',
  '-enable-experimental-feature',
  '-disable-experimental-feature',
])
/** Flags whose value is a path, made absolute because Codebook compiles in another folder. */
const PATH_FLAGS = new Set([
  '-I',
  '-F',
  '-Fsystem',
  '-L',
  '-sdk',
  '-import-objc-header',
])

/** Flags written as one word with their value. */
const JOINED_FLAG =
  /^(?:-D[A-Za-z_]\w*|-l[\w+.-]+|-swift-version=\w+|-strict-concurrency=\w+|-sanitize=[\w,]+|-j\d+)$/
/** Search folders written as one word with their flag. */
const JOINED_PATH_FLAG = /^(-I|-F|-L)(.+)$/

/** The options handed on to the linker or the C compiler that are known to write no file; a word that is no option is the value of the one before it. */
const HANDED_ON_OPTIONS: Readonly<Record<string, RegExp>> = {
  '-Xcc':
    /^-(?:[DUIF].*|isystem|iquote|iframework|idirafter|include|std=.+|W(?![pal],).*|fmodules|fmodule-map-file=.+|fblocks|fobjc-arc|fno-.+)$/,
  '-Xlinker':
    /^-(?:rpath|sectcreate|framework|weak_framework|needed_framework|[lL].*|undefined|dead_strip|ObjC|all_load|force_load|interposable|install_name|platform_version|headerpad_max_install_names|no_deduplicate|no_warn_duplicate_libraries|w)$/,
}

/** Inputs besides Swift sources: what the command already built or shipped. */
const LINKED_INPUT = /\.(?:o|a|dylib|tbd)$/

/** The refusal of an argument Codebook does not know. */
function unsupportedArgument(argument: string) {
  return swiftBuildError(
    'unsupported-argument',
    `The command calls \`swiftc\` with \`${argument}\`, which this version of Codebook does not repeat. The test did not run.`,
    { argument },
  )
}

/** One flag of the recorded call, read from the front of the list: the words to pass on and how many words it took. */
type ReadFlag = { flags: string[]; taken: number }

/** Whether a flag hands the next word to the linker or to the C compiler. */
function isHandedOn(flag: string): boolean {
  return Object.hasOwn(HANDED_ON_OPTIONS, flag)
}

/** A word for the linker or the C compiler as Codebook passes it on: refused when it is an option that may write a file, absolute when it is a relative path that exists. */
async function handedOnWord(
  flag: string,
  word: string,
  cwd: string,
): Promise<string> {
  if (word.startsWith('-') && !HANDED_ON_OPTIONS[flag]?.test(word))
    throw unsupportedArgument(`${flag} ${word}`)
  if (!word.includes('/') || word.startsWith('@')) return word
  const absolute = resolve(cwd, word)
  return (await stat(absolute).catch(() => undefined)) ? absolute : word
}

/** Reads a flag that takes the next word as its value; `undefined` for another flag. */
async function readFlagWithValue(
  flag: string,
  value: string | undefined,
  cwd: string,
): Promise<ReadFlag | undefined> {
  const takesValue =
    REPLACED_FLAGS_WITH_VALUE.has(flag) ||
    WORD_FLAGS.has(flag) ||
    PATH_FLAGS.has(flag) ||
    isHandedOn(flag)
  if (!takesValue) return undefined
  if (value === undefined) throw unsupportedArgument(flag)
  if (REPLACED_FLAGS_WITH_VALUE.has(flag)) return { flags: [], taken: 2 }
  // Another system's program cannot run under this Mac's debugger.
  if (flag === '-target' && !/-apple-macosx?/.test(value))
    throw unsupportedArgument(`${flag} ${value}`)
  if (PATH_FLAGS.has(flag))
    return { flags: [flag, resolve(cwd, value)], taken: 2 }
  return {
    flags: [
      flag,
      isHandedOn(flag) ? await handedOnWord(flag, value, cwd) : value,
    ],
    taken: 2,
  }
}

/** Reads one flag of the recorded call. */
async function readFlag(
  flag: string,
  value: string | undefined,
  cwd: string,
): Promise<ReadFlag> {
  if (OPTIMIZING_FLAGS.has(flag))
    throw swiftBuildError(
      'optimized',
      `The command compiles with \`${flag}\`. In an optimized program the debugger shows wrong values, so Codebook does not run it. Use a command that builds the tests without optimization.`,
      { argument: flag },
    )
  if (REPLACED_FLAGS.has(flag) || /^-j\d+$/.test(flag))
    return { flags: [], taken: 1 }
  const withValue = await readFlagWithValue(flag, value, cwd)
  if (withValue) return withValue
  const joinedPath = JOINED_PATH_FLAG.exec(flag)
  if (joinedPath?.[1] && joinedPath[2])
    return { flags: [joinedPath[1], resolve(cwd, joinedPath[2])], taken: 1 }
  if (PLAIN_FLAGS.has(flag) || JOINED_FLAG.test(flag))
    return { flags: [flag], taken: 1 }
  throw unsupportedArgument(flag)
}

/** Resolves one input file, a Swift source or something to link, which must exist inside the repository: another one may be gone when Codebook compiles. */
async function readInput(
  input: string,
  cwd: string,
  workspace: string,
): Promise<string> {
  if (!input.endsWith('.swift') && !LINKED_INPUT.test(input))
    throw unsupportedArgument(input)
  const file = await realpath(resolve(cwd, input)).catch(() => undefined)
  if (!file || !isInsideFolder(workspace, file))
    throw swiftBuildError(
      'input-outside-repository',
      `The command compiles \`${basename(input)}\`, which is no file of the opened repository. Codebook compiles only the repository's own files. The test did not run.`,
      { input: basename(input) },
    )
  return file
}

/**
 * Reads the recorded `swiftc` call into the compile Codebook makes itself: sources, the flags it passes on, and the program's name. Only known flags are passed on; an unknown one refuses the run, since it could write into the repository or change what the debugger reads.
 * Called by {@link recordSwiftCommand} before it lets the command go on.
 * @param call - The folder and the arguments of the call.
 * @param workspace - The canonical repository root.
 * @returns The plan of the compile.
 * @throws `SWIFT_TEST_BUILD_FAILED` with `optimized`, `unsupported-argument` or `input-outside-repository`.
 * @example
 * await readSwiftcArguments({ cwd: '/repo', argv: ['-wmo', 'a.swift', '-o', '/tmp/x/tests'] }, '/repo')
 * // => { cwd: '/repo', sources: ['/repo/a.swift'], flags: ['-wmo'], programName: 'tests', output: '/tmp/x/tests' }
 */
export async function readSwiftcArguments(
  call: { cwd: string; argv: readonly string[] },
  workspace: string,
): Promise<SwiftCompilePlan> {
  const { cwd, argv } = call
  const plan: SwiftCompilePlan = {
    cwd,
    sources: [],
    flags: [],
    programName: 'main',
    output: resolve(cwd, 'main'),
  }
  for (let index = 0; index < argv.length;) {
    const argument = argv[index] ?? ''
    if (!argument.startsWith('-')) {
      const file = await readInput(argument, cwd, workspace)
      const inputs = argument.endsWith('.swift') ? plan.sources : plan.flags
      inputs.push(file)
      index += 1
      continue
    }
    const value = argv[index + 1]
    if (argument === '-o' && value !== undefined) {
      plan.programName = basename(value)
      plan.output = resolve(cwd, value)
    }
    const read = await readFlag(argument, value, cwd)
    plan.flags.push(...read.flags)
    index += read.taken
  }
  if (plan.sources.length === 0)
    throw swiftBuildError(
      'unsupported-argument',
      'The command calls `swiftc` without a Swift source file, so it builds no program Codebook could run. The test did not run.',
    )
  return plan
}
