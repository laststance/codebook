import { join } from 'node:path'

import { z } from 'zod'

import {
  concurrentCommandScope,
  delegatedScriptName,
  devScriptScope,
  enterDelegation,
  isBunProject,
  isYarnBerryProject,
  type LineScope,
  nextArguments,
  nextDevWords,
  projectMarkerFolders,
  readProjectFile,
} from './readDeclaredDevelopmentPort'
import {
  readPreScriptRules,
  type PreScriptRules,
  type PreScriptRun,
} from './readPreScriptRules'
import { scriptsNamedIn, type NamedScript } from './scriptsNamedIn'
import {
  tokenizeDevelopmentScript,
  UnreadScriptError,
} from './tokenizeDevelopmentScript'

/**
 * What Codebook leaves out of the project's own `dev` script when it starts `next dev` itself.
 *
 * - `none`: the script runs `next dev` with nothing before it.
 * - `skipped`: `statements` statements run before `next dev` (a `predev` or `pre<name>` script counts as one when the package manager that runs it runs pre scripts, or when Codebook cannot tell; {@link readPreScriptRules}); Codebook runs none of them.
 * - `unknown`: the script could not be read, so whether it prepares anything before `next dev` was not checked.
 *
 * `envSettings` names, never values, the environment settings the script gives `next dev` (`A=1 next dev`, `cross-env X=1 next dev`, `export X=1`) that Codebook does not apply; `PORT` and `TURBOPACK` are never listed, since Codebook starts the app on the declared port ({@link readDeclaredDevelopmentPort}) and with that bundler ({@link devScriptBundlerOf}).
 */
export type NextDevPreparation =
  | { status: 'none'; envSettings?: string[] }
  | { status: 'skipped'; statements: number; envSettings?: string[] }
  | { status: 'unknown' }

/** One reading of {@link readNextDevPreparation}: what `codebook_status` reports as `preparation`, and whether a pre script it counts may not run. */
export type NextDevPreparationReading = {
  preparation: NextDevPreparation
  /** Whether a counted pre script's package manager (or its version) is unknown, so the script may or may not run; {@link describeNextDevPreparation} words it as a note, never as a field. */
  preScriptUncertain: boolean
}

/** The reading of a script that could not be read; frozen, since every caller receives this one object. */
const UNKNOWN_READING: NextDevPreparationReading = Object.freeze({
  preparation: Object.freeze({ status: 'unknown' }),
  preScriptUncertain: false,
})

/** The pre-script rules of one read and whether a pre script was counted under an unknown rule; one object shared by every line of the read. */
type PreScriptTally = { rules: PreScriptRules; uncertain: boolean }

/** Programs that run other commands in parallel or by pattern: whether `next dev` runs after them, or inside them, cannot be read. */
const COMMAND_RUNNER_PROGRAMS: ReadonlySet<string> = new Set([
  'concurrently',
  'npm-run-all',
  'npm-run-all2',
  'run-p',
  'run-s',
])

/** A word that assigns an environment variable; only its name is ever kept. A word with a quote before its `=` carries the tokenizer's mark and does not match (F501). */
const ENVIRONMENT_ASSIGNMENT = /^([A-Za-z_]\w*)=/

/** The environment settings Codebook applies, so that they are never named as unapplied: it starts the app on the port a `PORT` assignment declares ({@link readDeclaredDevelopmentPort}), and with Turbopack where `TURBOPACK` is set ({@link devScriptBundlerOf}). */
const APPLIED_ENVIRONMENT_NAMES: ReadonlySet<string> = new Set([
  'PORT',
  'TURBOPACK',
])

/** The `package.json` fields the reader needs; any other field is ignored. */
const packageManifestSchema = z.object({
  scripts: z.record(z.string(), z.unknown()).optional(),
  packageManager: z.unknown().optional(),
})

/** The `next dev` a script reaches: the words after it, and what stands before and beside it. */
type NextDevCommand = {
  /** The words after `next dev`, as written. */
  words: string[]
  statementsBefore: number
  environmentNames: string[]
  /** Whether `concurrently` runs it beside other commands, whose start before it cannot be told. */
  runsBesideOthers: boolean
}

/** What reading one script line found: the `next dev` it reaches, or none. */
type LineReading =
  ({ runsNextDev: true } & NextDevCommand) | { runsNextDev: false }

