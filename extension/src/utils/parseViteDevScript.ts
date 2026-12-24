import { isAbsolute, relative, resolve, sep } from 'node:path'

import { splitSkippedStatements } from './splitSkippedStatements'

/** What an accepted `dev` script asks of Vite, as {@link parseViteDevScript} reads it. */
export type ViteDevScript = {
  /** Leading `NAME=value` assignments, passed to the launcher as an environment object and never through a shell. */
  assignments: Record<string, string>
  /** The Vite command word that was written: `dev`, `serve` or none (`vp dev` records `'dev'`). */
  subcommand: 'dev' | 'serve' | undefined
  /** `--port` given in the script; it overrides the config's port as Vite's own CLI does. */
  port: number | undefined
  /** `--mode` given in the script. */
  mode: string | undefined
  /** `--config` / `-c` given in the script, as written. */
  configFile: string | undefined
  /** Present and `true` only when the script invokes `vp dev` (Vite+) instead of `vite`. */
  viaVitePlus?: true
  /** How many statements stand before the last `&&` and are skipped; absent for a script that is the start alone. */
  skippedStatements?: number
}

/** The outcome of reading a script: what it asks, or every refused element. */
type ViteDevScriptReading =
  | { accepted: true; script: ViteDevScript }
  | { accepted: false; refused: string[] }

/** A package runner or shell word that is refused by name: it is a grammar word, never a value. */
export const KNOWN_RUNNER_WORDS = new Set([
  'cross-env',
  'env',
  'npx',
  'bunx',
  'pnpm',
  'yarn',
  'npm',
  'bun',
  'node',
  'dotenv',
  'concurrently',
])

/** ASCII C0/C1 control characters (other than tab, CR, LF) and Unicode line/paragraph separators rejected before tokenization so NUL bytes or ANSI escapes cannot reach `spawn` or leak env values. */
const CONTROL_CHARACTERS =
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u2028\u2029]/

