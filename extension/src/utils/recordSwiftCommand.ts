import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { delimiter } from 'node:path'

import {
  MILLISECONDS_PER_SECOND,
  SWIFT_COMMAND_MAX_LINE_BYTES,
  SWIFT_COMMAND_MAX_STDOUT_BYTES,
  SWIFT_COMMAND_RECORD_MAX_BYTES,
  SWIFT_COMMAND_RECORD_POLL_MS,
  SWIFT_COMMAND_RECORD_TIMEOUT_MS,
} from '../constants'
import type { StudyError } from '../errors'

import type { BuildClock, BuildSpawner } from './buildProcessTypes'
import type { SwiftCommandRecorder } from './compileSwiftCommandRecorder'
import type { SwiftCompilePlan } from './readSwiftcArguments'
import { runRustCommand, type RustCommandEnd } from './runRustCommand'
import {
  parseRustRunnerRecords,
  type RustRunnerRecord,
} from './rustRunnerRecordShared'
import { sleepUntilAborted } from './sleepUntilAborted'
import {
  swiftBuildError,
  type SwiftBuildFailureReason,
} from './swiftBuildError'

/** How the project's command builds and starts its test program. */
export type RecordedSwiftCommand = {
  compile: SwiftCompilePlan
  /** The environment of the `swiftc` call, as the command set it. */
  compileEnvironment: Record<string, string>
  /** How the command starts the program: its arguments, folder and environment. */
  launch: { args: string[]; cwd: string; environment: Record<string, string> }
}

/** What {@link recordSwiftCommand} needs. */
type RecordSwiftCommandInput = {
  /** Canonical path of the project's command. */
  command: string
  workspace: string
  recorder: SwiftCommandRecorder
  /** The allowlisted environment ({@link buildSwiftEnvironment}) with the run's developer directory. */
  environment: Readonly<Record<string, string>>
  signal: AbortSignal
  /** Reads and checks the recorded `swiftc` call; what it throws refuses the run before the command goes on. */
  readCompile(call: {
    cwd: string
    argv: readonly string[]
  }): Promise<SwiftCompilePlan>
}

/** What each word the recorder refuses with means to the learner, in sentences. */
const RECORDER_REFUSALS: Readonly<Record<string, (detail: string) => string>> =
  {
    'unsupported-tool': (tool) =>
      `The command calls \`${tool}\`, and Codebook follows only a command that calls \`swiftc\` itself. A test of a package needs no command: declare it with adapter "swift-package".`,
    'output-in-repository': (output) =>
      `The command writes the program to \`${output}\`, inside the repository, where Codebook writes nothing. A command that builds into a new temporary folder (\`mktemp -d\`) works.`,
    'output-exists': (output) =>
      `The command writes the program over the existing file \`${output}\`, which Codebook leaves as it is. A command that builds into a new temporary folder (\`mktemp -d\`) works.`,
    'output-folder': (output) =>
      `Codebook could not write to the place the command gives the program (\`${output}\`).`,
  }

/** The last sentence of every refusal here: the recorder compiles and runs nothing. */
const NOTHING_RAN = 'Nothing was compiled, and the test did not run.'

/** Says whether a word the recorder wrote is one of this module's refusals. */
function isRecorderRefusal(word: string): word is SwiftBuildFailureReason {
  return Object.hasOwn(RECORDER_REFUSALS, word)
}

/** Turns the recorder's `refused` record into the run's refusal. */
function recorderRefusal([, reason = '', detail = '']: readonly string[]) {
  return isRecorderRefusal(reason)
    ? swiftBuildError(
        reason,
        `${RECORDER_REFUSALS[reason]?.(detail) ?? ''} ${NOTHING_RAN}`,
        { detail },
      )
    : swiftBuildError(
        'recorder-failed',
        `Codebook's recorder wrote a record it does not know. ${NOTHING_RAN}`,
      )
}

/** The records of one role, in the order they were written. */
function recordsOf(
  records: readonly RustRunnerRecord[],
  role: 'swiftc' | 'program' | 'refused',
): RustRunnerRecord[] {
  return records.filter((record) => record.argv[0] === role)
}

/** Reads a small file whole; `undefined` when it is gone or larger than Codebook's own files are. */
async function readSmallFile(path: string): Promise<Buffer | undefined> {
  const size = await stat(path).then(
    (status) => status.size,
    () => Number.POSITIVE_INFINITY,
  )
  return size > SWIFT_COMMAND_RECORD_MAX_BYTES
    ? undefined
    : readFile(path).catch(() => undefined)
}