/** What one statement is: environment settings only, a `next dev` (directly or through a delegation), or a preparation statement. */
type StatementReading =
  | { kind: 'environment'; names: string[] }
  | ({ kind: 'next-dev' } & NextDevCommand)
  | { kind: 'preparation' }

/**
 * Splits a command's environment prefix from its program: leading assignments, then optionally `cross-env` or `env` with more assignments, as the port reader's prefix grammar reads them.
 *
 * Unlike the port reader it keeps every assignment name, `NODE_OPTIONS` included, because only names are reported here and no value is interpreted.
 *
 * @param words - The words of one statement.
 * @param windows - Whether `cmd` runs the statement, where a leading assignment and `env` are commands, not a prefix (F502, D74).
 * @returns The assignment names and the program words after the prefix.
 * @throws {@link UnreadScriptError} For a leading assignment or `env` under `cmd`.
 * @example
 * splitEnvironmentPrefix(['cross-env', 'NODE_OPTIONS=x', 'next', 'dev'], false) // => { names: ['NODE_OPTIONS'], program: ['next', 'dev'] }
 */
function splitEnvironmentPrefix(
  words: readonly string[],
  windows: boolean,
): { names: string[]; program: string[] } {
  const leading = leadingAssignmentNames(words)
  const rest = words.slice(leading.length)
  if (windows && (leading.length > 0 || rest[0] === 'env'))
    throw new UnreadScriptError([], 'cmd')
  // Without a `cross-env` or `env` wrapper the program starts after the leading assignments.
  if (rest[0] !== 'cross-env' && rest[0] !== 'env')
    return { names: leading, program: rest }
  const wrapped = leadingAssignmentNames(rest.slice(1))
  return {
    names: [...leading, ...wrapped],
    program: rest.slice(1 + wrapped.length),
  }
}

/** The names of the assignment words a word list starts with, up to its first other word. @example leadingAssignmentNames(['A=1', 'B=2', 'next']) // => ['A', 'B'] */
function leadingAssignmentNames(words: readonly string[]): string[] {
  const names: string[] = []
  for (const word of words) {
    const name = ENVIRONMENT_ASSIGNMENT.exec(word)?.[1]
    if (name === undefined) break
    names.push(name)
  }
  return names
}

/**
 * Reads `export NAME=value …` as environment names.
 *
 * @throws {@link UnreadScriptError} Under `cmd` and Yarn Berry's portable shell, which have no `export` (D74, D75), and for an `export` of anything but assignments.
 * @example
 * readExportNames(['export', 'NODE_ENV=development'], scope) // => ['NODE_ENV']
 */
function readExportNames(words: readonly string[], scope: LineScope): string[] {
  if (scope.windows) throw new UnreadScriptError([], 'cmd')
  if (scope.yarnBerry) throw new UnreadScriptError([], 'yarn-shell')
  const names = words
    .slice(1)
    .map((word) => ENVIRONMENT_ASSIGNMENT.exec(word)?.[1])
    .filter((name) => name !== undefined)
  if (names.length === 0 || names.length !== words.length - 1)
    throw new UnreadScriptError()
  return names
}

/**
 * Counts a pre script as one skipped statement when the package manager that runs it runs pre scripts, or when its rule is unknown, which the tally remembers for the readiness note.
 * Called by {@link readDelegatedLine} for a `pre<name>` script and by {@link readNextDevPreparation} for `predev`.
 * @param tally - The read's rules and its uncertainty mark.
 * @param run - The rule of the manager that runs the script.
 * @param hasScript - Whether the project has the pre script.
 * @returns `1` when the script counts, else `0`.
 * @example
 * countPreScript(tally, 'skips', true)   // => 0 (pnpm 8, Yarn 2 and later)
 * countPreScript(tally, 'unknown', true) // => 1, and tally.uncertain is now true
 */
function countPreScript(
  tally: PreScriptTally,
  run: PreScriptRun,
  hasScript: boolean,
): number {
  if (!hasScript || run === 'skips') return 0
  // A script that may run is counted rather than hidden, and the note says it may not.
  if (run === 'unknown') tally.uncertain = true
  return 1
}

/**
 * Reads a delegated script (`npm run dev:next`) one level deeper; its `pre<name>` script counts as one more statement before a `next dev` it reaches when the delegating manager runs pre scripts ({@link countPreScript}).
 *
 * @returns What the delegated script runs.
 * @throws {@link UnreadScriptError} When {@link enterDelegation} cannot resolve the delegation or the script leaves the grammar.
 * @example
 * readDelegatedLine('dev:next', 'npm', scope, tally) // => { runsNextDev: true, statementsBefore: 2, environmentNames: [] } for "prisma generate && next dev" with a predev:next script
 */
