import { type ChildProcess, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import type { ApiRequestFact } from '../../configuredStudySchemas'
import { createLaravelServer } from '../../createLaravelServer'
import type { PhpRequestDebugger } from '../../debuggedLaravelServer'
import { DebuggedProcess } from '../../debuggedProcess'
import type {
  LaravelPlan,
  LaravelServerEvents,
  PhpHitVerdict,
  PhpPassedHits,
  PhpRequestPause,
  PausedPhpRequest,
} from '../../laravelRunTypes'
import type { PausedPhp, PhpRequestDebugTarget } from '../../phpDebugTypes'
import type { NotedProcess } from '../../phpRunFolder'
import { PHP_RUN_OWNER_FILE } from '../../phpRunOwnerSchema'
import { PhpRunSecrets } from '../../phpRunSecrets'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { ProcessStartReader } from '../../utils/readProcessStart'
import type { RustLldbEditorApi } from '../../vscodeRustLldbDebugger'

import { FakeLldbDap, fakeLldbEditor } from './fakeLldbDap'
import { fakePhpServer } from './fakePhpServer'
import { folderWith } from './folderWith'
import { freeLoopbackPort } from './freeLoopbackPort'
import { LARAVEL_PROJECT } from './laravelProject'
import { runFolders } from './phpTestRunHarness'

/** The request of the page that every pause of these tests belongs to. */
export const PAGE_REQUEST: ApiRequestFact = {
  state: 'attributed',
  method: 'POST',
  path: '/orders',
  operation: 1,
  basis: 'server-request',
  sentence: 'This PHP code ran for the page’s POST /orders.',
}

/** What the stand-in PHP asks before it answers a request. */
type AskedRequest = { id: number; stamp?: string; path: string }

/**
 * A stand-in for Codebook's PHP debugger of a page's requests: it speaks DAP to the real adapter, starts the program of the launch as the real one does, and keeps its order: the outcome before the end of the session, the signal before anything of a pause is let go. A request for `/stop` hits the declared stop.
 */
class StandInRequestDebugger extends FakeLldbDap implements PhpRequestDebugger {
  paused: PausedPhp | undefined
  pausedRequest: PausedPhpRequest | undefined
  readonly isJudgingBreak = false
  readonly retired: number[] = []
  readonly verdicts: PhpHitVerdict[] = []
  private program?: DebuggedProcess
  private child?: ChildProcess
  private held?: AskedRequest

  constructor(
    readonly target: PhpRequestDebugTarget,
    /** Whether Xdebug reaches the debugger. */
    private readonly isReached: boolean,
    /** Why the system does not start PHP, if so. */
    private readonly whyNotStarted?: string,
  ) {
    super(
      {},
      {
        onConfigurationDone: () => void this.startPhp(),
        onDisconnect: (_dap, request) => {
          this.program?.askToEnd()
          this.send({
            type: 'response',
            request_seq: request.seq,
            command: request.command,
            success: true,
          })
        },
      },
      4_194_305,
    )
  }

  retire(stopIndex: number): void {
    this.retired.push(stopIndex)
  }

  passedHits(stopIndex: number): PhpPassedHits {
    return stopIndex === 1 ? { 'before-operation': 2 } : {}
  }

  override writeStdin(data: Buffer): void {
    super.writeStdin(data)
    const command = this.requests.at(-1)?.command
    if (command === 'continue') this.letHeldGo()
    if (command === 'terminate') this.program?.askToEnd()
  }

  override isTreeGone(): boolean {
    return this.program ? this.program.isGone() : true
  }

  override signalTree(signal: 'SIGTERM' | 'SIGKILL'): void {
    if (signal === 'SIGKILL') this.program?.kill()
    else this.program?.askToEnd()
  }

  /** The request of a hit ends before PHP stands at the stop for it. */
  dropHit(stamp: string): void {
    this.target.onHitDropped({ stopIndex: this.target.stops[0]!.index, stamp })
  }

  /** The connection of the paused request breaks. */
  loseConnection(): void {
    this.target.onOutcome({ kind: 'connection-lost' })
  }

  private letHeldGo(): void {
    if (this.held) this.child?.send({ id: this.held.id })
    this.held = undefined
    this.paused = undefined
    this.pausedRequest = undefined
  }

  private async startPhp(): Promise<void> {
    if (this.whyNotStarted !== undefined) {
      this.target.onOutcome({ kind: 'not-started', reason: this.whyNotStarted })
      this.event('terminated')
      this.exit(0)
      return
    }
    await this.target.writeSettings(52_011)
    const { args, cwd, env } = this.requests.find(
      ({ command }) => command === 'launch',
    )?.arguments as { args: string[]; cwd: string; env: NodeJS.ProcessEnv }
    const child = spawn(this.target.php, args, {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    this.child = child
    for (const category of ['stdout', 'stderr'] as const)
      child[category]?.on('data', (chunk) =>
        this.event('output', { category, output: String(chunk) }),
      )
    child.on('message', (asked: AskedRequest) => void this.take(asked))
    this.program = new DebuggedProcess(child, child.pid!, {
      isPaused: () => false,
      onEnd: ({ exitCode, wasAskedToEnd, leftGroup }) => {
        this.target.onOutcome(
          wasAskedToEnd ? { kind: 'stopped' } : { kind: 'ended', exitCode },
          leftGroup,
        )
        this.event('exited', { exitCode })
        this.event('terminated')
        this.exit(exitCode)
      },
    })
    this.target.onStarted(child.pid!)
  }

  private async take(asked: AskedRequest): Promise<void> {
    const { id, stamp, path } = asked
    const isOurs = stamp !== undefined && this.target.isOfPage(stamp)
    if (stamp !== undefined && this.isReached) this.target.onFollowed(stamp)
    if (!isOurs || path !== '/stop') {
      this.child?.send({ id })
      return
    }
    const [stop] = this.target.stops
    if (!stop) throw new Error('No stop was declared.')
    const verdict = await this.target.judgeHit({ stopIndex: stop.index, stamp })
    this.verdicts.push(verdict)
    if (verdict.action === 'pass') {
      this.child?.send({ id })
      return
    }
    this.held = asked
    this.pausedRequest = { stamp, fact: verdict.request }
    this.paused = {
      generation: 1,
      process: { processId: 4711, role: 'other' },
      frames: [],
      reader: {
        runningTest: async () => undefined,
        scopes: async () => [],
        at: async () => ({ missing: 'was not set at this stop' }),
        keptSecrets: async () => [],
      },
    }
    this.stop(
      { path: stop.realPath, line: stop.line, column: 1, name: 'store' },
      'breakpoint',
      [this.breakpointId(stop.realPath, stop.line)],
    )
  }
}

/** The stamp that the page of these tests gives its one request. */
export const PAGE_STAMP = 'codebook-request-of-the-page'

/**
 * A server of a Laravel page over a folder of files and a stand-in `php`, beside a stand-in for the Vite launcher; with `isDebugged` behind the real editor adapter and the stand-in debugger.
 * @param context - The test, which stops the server and removes the folders at its end.
 * @param options - Whether a stop lies in PHP, how the stand-in `php` starts, a real `php`, how long the application may take, how the system tells when PHP was started, whether Xdebug reaches Codebook, why the debugger cannot start PHP, what the Vite launcher answers, and whether there is a Vite.
 */
export async function laravelServer(
  context: TestContext,
  options: {
    isDebugged?: boolean
    mode?: 'busy' | 'silent' | 'stubborn' | 'forking'
    php?: string
    files?: Record<string, string>
    readyTimeoutMs?: number
    readStart?: ProcessStartReader
    isReached?: boolean
    whyNotStarted?: string
    /** Where the page's scripts come from; a Vite unless the test says otherwise. */
    from?: LaravelPlan['scripts']['from']
    /** Runs when PHP's group is named to the launcher; a rejection is a launcher that cannot be told. */
    onKeep?: (leader: NotedProcess) => void | Promise<void>
  } = {},
) {
  const files = { ...LARAVEL_PROJECT, ...options.files }
  const project = await folderWith(files)
  const fake = await fakePhpServer()
  const password = ['hunter2', 'of', 'the', 'shop'].join('-')
  const secrets = new PhpRunSecrets((text) => text, 'f00dfeed'.repeat(4))
  secrets.add([password])
  const php = options.php ?? fake.php
  const stopFile = 'app/OrderController.php'
  const plan: LaravelPlan = {
    workspace: project.folder,
    packageRoot: project.folder,
    packageRootRelative: '.',
    laravelVersion: '13.41.0',
    serverScript: project.at(
      'vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php',
    ),
    php: options.isDebugged
      ? {
          php,
          binary: { path: php, identity: undefined },
          version: '8.5.13',
          xdebug: { file: '/x/xdebug.so', isLoaded: false, version: '3.5.3' },
          scanPath: '',
          readingSettings: {},
        }
      : { php, version: '8.5.13' },
    stops: options.isDebugged
      ? [
          {
            index: 1,
            declaredPath: stopFile,
            citedPath: stopFile,
            realPath: project.at(stopFile),
            hash: sha256(files[stopFile]),
            line: 6,
            column: 1,
            inspections: [],
          },
        ]
      : [],
    scripts: { from: options.from ?? 'dev-server', publicStopFiles: [] },
    compiledViews: [],
    hotFile: { kind: 'absent' },
    notes: [],
  }
  /** What happened, in order. */
  const heard: string[] = []
  const pauses: PhpRequestPause[] = []
  /** Whether a run's folder names this process as its PHP, and the port that is known before it. */
  const isWrittenDown = (processId: number): boolean =>
    runFolders().some((folder) => {
      const note: { test?: { processId: number }; port?: number } = JSON.parse(
        readFileSync(join(tmpdir(), folder, PHP_RUN_OWNER_FILE), 'utf8'),
      )
      return note.test?.processId === processId && note.port === port
    })
  const events: LaravelServerEvents = {
    isOfPage: (stamp) => stamp === PAGE_STAMP,
    judgeHit: async () => ({ action: 'pause', request: PAGE_REQUEST }),
    onHitDropped: ({ stopIndex, stamp }) =>
      heard.push(`hit ${stopIndex} of ${stamp} dropped`),
    onSecrets: (secrets) => heard.push(`secrets ${secrets.join(' ')}`),
    onPause: (pause) => {
      heard.push('pause')
      pauses.push(pause)
    },
    onOutput: (text) => heard.push(`output ${text.trimEnd()}`),
    onForeignMove: () => heard.push('foreign move'),
  }
  const port = await freeLoopbackPort()
  const editor = await fakeLldbEditor()
  let standIn: StandInRequestDebugger | undefined
  let kept: NotedProcess | undefined
  const server = createLaravelServer({
    runId: 'laravel-run-1',
    plan,
    origin: `http://localhost:${port}`,
    declaredEnvironment: {
      FAKE_PASSWORD: password,
      ...(options.mode ? { FAKE_PHP: options.mode } : {}),
    },
    inherited: process.env,
    secrets,
    vite: {
      keepGroup: async (leader) => {
        heard.push(
          isWrittenDown(leader.processId)
            ? 'written down, then named to the launcher'
            : 'named to the launcher',
        )
        await options.onKeep?.(leader)
        kept = leader
      },
      releaseGroup: () => {
        if (kept) heard.push('release')
        kept = undefined
      },
      outputTail: () => 'VITE v8.3.8  ready in 412 ms',
    },
    events,
    citedSources: [
      {
        path: stopFile,
        text: files[stopFile],
        hash: sha256(files[stopFile]),
        lineCount: 9,
      },
    ],
    debuggerParts: {
      debugger: new editor.debuggerModule.VscodeRustLldbDebugger(
        editor.host,
        editor.editor as unknown as RustLldbEditorApi,
      ),
      createDebugger: (target) =>
        (standIn = new StandInRequestDebugger(
          target,
          options.isReached ?? true,
          options.whyNotStarted,
        )),
      createReader: () => {
        throw new Error('the stand-in debugger reads nothing')
      },
      readStop: async ({ sourceText }) => ({
        facts: [
          {
            path: 'title',
            mode: 'value',
            display: sourceText.split('\n')[5]?.trim() ?? '',
            type: 'string',
          },
        ],
        unavailable: [],
      }),
    },
    readyTimeoutMs: options.readyTimeoutMs,
    readStart: options.readStart,
  })
  context.after(async () => {
    await server.stop().catch(() => undefined)
    await project.dispose()
    await fake.dispose()
  })
  return {
    server,
    project,
    port,
    heard,
    pauses,
    editor,
    password,
    /** The process PHP was named with, while the launcher keeps it. */
    kept: () => kept,
    standIn: () => standIn!,
    /** Sends a request as the page's browser does, with this run's stamp unless another is named. */
    request: (path: string, stamp: string | undefined = PAGE_STAMP) =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        headers: stamp ? { 'x-codebook-request': stamp } : {},
        redirect: 'manual',
      }),
  }
}