/** Reads the recorder's file; `undefined` while a record is being written or the file is over its bound. */
async function readRecords(
  recordFile: string,
): Promise<RustRunnerRecord[] | undefined> {
  const bytes = await readSmallFile(recordFile)
  return bytes && parseRustRunnerRecords(bytes)
}

/** Takes the recorder's folder off a recorded environment's `PATH`, so neither `swiftc` nor the test sees it. */
function withoutRecorder(
  environment: Readonly<Record<string, string>>,
  toolsFolder: string,
): Record<string, string> {
  const path = environment.PATH?.split(delimiter)
    .filter((folder) => folder !== toolsFolder)
    .join(delimiter)
  return { ...environment, ...(path === undefined ? {} : { PATH: path }) }
}

/** Refuses a command that selects other developer tools than the run's: the debugger reads the debug information of its own compiler. */
function assertSameTools(
  called: Readonly<Record<string, string>>,
  given: Readonly<Record<string, string>>,
): void {
  if (called.DEVELOPER_DIR === given.DEVELOPER_DIR && !called.TOOLCHAINS) return
  throw swiftBuildError(
    'unsupported-tool',
    `The command selects its own developer tools (\`DEVELOPER_DIR\` or \`TOOLCHAINS\`), and Codebook compiles and debugs with the ones \`xcode-select -p\` names. ${NOTHING_RAN}`,
    { detail: 'DEVELOPER_DIR' },
  )
}

/** What the watch of the records learned. */
type WatchedRecords = {
  compile?: { plan: SwiftCompilePlan; environment: Record<string, string> }
  program?: RustRunnerRecord
  refusal?: unknown
}

/**
 * Follows the recorder's file through the one order it may take: one `swiftc` call, its acceptance, the start of the program.
 * Created by {@link recordSwiftCommand} for one command.
 * @example await new SwiftRecordWatch(input).step() // => true once nothing more is awaited
 */
class SwiftRecordWatch {
  readonly seen: WatchedRecords = {}

  constructor(private readonly input: RecordSwiftCommandInput) {}

  /**
   * Reads the file once and acts on what is new.
   * @returns `true` once the command need not go on: the program was started, or the run is refused.
   */
  async step(): Promise<boolean> {
    const records = await readRecords(this.input.recorder.recordFile)
    if (!records) return false
    const [refused] = recordsOf(records, 'refused')
    const [call, second] = recordsOf(records, 'swiftc')
    const [program] = recordsOf(records, 'program')
    if (refused) return this.refuse(recorderRefusal(refused.argv))
    if (second)
      return this.refuse(
        swiftBuildError(
          'several-compiles',
          `The command calls \`swiftc\` more than once. This version of Codebook supports a command that builds its tests with one call. ${NOTHING_RAN}`,
        ),
      )
    if (call && !this.seen.compile) return this.accept(call)
    if (program) this.seen.program = program
    return program !== undefined
  }

  /** Checks the recorded call and lets the command go on to the start of its program. */
  private async accept(call: RustRunnerRecord): Promise<boolean> {
    try {
      assertSameTools(call.environment, this.input.environment)
      const plan = await this.input.readCompile({
        cwd: call.cwd,
        argv: call.argv.slice(1),
      })
      this.seen.compile = { plan, environment: call.environment }
      await writeFile(this.input.recorder.acceptedFile, '', {
        flag: 'wx',
        mode: 0o600,
      })
      return false
    } catch (error) {
      return this.refuse(error)
    }
  }

  private refuse(refusal: unknown): true {
    this.seen.refusal = refusal
    return true
  }
}

/** The refusal of a command that ended, or ran out of time, before it started the program it built. */
function unfinishedCommand(
  end: RustCommandEnd,
  hasCompiled: boolean,
): StudyError {
  const details = { cleanupConfirmed: end.treeEnded }
  if (end.ending === 'cancelled')
    return swiftBuildError(
      'cancelled',
      `The run was stopped while Codebook read how the command builds its tests. ${NOTHING_RAN}`,
      details,
    )
  if (end.ending === 'timeout')
    return swiftBuildError(
      'timeout',
      `The command did not start its test program within ${SWIFT_COMMAND_RECORD_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s, although Codebook compiles nothing meanwhile. ${NOTHING_RAN}`,
      details,
    )
  const lastLine = end.stderrTail.at(-1)
  const says = lastLine ? ` Its last error line: ${lastLine}` : ''
  return hasCompiled
    ? swiftBuildError(
        'program-not-started',
        `The command called \`swiftc\` and ended without starting the program it builds. ${NOTHING_RAN}${says}`,
        details,
      )
    : swiftBuildError(
        'swiftc-not-called',
        `The command ended without calling \`swiftc\` by its name, so Codebook cannot read how it builds its tests. If it names the compiler by its full path, it may have built and run them by itself, outside the debugger.${says}`,
        details,
      )
}

