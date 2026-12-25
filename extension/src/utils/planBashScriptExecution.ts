import {
  access,
  constants as fsConstants,
  readFile,
  realpath,
} from 'node:fs/promises'
import { delimiter, isAbsolute, join, relative } from 'node:path'

import type { BashScriptConfiguration } from '../bashScriptConfigSchemas'
import { BASH_SCRIPT_FILE_LIMIT_BYTES } from '../constants'
import { StudyError } from '../errors'

import { checkDeclaredStops } from './checkDeclaredStops'
import { describeBashLine } from './describeBashLine'
import { findBashDebugConflict } from './findBashDebugConflict'
import { formatCliArgsForModal } from './formatRustBinArgsForModal'
import { isShellSource } from './isShellSource'
import type { CheckedRustStop } from './planRustTestExecution'
import { readBashFirstLine } from './readBashFirstLine'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { scanBashLines } from './scanBashLines'
import { type CheckedRustBinCwd, verifyRustBinCwd } from './verifyRustBinCwd'

/** Why a `bash-script` declaration is refused, as `details.reason`. */
type BashRefusalReason =
  | 'script-file'
  | 'interpreter'
  | 'debugger-conflict'
  | 'stop-file'
  | 'stop-line'

/** A checked `bash-script` declaration: files of the repository with the declared bytes, and lines Bash can pause on. */
export type BashScriptPlan = {
  workspace: string
  script: {
    /** Under the name the project uses, which may be a link: what is started, only while it still leads to the checked file. */
    path: string
    realPath: string
    identity: FileIdentity
  }
  /** That name relative to the folder of the run, as a learner types it to run the file, so never without a `/`: what the script reads in `$0`, by which it may find its own folder. */
  scriptName: string
  /** The Bash the first line names, found on this machine. */
  bash: string
  bashOptions: string[]
  firstLine: string
  cwd: CheckedRustBinCwd
  stops: CheckedRustStop[]
  /** The arguments as the learner is asked about them, secrets masked. */
  argsPreview: string
}

/** Builds a `BASH_SCRIPT_SOURCE_REFUSED`; the learner was not asked and nothing ran. */
function refusal(
  reason: BashRefusalReason,
  message: string,
  details: Record<string, unknown>,
): StudyError {
  return new StudyError(
    'BASH_SCRIPT_SOURCE_REFUSED',
    /Nothing was .*run\.$/.test(message)
      ? message
      : `${message} Nothing was run.`,
    undefined,
    undefined,
    undefined,
    { reason, sideEffects: 'none', ...details },
  )
}

/** Finds a program as the system would: a path as it is, a name on `PATH`. */
async function findExecutable(
  program: string,
  searchPath: string,
): Promise<string | undefined> {
  const candidates = isAbsolute(program)
    ? [program]
    : searchPath
        .split(delimiter)
        .filter(isAbsolute)
        .map((folder) => join(folder, program))
  for (const candidate of candidates) {
    const isExecutable = await access(candidate, fsConstants.X_OK).then(
      () => true,
      () => false,
    )
    if (isExecutable) return candidate
  }
  return undefined
}

/** Refuses a file whose own traps or options the debugger would change. */
function assertDebuggable(path: string, text: string): void {
  const conflict = findBashDebugConflict(text, scanBashLines(text))
  if (!conflict) return
  throw refusal(
    'debugger-conflict',
    `"${path}" line ${conflict.line} ${conflict.what}. Codebook's Bash debugger is itself a trap that functions inherit, so the script would not behave as it does alone. Explain a script or a file without it.`,
    { path, line: conflict.line },
  )
}

/** Reads the script and the Bash its first line names. */
async function checkScript(
  root: string,
  path: string,
  searchPath: string,
): Promise<
  Pick<BashScriptPlan, 'script' | 'bash' | 'bashOptions' | 'firstLine'>