function readDelegatedLine(
  name: string,
  manager: string,
  scope: LineScope,
  tally: PreScriptTally,
): LineReading {
  const delegation = enterDelegation(name, manager, scope)
  const reading = readLine(delegation.script, delegation.scope, tally)
  if (!reading.runsNextDev) return reading
  const preScript = countPreScript(
    tally,
    tally.rules.byManager.get(manager) ?? 'unknown',
    typeof scope.scripts?.[`pre${name}`] === 'string',
  )
  return { ...reading, statementsBefore: reading.statementsBefore + preScript }
}

/**
 * Reads one statement: environment settings alone, the `next dev` statement, a delegation or a `concurrently` that reaches `next dev`, or a preparation statement (any other program, `next build` included).
 *
 * @throws {@link UnreadScriptError} For what {@link readCommandRunner} refuses and for every form the shared grammar cannot read.
 * @example
 * readStatement(['prisma', 'generate'], scope, tally) // => { kind: 'preparation' }
 * readStatement(['A=1', 'next', 'dev'], scope, tally) // => { kind: 'next-dev', words: [], statementsBefore: 0, environmentNames: ['A'], runsBesideOthers: false }
 */
function readStatement(
  words: readonly string[],
  scope: LineScope,
  tally: PreScriptTally,
): StatementReading {
  if (words[0] === 'export')
    return { kind: 'environment', names: readExportNames(words, scope) }
  const prefix = splitEnvironmentPrefix(words, scope.windows)
  // Assignments alone set variables of the line; they prepare nothing.
  if (prefix.program.length === 0)
    return { kind: 'environment', names: prefix.names }
  const nextWords = nextArguments(prefix.program, scope)
  if (nextWords) return nextStatementOf(nextWords, prefix.names)
  if (COMMAND_RUNNER_PROGRAMS.has(prefix.program[0]!))
    return readCommandRunner(prefix, scope, tally)
  const name = delegatedScriptName(prefix.program)
  if (name === undefined) return { kind: 'preparation' }
  const delegated = readDelegatedLine(name, prefix.program[0]!, scope, tally)
  // A delegation that never reaches `next dev` is one preparation statement of this line.
  if (!delegated.runsNextDev) return { kind: 'preparation' }
  return {
    ...delegated,
    kind: 'next-dev',
    environmentNames: [...prefix.names, ...delegated.environmentNames],
  }
}

/** Reads the words after `next`: its `dev` command, or another one such as `next build`, which prepares. Called by {@link readStatement}. @example nextStatementOf(['build'], []) // => { kind: 'preparation' } */
function nextStatementOf(
  nextWords: readonly string[],
  environmentNames: string[],
): StatementReading {
  const words = nextDevWords(nextWords)
  if (!words) return { kind: 'preparation' }
  return {
    kind: 'next-dev',
    words,
    statementsBefore: 0,
    environmentNames,
    runsBesideOthers: false,
  }
}

/**
 * Reads a command runner: a `concurrently` whose quoted commands hold one `next dev`; every other runner starts its commands by pattern or in an order the text does not tell.
 *
 * @throws {@link UnreadScriptError} For another runner, a flag or a reference (`npm:dev`), and for no or several `next dev`.
 * @example
 * readCommandRunner({ names: [], program: ['concurrently', 'next dev --turbopack', 'node worker.js'] }, scope, tally) // => { kind: 'next-dev', words: ['--turbopack'], runsBesideOthers: true, … }
 */
function readCommandRunner(
  { names, program }: { names: string[]; program: string[] },
  scope: LineScope,
  tally: PreScriptTally,
): StatementReading {
  const [runner, ...commands] = program
  // A quoted command holds a blank; what else stands there is a flag, a name or a reference.
  if (runner !== 'concurrently' || commands.some((text) => !/\s/.test(text)))
    throw new UnreadScriptError()
  const inner = concurrentCommandScope(scope)
  const [found, ...others] = commands
    .map((command) => readLine(command, inner, tally))
    .filter((reading) => reading.runsNextDev)
  if (!found || others.length > 0) throw new UnreadScriptError()
  return {
    ...found,
    kind: 'next-dev',
    environmentNames: [...names, ...found.environmentNames],
    runsBesideOthers: true,
  }
}

