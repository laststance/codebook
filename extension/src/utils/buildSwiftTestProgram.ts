import {
  access,
  constants as fsConstants,
  mkdir,
  readFile,
} from 'node:fs/promises'
import { join } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  SWIFT_COMMAND_MAX_LINE_BYTES,
  SWIFT_COMMAND_MAX_STDOUT_BYTES,
  SWIFT_TEST_BUILD_FAILURE_LINES,
  SWIFT_TEST_BUILD_TIMEOUT_MS,
} from '../constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import type { SwiftTestPlan } from './planSwiftTestExecution'
import { type FileIdentity, readFileIdentity } from './readFileIdentity'
import type { SwiftCompilePlan } from './readSwiftcArguments'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import { shortenRustCapturePaths } from './rustRunnerRecordShared'
import { swiftBuildError } from './swiftBuildError'

/** The program Codebook built from the recorded command. */
type BuiltSwiftTestProgram = {
  executable: string
  /** The file as it was built; the adapter starts the path only while it still names that file. */
  executableIdentity: FileIdentity
}

/** What {@link buildSwiftTestProgram} needs. */
type BuildSwiftTestInput = {
  plan: SwiftTestPlan
  compile: SwiftCompilePlan
  /** The recorded environment of the `swiftc` call. */
  environment: Readonly<Record<string, string>>
  /** The run's private folder, which receives the program, its debug information and every temporary file. */
  folder: string
  signal: AbortSignal
}

/**
 * Refuses a run whose test or stops lie in files the command does not compile: they could never bind.
 * Called by {@link OwnedSwiftTestRun} with the recorded call, before the command goes on.
 * @param plan - The checked declaration.
 * @param compile - The recorded compile.
 * @throws `SWIFT_TEST_BUILD_FAILED` with `source-not-compiled`.
 * @example assertSourcesCompiled(plan, compile) // throws 'The command does not compile "Sources/App.swift". …'
 */
export function assertSourcesCompiled(
  plan: SwiftTestPlan,
  compile: SwiftCompilePlan,
): void {
  for (const file of [plan.test, ...plan.stops])
    if (!compile.sources.includes(file.realPath))
      throw swiftBuildError(
        'source-not-compiled',
        `The command does not compile "${file.declaredPath}", so nothing in that file can pause. Nothing was compiled, and the test did not run.`,
        { path: file.declaredPath },
      )
}

/** The error lines of a failed compile, or its last lines, without the private folder's name. */
function compilerSays(
  end: RustCommandEnd,
  paths: { workspace: string; folders: readonly string[] },
): string {
  const errors = end.stderrTail.filter((line) => /(?:^|\s)error:/.test(line))
  const lines = errors.length > 0 ? errors : end.stderrTail
  return lines
    .slice(-SWIFT_TEST_BUILD_FAILURE_LINES)
    .map((line) => shortenRustCapturePaths(line, paths))
    .join(' | ')
}

/** Turns an unclean end of the compile into the run's refusal. */
function assertCompiled(end: RustCommandEnd, says: string): void {
  const details = { cleanupConfirmed: end.treeEnded }
  if (end.ending === 'cancelled')
    throw swiftBuildError(
      'cancelled',
      'The compile of the test program was cancelled; the test did not run.',
      details,
    )
  if (end.ending === 'timeout')
    throw swiftBuildError(
      'timeout',
      `The compile of the test program did not finish within ${SWIFT_TEST_BUILD_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s; the test did not run.`,
      details,
    )
  if (!end.treeEnded)
    throw swiftBuildError(
      'cleanup-unconfirmed',
      'Codebook could not confirm that every process of the compile ended; the test did not run.',
      details,
    )
  if (end.ending !== 'exited' || end.exit?.code !== 0)
    throw swiftBuildError(
      'build-error',
      `\`swiftc\` failed to compile the test program${says ? `: ${says}` : '.'}`,
      details,
    )
}

/** Reads every cited file again: the program must hold the lines the article shows. */
async function assertSourcesUnchanged(plan: SwiftTestPlan): Promise<void> {
  for (const file of [plan.test, ...plan.stops]) {
    const bytes = await readFile(file.realPath).catch(() => undefined)
    if (!bytes || sha256(bytes) !== file.hash)
      throw swiftBuildError(
        'source-changed',
        `"${file.declaredPath}" changed while the test program was compiled, so the program may not hold the cited lines; the test did not run.`,
        { path: file.declaredPath },
      )
  }
}

/** Says whether a file can be read, and for a program, run. */
function isUsable(path: string, mode: number): Promise<boolean> {
  return access(path, mode).then(
    () => true,
    () => false,
  )
}

/**
 * Compiles the recorded command once with `-g -Onone` into the run's private folder and checks that the program and its debug information are there.
 *
 * Why it exists: the project's command builds without debug information, and `swiftc` can write module files into the folder it works in; compiled from a folder of Codebook's own with `-working-directory`, the repository stays as it is.
 * Called by {@link OwnedSwiftTestRun} after {@link recordSwiftCommand}.
 *
 * @param input - The checked declaration, the recorded compile and the private folder.
 * @param deps - Stand-ins for tests.
 * @returns The program and its identity.
 * @throws `SWIFT_TEST_BUILD_FAILED` with the reason.
 * @example
 * ```ts
 * await buildSwiftTestProgram({ plan, compile, environment, folder, signal })
 * // => { executable: '/private/var/…/codebook-swift-x/build/tests', executableIdentity: { dev, ino, size, mtimeNs } }
 * ```
 */
export async function buildSwiftTestProgram(
  input: BuildSwiftTestInput,
  deps: { spawner?: BuildSpawner; clock?: BuildClock } = {},
): Promise<BuiltSwiftTestProgram> {
  const { plan, compile, folder } = input
  const buildFolder = join(folder, 'build')
  await mkdir(buildFolder, { mode: 0o700 })
  const executable = join(buildFolder, compile.programName)
  const end = await runRustCommand({
    executable: '/usr/bin/xcrun',
    arguments: [
      'swiftc',
      ...compile.flags,
      ...compile.sources,
      // Last, so they win over a flag of the command.
      '-g',
      '-Onone',
      '-working-directory',
      compile.cwd,
      '-o',
      executable,
    ],
    cwd: buildFolder,
    environment: { ...input.environment, TMPDIR: folder },
    timeoutMs: SWIFT_TEST_BUILD_TIMEOUT_MS,
    signal: input.signal,
    maxLineBytes: SWIFT_COMMAND_MAX_LINE_BYTES,
    maxStdoutBytes: SWIFT_COMMAND_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    ...deps,
  })
  assertCompiled(
    end,
    compilerSays(end, { workspace: plan.workspace, folders: [folder] }),
  )
  await assertSourcesUnchanged(plan)
  const executableIdentity = readFileIdentity(executable)
  if (!executableIdentity || !(await isUsable(executable, fsConstants.X_OK)))
    throw swiftBuildError(
      'build-error',
      '`swiftc` ended without an error and left no program; the test did not run.',
    )
  const debugInformation = join(
    `${executable}.dSYM`,
    'Contents',
    'Resources',
    'DWARF',
    compile.programName,
  )
  // Without it every stop stays unbound, and the debugger does not say why.
  if (!(await isUsable(debugInformation, fsConstants.R_OK)))
    throw swiftBuildError(
      'debug-info-missing',
      '`swiftc -g` wrote no debug information (`.dSYM`) for the test program, so nothing in it can pause; the test did not run.',
    )
  return { executable, executableIdentity }
}