> {
  const realPath = await resolveOwnedRepositoryFile(root, path)
  // Before the read, so a change during it is seen when the script starts.
  const identity = realPath && readFileIdentity(realPath)
  if (!realPath || !identity)
    throw refusal(
      'script-file',
      `Script "${path}" is no file inside the opened repository.`,
      { path },
    )
  if (identity.size > BigInt(BASH_SCRIPT_FILE_LIMIT_BYTES))
    throw refusal(
      'script-file',
      `Script "${path}" has more than ${BASH_SCRIPT_FILE_LIMIT_BYTES} bytes.`,
      { path },
    )
  const text = await readFile(realPath, 'utf8')
  const [firstLine = ''] = text.split(/\r?\n/, 1)
  const named = readBashFirstLine(firstLine)
  if ('refusal' in named)
    throw refusal('interpreter', `"${path}" ${named.refusal}.`, { path })
  const bash = await findExecutable(named.interpreter, searchPath)
  if (bash === undefined)
    throw refusal(
      'interpreter',
      `"${path}" starts with "${firstLine}", but this machine has no ${named.interpreter} to run it with.`,
      { path },
    )
  assertDebuggable(path, text)
  return {
    script: { path: join(root, path), realPath, identity },
    bash,
    bashOptions: named.options,
    firstLine,
  }
}

/** Refuses a stop on a line Bash does not pause on, with the line to use. */
function assertPausingLine(stop: CheckedRustStop, text: string): void {
  const lines = scanBashLines(text)
  // A reading that did not end clean says nothing; the run tells.
  if (!lines) return
  const why = describeBashLine(stop.line, lines[stop.line - 1])
  if (why)
    throw refusal(
      'stop-line',
      `Stop ${stop.index} cannot pause: "${stop.citedPath}" ${why}.`,
      { path: stop.citedPath, line: stop.line, stopIndex: stop.index },
    )
}

/** Checks that every stop is a line of a cited Bash file. */
async function checkStops(
  root: string,
  configuration: BashScriptConfiguration,
  signal: AbortSignal,
): Promise<CheckedRustStop[]> {
  const refuse = (
    message: string,
    details: Record<string, unknown>,
  ): StudyError => refusal('stop-file', message, details)
  const stops = await checkDeclaredStops(root, configuration, signal, refuse)
  const checked = new Set<string>()
  for (const stop of stops) {
    const text = await readFile(stop.realPath, 'utf8')
    if (!isShellSource(stop.citedPath, text))
      throw refuse(
        `Stop ${stop.index} lies in "${stop.citedPath}", which is no Bash file.`,
        { path: stop.citedPath },
      )
    if (!checked.has(stop.realPath)) assertDebuggable(stop.citedPath, text)
    checked.add(stop.realPath)
    assertPausingLine(stop, text)
  }
  return stops
}

/**
 * Checks a `bash-script` declaration against the repository and this machine before the learner is asked.
 *
 * Why it exists: everything that would make a stop unreachable, or the script behave otherwise than alone, is refused here with the line and what to do, before a dialog opens or a line of the script runs.
 * Called by {@link OwnedBashScriptRun}.
 *
 * @param input - The opened repository's root, the parsed declaration, the environment the script will get, the hider of private folders and the signal that ends the checks.
 * @returns The checked plan.
 * @throws `BASH_SCRIPT_SOURCE_REFUSED` with a {@link BashRefusalReason}, or `SOURCE_CHANGED`.
 * @example (await planBashScriptExecution(input)).bash // => '/bin/bash'
 */
export async function planBashScriptExecution(input: {
  workspace: string
  configuration: BashScriptConfiguration
  environment: NodeJS.ProcessEnv
  hideRoots: (text: string) => string
  signal: AbortSignal
}): Promise<BashScriptPlan> {
  const { configuration, signal } = input
  signal.throwIfAborted()
  const root = await realpath(input.workspace)
  const script = await checkScript(
    root,
    configuration.script,
    input.environment.PATH ?? '',
  )
  const cwd = await verifyRustBinCwd(
    root,
    configuration.cwd,
    'BASH_SCRIPT_SOURCE_REFUSED',
  )
  const stops = await checkStops(root, configuration, signal)
  const fromCwd = relative(cwd.realPath, script.script.path)
  return {
    ...script,
    workspace: root,
    // The system runs `./check`, never `check`; `${0%/*}` of a name without a `/` is that name, and no folder.
    scriptName: fromCwd.includes('/') ? fromCwd : `./${fromCwd}`,
    cwd,
    stops,
    argsPreview: formatCliArgsForModal(configuration.args, input.hideRoots, {
      errorCode: 'BASH_SCRIPT_SOURCE_REFUSED',
    }),
  }
}
