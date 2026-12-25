import type * as vscode from 'vscode'

import { StudyError } from '../../errors'
import type { OutputTerminalEditor } from '../../nodeTestOutputTerminal'
import { OwnedRustTestRun } from '../../ownedRustTestRun'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import type { PauseIdentity } from '../../runtimeSupport/pauseGate'
import type { RustTestConfiguration } from '../../rustTestConfigSchemas'
import type { RustTestHistorySink } from '../../rustTestHistorySink'
import type { RustTestCapture, RustTestState } from '../../rustTestRuntimeTypes'
import type { BuildSpawner } from '../../utils/buildProcessTypes'
import type { RustToolProbe } from '../../utils/resolveRustToolchain'
import type { CauseRoots } from '../../utils/sanitizeCause'
import type {
  RustDebuggerStop,
  RustLldbLaunchInput,
  RustTestDebugger,
} from '../../vscodeRustLldbDebugger'

import { createManualClock } from './createManualClock'
import { createLibraryClock } from './libraryRouteFixture'
import {
  createRustSpawner,
  type RustCommandScripts,
} from './rustCommandSpawner'
import { rustConfiguration, type RustWorkspace } from './rustWorkspaceFixture'

/** A stop that confirmed cleanup. */
const CONFIRMED_STOP: RustDebuggerStop = {
  cleanupConfirmed: true,
  remainingProcesses: [],
}

/**
 * A debugger the run drives, which the test drives in turn: the launch releases at once (or is held or refused), and the test reports pauses, output and the end through the run's own callbacks.
 */
export class FakeRustDebugger implements RustTestDebugger {
  input?: RustLldbLaunchInput
  readonly stops: number[] = []
  readonly continued: PauseIdentity[] = []
  /** What the next stops answer, in order; a confirmed stop once empty. */
  readonly stopResults: RustDebuggerStop[] = []
  /** Holds every stop until it settles, so a release stays under way. */
  stopGate?: Promise<void>
  /** Holds every continue until it settles; a rejected gate refuses the continue, as an adapter refusing it does. */
  continueGate?: Promise<void>
  private generation = 0

  constructor(
    private readonly launchOutcome: 'release' | 'hold' | StudyError = 'release',
  ) {}

