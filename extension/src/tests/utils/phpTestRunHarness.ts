import { readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import type { TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { PHP_RUN_FOLDER_PREFIX } from '../../constants'
import { OwnedPhpTestRun, type PhpTestDebugger } from '../../ownedPhpTestRun'
import type {
  PausedPhp,
  PhpDebugTarget,
  PhpRunOutcome,
  PhpStopReader,
  ReadPhpCodeLines,
} from '../../phpDebugTypes'
import type {
  PhpRunMask,
  PhpTestEnd,
  PhpTestHistorySink,
  PhpTestRunQuestion,
  PhpTestTargetFacts,
  PhpTestView,
} from '../../phpTestRuntimeTypes'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import type { RunClock } from '../../utils/runningTimeLimit'
import type { RustLldbEditorApi } from '../../vscodeRustLldbDebugger'

import { FakeLldbDap, fakeLldbEditor } from './fakeLldbDap'
import { folderWith } from './folderWith'
import { CART_PROJECT, declarationFor } from './phpCartProject'
import { type PhpAnswers, standInPhp } from './standInPhp'

/** The values of a stop as the stand-in reads them. */
const STOP_READER: PhpStopReader = {
  runningTest: async () => undefined,
  scopes: async () => [],
  at: async () => ({ missing: 'was not set at this stop' }),
  keptSecrets: async () => [],
}

/**
 * A stand-in for Codebook's PHP debugger: it speaks DAP as `lldb-dap` does, starts no PHP, and tells the run what a test makes happen, in the order the real one keeps: the outcome first, then the end of the session.
 */
export class StandInPhpDebugger extends FakeLldbDap implements PhpTestDebugger {
  paused: PausedPhp | undefined
  private isSettled = false
  /** Whether the editor let the program start; before that an end is the launch's, and no outcome is told. */
  private isLetGo = false

  constructor(
    readonly target: PhpDebugTarget,
    onStart: (server: StandInPhpDebugger) => void,
  ) {
    super(
      {},
      {
        onConfigurationDone: () => {
          this.isLetGo = true
          onStart(this)
        },
        onDisconnect: (_dap, request) => {
          this.settle({ kind: 'stopped', exitCode: 143 })
          this.send({
            type: 'response',
            request_seq: request.seq,
            command: request.command,
            success: true,
          })
          this.exit(0)
        },
      },
      4_194_305,
    )
  }

  /** The Stop of the debugger's toolbar comes as `terminate`. */
  override writeStdin(data: Buffer): void {
    super.writeStdin(data)
    if (this.requests.at(-1)?.command === 'terminate')
      this.settle({ kind: 'stopped', exitCode: 143 })
  }

  override signalTree(): void {
    this.settle({ kind: 'stopped', exitCode: 143 })
    this.exit(0)
  }

  override isTreeGone(): boolean {
    return this.isSettled
  }

  /** PHP runs and its Xdebug has connected. */
  async startPhp(): Promise<void> {
    await this.target.writeSettings(52_011)
    // A run that was ended meanwhile starts no PHP.
    if (this.isSettled) return
    this.target.onStarted(this.pid)
    this.target.onContact()
    this.event('process', { name: this.target.shownName })
  }

  /** The test pauses at a declared stop. */
  pauseAtStop(index: number): void {
    const stop = this.target.stops[index]
    if (!stop) throw new Error(`No stop ${index} was declared.`)
    this.paused = {
      generation: index + 1,
      process: { processId: this.pid, role: 'runner' },
      frames: [
        {
          level: 0,
          name: 'total',
          path: stop.realPath,
          line: stop.line,
          isDependency: false,
        },
      ],
      reader: STOP_READER,
    }
    this.stop(
      { path: stop.realPath, line: stop.line, column: 1, name: 'total' },
      'breakpoint',
      [this.breakpointId(stop.realPath, stop.line)],
    )
  }

  /** The run is over, by whatever cause comes first. */
  settle(outcome: PhpRunOutcome): void {
    if (this.isSettled) return
    this.isSettled = true
    this.paused = undefined
    if (this.isLetGo) this.target.onOutcome(outcome)
    if (outcome.kind === 'ended')
      this.event('exited', { exitCode: outcome.exitCode })
    this.event('terminated')
  }

  /** The `launch` the debugger was given. */
  launched(): { args: string[]; cwd: string; env: Record<string, string> } {
    return this.requests.find(({ command }) => command === 'launch')
      ?.arguments as ReturnType<StandInPhpDebugger['launched']>
  }
}

/** What a run told its history. */
type HeardByHistory = {
  output: string[]
  target: PhpTestTargetFacts[]
  stops: Array<Parameters<PhpTestHistorySink['stop']>[2]>
  end: PhpTestEnd[]
}

/** The private folders of runs of this process. */
export function runFolders(): string[] {
  return readdirSync(tmpdir()).filter((name) =>
    name.startsWith(`${PHP_RUN_FOLDER_PREFIX}${process.pid}-`),
  )
}

/**
 * A `php-test` run over a folder of files, with the real life cycle and the real adapter, behind a fake editor, a PHP that answers from files and a stand-in debugger.
 * @param context - The test, which stops the run and removes the folders at its end.
 * @param options - The project's files and PHP's answers beside the usual ones, the declaration's changes, how the learner answers and what happens meanwhile, what happens once PHP is started, and the run's clock.
 */
export async function phpTestRun(
  context: TestContext,
  options: {
    files?: Record<string, string>
    answers?: (folder: string) => PhpAnswers
    declares?: Record<string, unknown>
    confirms?: boolean
    whileAsked?: (
      at: (path: string) => string,
      run: OwnedPhpTestRun,
      php: Awaited<ReturnType<typeof standInPhp>>,
    ) => void | Promise<void>
    onStart?: (server: StandInPhpDebugger) => void | Promise<void>
    runClock?: RunClock
    readCodeLines?: ReadPhpCodeLines
  } = {},
) {
  const files = { ...CART_PROJECT, ...options.files }
  const project = await folderWith(files)
  const php = await standInPhp(options.answers)
  const fake = await fakeLldbEditor()
  const servers: StandInPhpDebugger[] = []
  const questions: PhpTestRunQuestion[] = []
  const heard: HeardByHistory = { output: [], target: [], stops: [], end: [] }
  const masks: PhpRunMask[] = []
  const failures: unknown[] = []
  const text = files['src/Cart.php']
  const run: OwnedPhpTestRun = new OwnedPhpTestRun({
    runId: 'php-run-1',
    workspace: project.folder,
    configuration: declarationFor(text, options.declares),
    citedSources: [
      {
        path: 'src/Cart.php',
        text,
        hash: sha256(text),
        lineCount: text.split('\n').length,
      },
    ],
    privateRoots: { storage: [], workspace: project.folder, home: php.folder },
    debugger: new fake.debuggerModule.VscodeRustLldbDebugger(
      fake.host,
      fake.editor as unknown as RustLldbEditorApi,
    ),
    confirmRun: async (question) => {
      questions.push(question)
      await options.whileAsked?.(project.at, run, php)
      return options.confirms ?? true
    },
    onConfirmed: async (mask) => {
      masks.push(mask)
      return {
        output: (_elapsedMs, _channel, line) => heard.output.push(line),
        target: (_elapsedMs, facts) => heard.target.push(facts),
        stop: (_elapsedMs, _generation, capture) => heard.stops.push(capture),
        end: (_elapsedMs, end) => heard.end.push(end),
      }
    },
    readCodeLines:
      options.readCodeLines ??
      (async (_compiler, { lines }) => ({ codeLines: [...lines] })),
    createReader: () => STOP_READER,
    createDebugger: (target) => {
      const server = new StandInPhpDebugger(target, (started) => {
        // A failure in a test's own steps ends the test, not the process.
        Promise.resolve(options.onStart?.(started)).catch((error: unknown) =>
          failures.push(error),
        )
      })
      servers.push(server)
      return server
    },
    readStop: async ({ mask }) => ({
      facts: [],
      unavailable: [],
      dataSet: mask.hide('"one tea"'),
    }),
    env: { PATH: php.path, HOME: php.folder, AI_AGENT: 'x' },
    runClock: options.runClock ?? {
      now: () => performance.now(),
      set: (callback, delayMs) => {
        const timer = setTimeout(callback, delayMs)
        return (): void => clearTimeout(timer)
      },
    },
  })
  context.after(async () => {
    await run.stop().catch(() => undefined)
    await project.dispose()
    await php.dispose()
    if (failures.length > 0) throw failures[0]
  })
  return {
    run,
    fake,
    php,
    project,
    questions,
    heard,
    masks,
    /** The stand-in debugger, once the run made it. */
    server: () => servers[0],
    /** How often PHP was started for anything but Codebook's questions. */
    startsOfTest: () =>
      readFileSync(php.at('starts'), 'utf8')
        .split('\n')
        .filter((line) => line && !line.includes('codebook-php-check.php')),
    /** Waits for the run to read one of the states. */
    async reaches(
      ...states: Array<PhpTestView['state']>
    ): Promise<PhpTestView> {
      await waitUntil(
        () => states.includes(run.view().state),
        `the run to read ${states.join(' or ')}`,
        10_000,
      )
      return run.view()
    },
    /** What the editor was answered to one request of the learner. */
    answersTo: (command: string): DebugProtocol.Response[] =>
      fake.editorEvents
        .filter((message) => message.type === 'response')
        .map((message) => message as DebugProtocol.Response)
        .filter((response) => response.command === command),
  }
}