/** Characters that mean shell syntax: expansion, quoting, globbing, redirection, grouping or escape. */
const SHELL_SYNTAX_CHARACTERS = /[$`'"*?[\]{}<>&;|()\\!#%]/

/** A `~` the shell expands: at the start of a word or right after `=` or `:` (an assignment or `--option=` value). */
const TILDE_EXPANSION = /(^|[=:])~/

/** Whether a word or value holds shell syntax: a syntax character (`%` is Windows `cmd` expansion) or a tilde the shell would expand. */
export function hasShellSyntax(text: string): boolean {
  return SHELL_SYNTAX_CHARACTERS.test(text) || TILDE_EXPANSION.test(text)
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/** The command words that start a Vite dev server. */
const SERVER_COMMANDS: ReadonlySet<string> = new Set(['vite', 'vp'])

const OPERATOR_WORDS = new Set(['&&', ';', '|', '||', '&'])

/** The Vite options Codebook ignores: it binds `127.0.0.1` and opens no browser itself. */
const IGNORED_OPTIONS = new Set(['--host', '--open'])

/** Reading state shared by the option readers. */
type Reading = {
  words: string[]
  index: number
  refused: string[]
  forwarded: { port?: number; mode?: string; configFile?: string }
}

/** Names the shell syntax of a word without echoing the word. */
export function describeSyntax(word: string, role: string): string {
  const characters = [
    ...new Set(
      [...word].filter(
        (character) =>
          SHELL_SYNTAX_CHARACTERS.test(character) ||
          (character === '~' && TILDE_EXPANSION.test(word)),
      ),
    ),
  ].join(' ')
  return `${role} with shell syntax (${characters})`
}

/** The refusal of a word that is an operator, a separator or holds shell syntax; `undefined` for a plain word. */
function syntaxRefusalOf(word: string | undefined): string | undefined {
  if (word === undefined) return undefined
  if (OPERATOR_WORDS.has(word)) return `the operator ${word}`
  if (word === '--') return 'the argument separator --'
  if (hasShellSyntax(word)) return describeSyntax(word, 'a word')
  return undefined
}

/** Names the first command word of a refused script: a known runner by name, any other word as `…`. */
function describeCommandWord(word: string | undefined): string {
  if (word === undefined)
    return 'an empty command (the script must start with vite or vp dev)'
  if (KNOWN_RUNNER_WORDS.has(word)) return `the command word ${word}`
  return (
    syntaxRefusalOf(word) ??
    'the command word … (the script must start with vite or vp dev)'
  )
}

/** Collects trailing shell syntax refusals when the command header itself was rejected. */
function pushTrailingSyntaxRefusals(
  reading: Reading,
  startIndex: number,
): void {
  for (const word of reading.words.slice(startIndex)) {
    const syntax = syntaxRefusalOf(word)
    if (syntax) reading.refused.push(syntax)
  }
}

/**
 * Parses the command word (`vite [dev|serve]` or `vp dev`) at `reading.index`.
 * Called by {@link parseViteDevScript} right after leading environment assignments.
 * @param reading - Active script reading state.
 * @returns
 * - `{ accepted: true, subcommand, viaVitePlus }` when the header matches `vite [dev|serve]` or `vp dev`.
 * - `{ accepted: false }` after recording refusals into `reading.refused`.
 * @example
 * // Internal helper: 'vp dev --port 3000' -> { accepted: true, subcommand: 'dev', viaVitePlus: true }
 */
function readCommandHeader(reading: Reading):
  | {
      accepted: true
      subcommand: 'dev' | 'serve' | undefined
      viaVitePlus: boolean
    }
  | { accepted: false } {
  const command = reading.words[reading.index]
  if (command === 'vite') {
    reading.index += 1
    const written = reading.words[reading.index]
    const subcommand =
      written === 'dev' || written === 'serve' ? written : undefined
    if (subcommand) reading.index += 1
    return { accepted: true, subcommand, viaVitePlus: false }
  }
  if (command === 'vp') {
    const sub = reading.words[reading.index + 1]
    if (sub === 'dev') {
      reading.index += 2
      return { accepted: true, subcommand: 'dev', viaVitePlus: true }
    }
    // Vite+ upstream explicitly migrates `vite serve` to `vp dev`; bare `vp` and `vp serve` are unsupported.
    reading.refused.push(
      sub === 'serve'
        ? 'the subcommand serve is not supported by vp (use vp dev)'
        : 'the command word vp without dev (use vp dev)',
    )
    pushTrailingSyntaxRefusals(reading, reading.index + 1)
    return { accepted: false }
  }
  reading.refused.push(describeCommandWord(command))
  pushTrailingSyntaxRefusals(reading, reading.index + 1)
  return { accepted: false }
}

/** Reads the leading `NAME=value` words into an environment object; returns the index of the first other word. */
function readAssignments(
  words: string[],
  assignments: Record<string, string>,
  refused: string[],
): number {
  let index = 0
  while (index < words.length && ASSIGNMENT.test(words[index]!)) {
    const word = words[index]!
    const equals = word.indexOf('=')
    const value = word.slice(equals + 1)
    if (hasShellSyntax(value) || value.startsWith('~'))
      refused.push(describeSyntax(value, 'an assignment value'))
    else assignments[word.slice(0, equals)] = value
    index += 1
  }
  return index
}

/** Stores a forwarded option's plain value, or refuses it. */
function storeForwarded(reading: Reading, name: string, value: string): void {
  if (!value || hasShellSyntax(value) || value.startsWith('~')) {
    reading.refused.push(`the option ${name} without a plain value`)
    return
  }
  if (name === '--port') {
    const port = /^\d{1,5}$/.test(value) ? Number(value) : 0
    if (port < 1 || port > 65_535) reading.refused.push('the option --port=…')
    else reading.forwarded.port = port
    return
  }
  if (name === '--mode') reading.forwarded.mode = value
  else reading.forwarded.configFile = value
}

const FORWARDED_OPTIONS = new Set(['--port', '--mode', '--config', '-c'])

/** Checks whether the next word after a separate-form option carries its plain value. */
function takesNextOptionValue(reading: Reading, equals: number): boolean {
  if (equals !== -1) return false
  const next = reading.words[reading.index]
  return (
    next !== undefined &&
    !next.startsWith('-') &&
    syntaxRefusalOf(next) === undefined
  )
}

/** Reads one option word and the value that may follow it, moving the cursor past both. */
function readOption(reading: Reading, word: string): void {
  const equals = word.indexOf('=')
  const name = equals === -1 ? word : word.slice(0, equals)
  const takesNext = takesNextOptionValue(reading, equals)
  const next = takesNext ? reading.words[reading.index]! : ''
  if (takesNext) reading.index += 1
  if (IGNORED_OPTIONS.has(name)) return
  if (!FORWARDED_OPTIONS.has(name)) {
    reading.refused.push(`the option ${name}${equals === -1 ? '' : '=…'}`)
    return
  }
  const value = equals === -1 ? next : word.slice(equals + 1)
  storeForwarded(reading, name === '-c' ? '--config' : name, value)
}

/** Reads the words after `vite [dev|serve]`: options only. */
function readOptions(reading: Reading): void {
  while (reading.index < reading.words.length) {
    const word = reading.words[reading.index]!
    reading.index += 1
    const syntax = syntaxRefusalOf(word)
    if (syntax) reading.refused.push(syntax)
    else if (word.startsWith('-')) readOption(reading, word)
    else reading.refused.push('a positional argument …')
  }
}

/** Dev-server option names recognized after bare `vp` (such as `vp --port 3000`) without misclassifying global CLI flags like `vp -C packages/ui test watch` as dev scripts. */
const VP_DEV_FLAG_NAMES = new Set([
  '--port',
  '--host',
  '--open',
  '--mode',
  '--config',
  '-c',
  '--strictPort',
  '--force',
  '--clearScreen',
  '--base',
])

/** Splits a script at ASCII space, tab and line-break boundaries, aligned with {@link parseViteDevScript}. */
function scriptWordsOf(script: string): string[] {
  return script.split(/[ \t\r\n]+/).filter(Boolean)
}

/** The words of the statement that starts the server when the script skips others before it ({@link splitSkippedStatements}), else of the whole script. */
function serverStatementWordsOf(script: string): string[] {
  const words = scriptWordsOf(script)
  const split = splitSkippedStatements(words, SERVER_COMMANDS)
  return split.accepted ? split.words : words
}

/** Extracts the leading command and subcommand of a script's words after skipping leading `NAME=value` assignments, `cross-env`, and `env`. */
function scanCommandHead(words: readonly string[]): {
  command: string | undefined
  subcommand: string | undefined
} {
  let index = 0
  while (index < words.length) {
    const word = words[index]!
    if (ASSIGNMENT.test(word) || word === 'cross-env' || word === 'env') {
      index += 1
      continue
    }
    break
  }
  return { command: words[index], subcommand: words[index + 1] }
}

/** Whether a `vp` subcommand word belongs to a dev-server invocation (bare `vp`, `vp dev`, `vp serve`, or a dev-server flag such as `vp --port 3000`) rather than a non-dev tooling subcommand (`vp test`, `vp -C packages/ui test watch`, `vp lint`, `vp fmt`, `vp run`). */
function isVpDevSubcommand(subcommand: string | undefined): boolean {
  if (
    subcommand === undefined ||
    subcommand === 'dev' ||
    subcommand === 'serve'
  )
    return true
  const equals = subcommand.indexOf('=')
  const flagName = equals === -1 ? subcommand : subcommand.slice(0, equals)
  return VP_DEV_FLAG_NAMES.has(flagName)
}

/**
 * Checks whether a `dev` script invokes Vite+ as a dev server (`vp`, `vp dev`, `vp serve`, or `vp --<flag>`, optionally prefixed with assignments, `cross-env`, `env`, or line breaks), while excluding non-dev `vp` subcommands (`vp test`, `vp lint`, `vp fmt`, `vp run`).
 * Called by {@link readViteWorkspaceGaps} and {@link refuseViteMisroute} so `vp` dev scripts stay aligned with {@link hasViteOrVpDevCommand} and resolve `vite-plus` before any unrelated `node_modules/vite`.
 * @param script - Raw `scripts.dev` text.
 * @returns `true` when the command head invokes `vp` in a dev-server form.
 * @example isVitePlusDevCommand('cross-env FOO=1 vp dev --strictPort') // => true
 * @example isVitePlusDevCommand('vite --port 4173') // => false
 */
export function isVitePlusDevCommand(script: string): boolean {
  const { command, subcommand } = scanCommandHead(
    serverStatementWordsOf(script),
  )
  return command === 'vp' && isVpDevSubcommand(subcommand)
}

/**
 * Checks whether a `test` script invokes Vite+'s test runner (`vp test`), optionally after leading `NAME=value` assignments, `cross-env`, or `env`.
 * Called by {@link manifestVitestPreference} so manifests declaring both `vitest` and `vite-plus` with `scripts.test` running `vp test` select Vite+'s bundled Vitest.
 * @param script - Raw `scripts.test` text.
 * @returns `true` when the command head invokes `vp test`.
 * @example isVitePlusTestCommand('NODE_ENV=test vp test run') // => true
 * @example isVitePlusTestCommand('vitest run') // => false
 */
export function isVitePlusTestCommand(script: string): boolean {
  const { command, subcommand } = scanCommandHead(scriptWordsOf(script))
  return command === 'vp' && subcommand === 'test'
}

/**
 * Checks whether a `dev` script invokes Vite or Vite+ as a dev server (`vite`, bare `vp`, `vp dev`, `vp serve`, or `vp --<flag>`, optionally after leading assignments or `cross-env`/`env`), while excluding non-dev `vp` commands such as `vp test`, `vp lint`, `vp fmt`, or `vp run`.
 * Called by {@link isViteAppManifest} so `vite-plus` SPAs with refused `vp dev` flags stay listed under `vite-dev` (as not ready) and do not leak into `static-page`, while tooling-only `vite-plus` repos stay eligible for `static-page`.
 * @param script - Raw `scripts.dev` text.
 * @returns `true` when the script invokes a Vite or `vp` dev command.
 * @example hasViteOrVpDevCommand('vp dev --strictPort') // => true
 * @example hasViteOrVpDevCommand('vp --port 3000') // => true
 * @example hasViteOrVpDevCommand('vp test run') // => false
 */
export function hasViteOrVpDevCommand(script: string): boolean {
  const { command, subcommand } = scanCommandHead(
    serverStatementWordsOf(script),
  )
  if (command === 'vite') return true
  return command === 'vp' && isVpDevSubcommand(subcommand)
}

/**
 * Reads a project's `dev` script against the fixed grammar `[<statement> && ...] [NAME=value ...] (vite [dev|serve] | vp dev) [--host [h]] [--open [p]] [--port N] [--mode M] [--config F]`, never running it.
 *
 * Why it exists: Codebook starts Vite itself instead of the script, so it accepts only scripts that Codebook's start reproduces exactly. Called by {@link assessViteWorkspace} before the launcher is spawned.
 * A refusal lists every refused element at once and never contains an assignment value, an operand or an unknown option's value.
 *
 * @param script - The text of `scripts.dev`.
 * @param packageRoot - The package root; when given, a `--config` that resolves outside it is refused, so the transient-file cleanup never reaches outside the workspace.
 * @returns
 * - `accepted: true` with the assignments, subcommand, forwarded options, `viaVitePlus: true` for `vp dev` and `skippedStatements` for what stands before the last `&&`
 * - `accepted: false` with each refused element: grammar words, option names and character classes only
 * @example
 * parseViteDevScript('VITE_X=1 vite dev --port 3010') // => { accepted: true, script: { assignments: { VITE_X: '1' }, subcommand: 'dev', port: 3010, … } }
 * parseViteDevScript('vp dev --port 3010') // => { accepted: true, script: { assignments: {}, subcommand: 'dev', port: 3010, …, viaVitePlus: true } }
 * parseViteDevScript('node prepare.mjs && vp dev') // => { accepted: true, script: { …, viaVitePlus: true, skippedStatements: 1 } }
 * parseViteDevScript('cross-env A=b vite && echo') // => { accepted: false, refused: ['the command word cross-env', 'the operator &&'] }
 */
export function parseViteDevScript(
  script: string,
  packageRoot?: string,
): ViteDevScriptReading {
  if (/[\r\n]/.test(script))
    return { accepted: false, refused: ['a line break'] }
  if (CONTROL_CHARACTERS.test(script))
    return { accepted: false, refused: ['a control character'] }
  const split = splitSkippedStatements(
    script.split(/[ \t]+/).filter(Boolean),
    SERVER_COMMANDS,
  )
  if (!split.accepted) return split
  const { words, skippedStatements } = split
  const assignments: Record<string, string> = {}
  const reading: Reading = { words, index: 0, refused: [], forwarded: {} }
  reading.index = readAssignments(words, assignments, reading.refused)
  const header = readCommandHeader(reading)
  if (!header.accepted)
    return { accepted: false, refused: [...new Set(reading.refused)] }
  readOptions(reading)
  const { configFile } = reading.forwarded
  if (packageRoot && configFile && isOutsideRoot(packageRoot, configFile))
    reading.refused.push('the option --config outside the package root')
  if (reading.refused.length)
    return { accepted: false, refused: [...new Set(reading.refused)] }
  return {
    accepted: true,
    script: {
      assignments,
      subcommand: header.subcommand,
      ...spreadForwarded(reading.forwarded),
      ...(header.viaVitePlus ? { viaVitePlus: true as const } : {}),
      ...(skippedStatements > 0 ? { skippedStatements } : {}),
    },
  }
}

/** Whether a `--config` path resolves outside the package root (an absolute path elsewhere or a `..` climb). */
function isOutsideRoot(packageRoot: string, configFile: string): boolean {
  const path = relative(packageRoot, resolve(packageRoot, configFile))
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)
}

/** Gives every forwarded option a key, absent ones as `undefined`. */
function spreadForwarded(forwarded: Reading['forwarded']) {
  return {
    port: forwarded.port,
    mode: forwarded.mode,
    configFile: forwarded.configFile,
  }
}