  async launch(input: RustLldbLaunchInput, signal: AbortSignal): Promise<void> {
    this.input = input
    if (this.launchOutcome instanceof StudyError) throw this.launchOutcome
    if (this.launchOutcome === 'hold')
      await new Promise<void>((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      )
  }

  async continuePause(identity: PauseIdentity): Promise<void> {
    this.continued.push(identity)
    await this.continueGate
    this.input?.onResumed()
  }

  async stop(deadlineMs: number): Promise<RustDebuggerStop> {
    this.stops.push(deadlineMs)
    await this.stopGate
    return this.stopResults.shift() ?? CONFIRMED_STOP
  }

  /** The test pauses at a declared stop; the capture carries `replaySnapshot` when given, as the debugger's does while a history records the run. */
  hit(stopIndex: number, replaySnapshot?: ReplayDebugSnapshot): PauseIdentity {
    const identity = {
      sessionId: 'lldb-session-1',
      threadId: 1,
      generation: ++this.generation,
    }
    const capture: RustTestCapture = {
      stopIndex,
      source: {
        path: 'crates/types/src/levenshtein.rs',
        hash: 'a'.repeat(64),
        line: 18,
        column: 9,
      },
      frame: { name: 'closest_match_finds_typo', line: 18, column: 9 },
      facts: [
        { path: 'typo', mode: 'value', display: '"lenght"', type: '&str' },
      ],
      unavailableFacts: [],
      capturedAtMs: 0,
      ...(replaySnapshot ? { replaySnapshot } : {}),
    }
    this.input?.onDeclaredStop(identity, capture)
    return identity
  }

  /** The learner pauses the test in the native debugger. */
  learnerPause(reason: string): PauseIdentity {
    const identity = {
      sessionId: 'lldb-session-1',
      threadId: 1,
      generation: ++this.generation,
    }
    this.input?.onLearnerPause(identity, reason)
    return identity
  }

  /** The test writes output. */
  output(text: string, channel: 'stdout' | 'stderr' = 'stdout'): void {
    this.input?.onOutput(text, channel)
  }

  /** The test exits by itself. */
  end(exitCode: number | null): void {
    this.input?.onEnded(exitCode)
  }
}

/** A Mac with every tool (Cargo and rustc in `~/.cargo/bin`, lldb-dap from the Command Line Tools, or without lldb-dap) and Developer Mode as given. */
function toolchainProbe(
  developerMode: 'enabled' | 'disabled',
  hasLldbDap: boolean,
): RustToolProbe {
  const answers: Record<string, string> = {
    '/Users/learner/.cargo/bin/cargo --version':
      'cargo 1.100.0 (8f1c2a3b4 2026-11-14)',
    '/Users/learner/.cargo/bin/rustc --version':
      'rustc 1.100.0 (3c1a2b9d4 2026-11-20)',
    '/usr/bin/xcrun --find lldb-dap':
      '/Library/Developer/CommandLineTools/usr/bin/lldb-dap',
    '/Library/Developer/CommandLineTools/usr/bin/lldb-dap --version':
      'lldb-dap version 21.0.0',
    '/usr/sbin/DevToolsSecurity -status': `Developer mode is currently ${developerMode}.`,
  }
  if (!hasLldbDap)
    delete answers[
      '/Library/Developer/CommandLineTools/usr/bin/lldb-dap --version'
    ]
  return async (program, args) => {
    const stdout = answers[`${program} ${args.join(' ')}`]
    return { ok: stdout !== undefined, stdout: stdout ?? '' }
  }
}

/** A terminal editor whose terminals open at once and record what was written and whether they were disposed. */
function terminalEditor() {
  const terminals: Array<{
    name: string
    written: string[]
    disposed: boolean
  }> = []
  class EventEmitter<Value> {
    private readonly listeners = new Set<(value: Value) => void>()
    event = (listener: (value: Value) => void) => {
      this.listeners.add(listener)
      return { dispose: () => this.listeners.delete(listener) }
    }
    fire(value: Value): void {
      for (const listener of this.listeners) listener(value)
    }
    dispose(): void {
      this.listeners.clear()
    }
  }
  const editor: OutputTerminalEditor = {
    EventEmitter: EventEmitter,
    window: {
      createTerminal: ((options: vscode.ExtensionTerminalOptions) => {
        const entry = {
          name: options.name,
          written: [] as string[],
          disposed: false,
        }
        terminals.push(entry)
        options.pty.onDidWrite((data) => entry.written.push(data))
        queueMicrotask(() => options.pty.open(undefined))
        return {
          name: options.name,
          show: () => undefined,
          dispose: () => {
            entry.disposed = true
            options.pty.close()
          },
        } as unknown as vscode.Terminal
      }) as typeof vscode.window.createTerminal,
    },
  }
  return { editor, terminals }
}

/**
 * A `rust-test` run over the fixture workspace: a fake toolchain probe, a fake Cargo, a fake debugger the test drives, a terminal editor, and a run clock the test moves.
 * @param workspace - The fixture workspace.
 * @param options.scripts - Cargo scripts replacing a command's default.
 * @param options.endsOn - Which signal ends a fake Cargo tree ({@link createRustSpawner}); `SIGTERM` by default.
 * @param options.launch - How the debugger's launch ends.
 * @param options.developerMode - What `DevToolsSecurity -status` says.
 * @param options.hasLldbDap - Whether the probe finds lldb-dap.
 * @param options.configuration - Overrides of the declaration (two stops by default: line 18 and line 5).
 * @param options.runClass - The run class to construct: {@link OwnedRustTestRun} by default, or one a test loaded with a held dependency.
 * @param options.history - The history the run tells what happened; none by default.
 * @param options.privateRoots - The folders the run hides; none by default.
 * @param options.hasRootManifest - Whether the repository root holds a `Cargo.toml`; it does by default.
 * @param options.wrapSpawner - Puts another spawner before the fake Cargo, for a test that starts one command for real.
 */
export function rustTestRunHarness(
  workspace: RustWorkspace,
  options: {
    scripts?: RustCommandScripts
    endsOn?: 'SIGTERM' | 'SIGKILL' | 'never'
    launch?: 'release' | 'hold' | StudyError
    developerMode?: 'enabled' | 'disabled'
    hasLldbDap?: boolean
    configuration?: Partial<RustTestConfiguration>
    runClass?: typeof OwnedRustTestRun
    history?: RustTestHistorySink
    privateRoots?: CauseRoots
    hasRootManifest?: boolean
    wrapSpawner?: (fake: BuildSpawner) => BuildSpawner
  } = {},
) {
  const cargo = createRustSpawner(workspace, options.scripts, {
    endsOn: options.endsOn,
  })
  const debug = new FakeRustDebugger(options.launch)
  const clock = createManualClock()
  const buildClock = createLibraryClock()
  const terminal = terminalEditor()
  const states: RustTestState[] = []
  const RunClass = options.runClass ?? OwnedRustTestRun
  const run = new RunClass({
    runId: 'rust-run-1',
    workspace: workspace.root,
    configuration: rustConfiguration(workspace, {
      additionalStops: [
        {
          path: 'crates/types/src/levenshtein.rs',
          hash: workspace.hash('crates/types/src/levenshtein.rs'),
          line: 5,
          column: 13,
          anchorIndex: 1,
          inspections: [{ path: 'candidate', mode: 'value', required: true }],
        },
      ],
      ...options.configuration,
    }),
    citedSources: [],
    debugger: debug,
    editor: terminal.editor,
    prepareOutputTerminalPlace: async () => ({
      viewColumn: 1 as vscode.ViewColumn,
      finalizeAfterOpen: async () => undefined,
      release: async () => undefined,
    }),
    toolchainDeps: {
      probe: toolchainProbe(
        options.developerMode ?? 'enabled',
        options.hasLldbDap ?? true,
      ),
      platform: 'darwin',
      home: '/Users/learner',
      env: {},
      fileExists: async () => options.hasRootManifest ?? true,
    },
    spawner: options.wrapSpawner?.(cargo.spawner) ?? cargo.spawner,
    buildClock,
    runClock: {
      now: clock.now,
      set: (callback, delayMs) => {
        const timer = clock.setTimeout(callback, delayMs)
        return (): void => clock.clearTimeout(timer)
      },
    },
    env: { PATH: '/usr/bin:/bin', HOME: '/Users/learner' },
    resolvePrettyPrinter: async () => ({
      scriptPath: '/rust/lib/rustlib/etc/lldb_lookup.py',
      initCommands: [
        'command script import "/rust/lib/rustlib/etc/lldb_lookup.py"',
      ],
    }),
    ...(options.history ? { history: options.history } : {}),
    ...(options.privateRoots ? { privateRoots: options.privateRoots } : {}),
  })
  run.onDidChange(() => {
    const { state } = run.view()
    if (states.at(-1) !== state) states.push(state)
  })
  return {
    run,
    debug,
    cargo,
    clock,
    buildClock,
    terminals: terminal.terminals,
    states,
  }
}