/**
 * Reads a script line statement by statement up to the first `next dev`, counting the statements before it and collecting the environment names it is given.
 *
 * @throws {@link UnreadScriptError} When the tokenizer refuses the line, a statement leaves the grammar or the shared statement budget runs out (F550).
 * @example
 * readLine('prisma generate && A=1 next dev', scope, tally) // => { runsNextDev: true, statementsBefore: 1, environmentNames: ['A'] }
 */
function readLine(
  line: string,
  scope: LineScope,
  tally: PreScriptTally,
): LineReading {
  const statements = tokenizeDevelopmentScript(
    line,
    scope.windows,
    scope.yarnBerry,
  )
  scope.budget.remaining -= statements.length
  if (scope.budget.remaining < 0) throw new UnreadScriptError([], 'too-long')
  let statementsBefore = 0
  const environmentNames: string[] = []
  // Statements after the first `next dev` never run before it, so the walk ends there.
  for (const words of statements) {
    const statement = readStatement(words, scope, tally)
    if (statement.kind === 'environment')
      environmentNames.push(...statement.names)
    else if (statement.kind === 'preparation') statementsBefore += 1
    else
      return {
        ...statement,
        runsNextDev: true,
        statementsBefore: statementsBefore + statement.statementsBefore,
        environmentNames: [...environmentNames, ...statement.environmentNames],
      }
  }
  return { runsNextDev: false }
}

/** The `dev` script of a project, read up to the one `next dev` it starts. */
export type NextDevScript =
  | { state: 'absent' }
  | {
      state: 'unread'
      /** The script's own text, where `package.json` could be read; it is never quoted. */
      text?: string
      /** The project's other scripts that the text names, by name or by pattern. */
      named?: readonly NamedScript[]
    }
  | {
      state: 'read'
      nextDev: NextDevCommand
      /** Whether the project has a `predev` script, and which package managers run such scripts. */
      hasPreScript: boolean
      tally: PreScriptTally
    }

/**
 * Follows the project's own `dev` script to the one `next dev` it starts, as text and with the grammar of {@link readDeclaredDevelopmentPort}.
 *
 * Why it exists: what a run leaves out of that script and which bundler the script chooses are read from the same command. Called by {@link readNextDevPreparation}, {@link settleNextPackage} and {@link nextBundlerOfApp}.
 *
 * @param workspace - The folder that holds `package.json`.
 * @param platform - The platform whose shell runs the script; tests set it to read the Windows meaning on any host.
 * @returns
 * - `read` with the command, for a script that starts one `next dev` directly, through other scripts or through `concurrently`
 * - `absent` for a project without a `dev` script
 * - `unread` for a `package.json` or a script that cannot be read, and for a script that starts none or several, with the script's text where there is one and the scripts it names
 * @example
 * await readNextDevScript('/repo') // => { state: 'read', nextDev: { words: ['--turbopack'], … }, … } for "npm run dev:web" with "dev:web": "next dev --turbopack"
 */
export async function readNextDevScript(
  workspace: string,
  platform: NodeJS.Platform = process.platform,
): Promise<NextDevScript> {
  const file = await readProjectFile(join(workspace, 'package.json'))
  // An absent, unreadable, oversized or irregular package.json cannot be read.
  const manifest =
    typeof file === 'string' ? packageManifestOf(file) : undefined
  if (!manifest) return { state: 'unread' }
  const { scripts = {}, packageManager } = manifest
  const { dev } = scripts
  if (typeof dev !== 'string' || dev.trim() === '') return { state: 'absent' }
  const folders = await projectMarkerFolders(workspace)
  const scope = devScriptScope(
    scripts,
    await isBunProject(folders, packageManager),
    platform === 'win32',
    await isYarnBerryProject(folders, packageManager),
  )
  const tally: PreScriptTally = {
    rules: await readPreScriptRules(folders, packageManager),
    uncertain: false,
  }
  const reading = readableLine(dev, scope, tally)
  if (!reading?.runsNextDev)
    return {
      state: 'unread',
      text: dev,
      named: scriptsNamedIn({ name: 'dev', text: dev }, scripts),
    }
  return {
    state: 'read',
    nextDev: reading,
    hasPreScript: typeof scripts.predev === 'string',
    tally,
  }
}