/**
 * Removes the copy of the recorder from the place the command gave its program, unless the command did; a file that is not the recorder stays.
 * Called by {@link recordSwiftCommand} once the command's processes ended.
 */
async function removePlacedRecorder(
  output: string,
  recorder: string,
): Promise<void> {
  const [placed, own] = await Promise.all([
    readSmallFile(output),
    readSmallFile(recorder),
  ])
  if (placed && own?.equals(placed)) await rm(output, { force: true })
}

/**
 * Runs the project's command with Codebook's recorder in place of `swiftc` and reads how it builds and starts its test program; the command ends at that start, so nothing is compiled and nothing after it runs.
 *
 * Why it exists: only the project's command knows which files, flags, arguments and variables its tests take, and Codebook adds the debug information the command does not.
 * Called by {@link OwnedSwiftTestRun} once the learner confirmed.
 *
 * @param input - The command, the recorder ({@link compileSwiftCommandRecorder}), the environment and the check of the recorded call.
 * @param deps - Stand-ins for tests.
 * @returns How to compile and how to start the program.
 * @throws `SWIFT_TEST_BUILD_FAILED` with the reason; what `readCompile` throws.
 * @example
 * ```ts
 * const recorded = await recordSwiftCommand({ command: '/repo/scripts/unit-tests', … })
 * // => { compile: { sources: […], flags: ['-wmo'], … }, launch: { args: [], cwd: '/repo', environment } }
 * ```
 */
export async function recordSwiftCommand(
  input: RecordSwiftCommandInput,
  deps: { spawner?: BuildSpawner; clock?: BuildClock } = {},
): Promise<RecordedSwiftCommand> {
  const { recorder, workspace, environment, signal } = input
  const watch = new SwiftRecordWatch(input)
  const enough = new AbortController()
  const running = runRustCommand({
    executable: input.command,
    arguments: [],
    cwd: workspace,
    environment: {
      ...environment,
      PATH: [recorder.toolsFolder, environment.PATH]
        .filter(Boolean)
        .join(delimiter),
    },
    timeoutMs: SWIFT_COMMAND_RECORD_TIMEOUT_MS,
    signal: AbortSignal.any([signal, enough.signal]),
    maxLineBytes: SWIFT_COMMAND_MAX_LINE_BYTES,
    maxStdoutBytes: SWIFT_COMMAND_MAX_STDOUT_BYTES,
    onStdoutLine: () => undefined,
    ...deps,
  })
  const over = new AbortController()
  void running.finally(() => over.abort()).catch(() => undefined)
  // The command waits inside the recorder, so its records are read while it runs.
  while (!over.signal.aborted) {
    if (await watch.step()) enough.abort()
    await sleepUntilAborted(SWIFT_COMMAND_RECORD_POLL_MS, over.signal)
  }
  const end = await running
  // A record written right before the command ended is read here.
  await watch.step()
  const { compile, program, refusal } = watch.seen
  if (compile)
    await removePlacedRecorder(compile.plan.output, recorder.recorder)
  if (!end.treeEnded)
    throw swiftBuildError(
      'cleanup-unconfirmed',
      `Codebook could not confirm that every process of the command ended. ${NOTHING_RAN}`,
    )
  if (signal.aborted || (!refusal && !program))
    throw unfinishedCommand(end, compile !== undefined)
  if (refusal) throw refusal
  if (!compile || !program) throw unfinishedCommand(end, false)
  return {
    compile: compile.plan,
    compileEnvironment: withoutRecorder(
      compile.environment,
      recorder.toolsFolder,
    ),
    launch: {
      // The first two values are the recorder's role and the program's own path.
      args: program.argv.slice(2),
      cwd: program.cwd,
      environment: withoutRecorder(program.environment, recorder.toolsFolder),
    },
  }
}