/** Parses a `package.json`; nothing for a text that is no manifest. Called by {@link readNextDevScript}. @example packageManifestOf('{') // => undefined */
function packageManifestOf(
  text: string,
): z.infer<typeof packageManifestSchema> | undefined {
  try {
    return packageManifestSchema.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

/** Reads a script line, or nothing where it leaves the grammar. Called by {@link readNextDevScript}. @example readableLine('next dev | cat', scope, tally) // => undefined */
function readableLine(
  line: string,
  scope: LineScope,
  tally: PreScriptTally,
): LineReading | undefined {
  // A Bun project runs its scripts with Bun Shell on Windows, whatever the script says (D75).
  if (scope.windows && scope.bun) return undefined
  try {
    return readLine(line, scope, tally)
  } catch (error) {
    if (error instanceof UnreadScriptError) return undefined
    throw error
  }
}

/**
 * Reads what Codebook leaves out of the project's own `dev` script when it starts `next dev` itself: the statements before `next dev`, the pre scripts the package manager runs before them (`predev`, a delegated script's `pre<name>`), and the environment settings given to `next dev`.
 *
 * Why it exists: Codebook never runs the dev script, so a preparation step (`prisma generate && next dev`) or an environment setting (`NODE_OPTIONS=… next dev`) the project relies on is silently missing from Codebook's run; `codebook_status` names it before a start. Called by {@link readRepositoryAdapterReadiness} and {@link describeNextLaunchFailure}.
 * The script is read as text, never run, with the grammar of {@link readDeclaredDevelopmentPort}: the same tokenizer, launchers, delegations, shells and statement budget. Statements before `next dev` that the port grammar does not read (`prisma generate`) are counted, not refused; `concurrently`, `npm-run-all`, `run-p`, `run-s`, an unresolved delegation, a script that never reaches `next dev` and any form the tokenizer refuses make the reading `unknown`. A pre script counts only when the manager that runs it runs pre scripts, by {@link readPreScriptRules}: the project's manager for `predev`, the delegating program for a `pre<name>`. Environment values are never kept.
 *
 * @param workspace - The workspace root that holds `package.json`.
 * @param platform - The platform whose shell runs the script (`cmd` on `win32`, `sh` elsewhere); tests set it to read the Windows meaning on any host.
 * @returns The preparation and whether a counted pre script may not run:
 * - `{ status: 'none' }` for a plain `next dev`, or no `dev` script
 * - `{ status: 'skipped', statements: n }` when `n` statements (each counted pre script as one) run before `next dev`, with `preScriptUncertain` when a counted pre script's manager or its version is unknown
 * - `{ status: 'unknown' }` when `package.json` or the script could not be read
 * - `envSettings` beside `none` or `skipped` when `next dev` is given environment settings Codebook does not apply, by name only (`PORT` and `TURBOPACK` are applied, so never listed)
 * @example
 * await readNextDevPreparation('/repo') // => { preparation: { status: 'skipped', statements: 1 }, preScriptUncertain: false } for "prisma generate && next dev"
 * await readNextDevPreparation('/repo') // => { preparation: { status: 'none' }, preScriptUncertain: false } for a predev script and "next dev" in a pnpm 8 project
 * await readNextDevPreparation('/repo') // => { preparation: { status: 'skipped', statements: 1 }, preScriptUncertain: true } for the same scripts with no packageManager and no lockfile
 */
export async function readNextDevPreparation(
  workspace: string,
  platform: NodeJS.Platform = process.platform,
): Promise<NextDevPreparationReading> {
  const script = await readNextDevScript(workspace, platform)
  // Without a dev script there is nothing Codebook leaves out.
  if (script.state === 'absent')
    return { preparation: { status: 'none' }, preScriptUncertain: false }
  // What `concurrently` starts beside `next dev` may prepare something, and nothing tells which comes first.
  if (script.state === 'unread' || script.nextDev.runsBesideOthers)
    return UNKNOWN_READING
  const { nextDev, tally } = script
  // The project's own manager runs `predev` when the learner starts `dev`.
  const statements =
    nextDev.statementsBefore +
    countPreScript(tally, tally.rules.project, script.hasPreScript)
  // Only settings Codebook really does not apply are listed.
  const envSettings = [...new Set(nextDev.environmentNames)].filter(
    (name) => !APPLIED_ENVIRONMENT_NAMES.has(name),
  )
  const environment = envSettings.length > 0 ? { envSettings } : {}
  return {
    preparation:
      statements > 0
        ? { status: 'skipped', statements, ...environment }
        : { status: 'none', ...environment },
    preScriptUncertain: tally.uncertain,
  }
}
