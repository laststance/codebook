import { realpath } from 'node:fs/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  RUST_LLDB_SESSION_NAME_PREFIX,
  RUST_TEST_LAUNCH_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import type {
  ClaimedLldbLaunch,
  LldbDebugAdapterHost,
  RegisteredLldbLaunch,
} from './lldbDebugAdapter'
import { codebookStopLedger } from './runtimeSupport/codebookStopLedger'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import type { RustTestCapture } from './rustTestRuntimeTypes'
import { assertConfiguredSourceDocuments } from './utils/assertConfiguredSourceDocuments'
import { buildRustEnvironment } from './utils/buildRustEnvironment'
import { inspectRustVariables } from './utils/inspectRustVariables'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import { redactSecretText } from './utils/redactSecretText'
import { stopRunDebugSessions } from './utils/stopRunDebugSessions'

/** Timeout waiting for `lldb-dap` to acknowledge the updated `setBreakpoints` after disarming a reached stop. */
const DISARM_ACK_TIMEOUT_MS = 3_000

/** Input starting one owned `codebook-lldb` session for a compiled Rust test binary. */
export type RustLldbLaunchInput = {
  runId: string
  workspace: string
  packageRoot: string
  lldbDapExecutable: string
  executable: string
  testName: string
  stops: readonly CheckedRustStop[]
  initCommands: readonly string[]
  citedSources: ConfiguredDescriptor['sources']
  onOutput(text: string, channel: 'stdout' | 'stderr'): void
  /** The test paused at a declared stop and its values were read. */
  onDeclaredStop(identity: PauseIdentity, capture: RustTestCapture): void
  /** The test paused for another reason (the learner's step or breakpoint, a signal); Codebook never resumes it. */
  onLearnerPause(identity: PauseIdentity, reason: string): void
  onResumed(): void
  onEnded(exitCode: number | null): void
  onFailed(error: StudyError): void
}

/** Editor API subset used by {@link VscodeRustLldbDebugger}, injectable for unit tests. */
export type RustLldbEditorApi = {
  workspace: Pick<
    typeof vscode.workspace,
    'getWorkspaceFolder' | 'textDocuments'
  >
  debug: Pick<
    typeof vscode.debug,
    | 'breakpoints'
    | 'addBreakpoints'
    | 'removeBreakpoints'
    | 'startDebugging'
    | 'stopDebugging'
    | 'onDidTerminateDebugSession'
  >
  Uri: Pick<typeof vscode.Uri, 'file'>
  Location: typeof vscode.Location
  Position: typeof vscode.Position
  SourceBreakpoint: typeof vscode.SourceBreakpoint
}

/** Debugger contract consumed by {@link OwnedRustTestRun} (no VS Code implementation details leaked). */
export interface RustTestDebugger {
  launch(input: RustLldbLaunchInput, signal: AbortSignal): Promise<void>
  continuePause(input: PauseIdentity): Promise<void>
  stop(deadlineMs: number): Promise<{ cleanupConfirmed: boolean }>
}

/** Resolves a filesystem path to its canonical realpath without falling back to unverified input. */
async function strictRealpath(target: string): Promise<string | undefined> {
  try {
    return await realpath(target)
  } catch {
    return undefined
  }
}

/** Tracks one owned source breakpoint placed in VS Code for a declared Rust stop. */
type OwnedRustStopBinding = {
  readonly stop: CheckedRustStop
  readonly breakpoint: vscode.SourceBreakpoint
  adapterId?: number
  verifiedLine?: number
  consumed: boolean
  removed: boolean
}

/** Whose pause a debugger stop is: a declared stop reached for the first time, a captured stop's leftover breakpoint, or the learner's. */
type RustStopAttribution =
  | { kind: 'declared'; binding: OwnedRustStopBinding }
  | { kind: 'stale'; binding: OwnedRustStopBinding }
  | { kind: 'learner'; reason: string }

/** Waits for `promise` up to `timeoutMs` or `signal` abort, cleaning up timers and listeners cleanly. */
function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal: AbortSignal,
  timeoutMessage: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason ?? new Error('Aborted'))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('Aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      reject(
        new StudyError(
          'RUST_TEST_FAILED',
          timeoutMessage,
          undefined,
          undefined,
          undefined,
          {
            reason: 'launch-timeout',
          },
        ),
      )
    }, timeoutMs)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * Drives Codebook's built-in `codebook-lldb` debug session for one `rust-test` run with explicit pause ownership, macro multi-location stop disarming, and bounded process-group teardown.
 *
 * Why it exists: Rust binaries carry canonical DWARF paths and macro multi-location breakpoints (`1.1`, `1.2`) that double-stop unless the reached owned breakpoint is removed and acknowledged before `continue`, while learner breakpoints on the same line must never be hijacked or removed.
 * Called by {@link OwnedRustTestRun}.
 *
 * @example
 * ```ts
 * const dbg = new VscodeRustLldbDebugger(adapterHost, vscode)
 * await dbg.launch(launchInput, signal)
 * ```
 */
export class VscodeRustLldbDebugger implements RustTestDebugger {
  private registration?: RegisteredLldbLaunch
  private claimed?: ClaimedLldbLaunch
  private launchInput?: RustLldbLaunchInput
  private bindings: OwnedRustStopBinding[] = []
  private readonly ownedBreakpointSet = new Set<vscode.Breakpoint>()
  private terminateListener?: vscode.Disposable
  private readonly disposables: vscode.Disposable[] = []
  private readonly disarmWaiters = new Map<string, Array<() => void>>()
  private readonly pendingSetBreakpoints = new Map<
    number,
    { sourcePath: string; lines: number[] }
  >()
  private breakpointUpdateQueue: Promise<void> = Promise.resolve()
  private pauseGeneration = 0
  /** The current pause: with `stopIndex` at a declared stop, without it the learner's. */
  private activePause?: { identity: PauseIdentity; stopIndex?: number }
  /** Settles when the test was released to run (every stop bound) or the launch failed before that. */
  private release?: {
    readonly promise: Promise<void>
    resolve(): void
    reject(error: unknown): void
  }
  private activeCaptureAbort?: AbortController
  private pauseQueue: Promise<void> = Promise.resolve()
  private reportedExitCode: number | null = null
  private terminal = false
  private stopping?: Promise<{ cleanupConfirmed: boolean }>

  constructor(
    private readonly adapterHost: LldbDebugAdapterHost,
    private readonly editor: RustLldbEditorApi = vscode,
    private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly canonicalizePath: (
      target: string,
    ) => Promise<string | undefined> = strictRealpath,
  ) {}

  async launch(input: RustLldbLaunchInput, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.launchInput = input
    const sessionName = `${RUST_LLDB_SESSION_NAME_PREFIX}${input.runId}`
    const rustEnv = buildRustEnvironment(this.env)
    const filteredEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(rustEnv))
      if (value !== undefined) filteredEnv[key] = value
    this.placeOwnedBreakpoints(input.stops)
    const registration = this.adapterHost.registerLaunch({
      workspace: input.workspace,
      sessionName,
      lldbDapExecutable: input.lldbDapExecutable,
      program: input.executable,
      args: ['--exact', input.testName, '--nocapture', '--test-threads=1'],
      cwd: input.packageRoot,
      env: filteredEnv,
      initCommands: [...input.initCommands],
      onDapRequest: (request) => this.handleDapRequest(request),
      beforeRun: () => this.assertStopsBound(),
      onDapEvent: (event) => this.handleDapEvent(event),
      onDapResponse: (response) => this.handleDapResponse(response),
      onAdapterExit: () => this.finishIfUnfinished(),
    })
    this.registration = registration
    this.terminateListener = this.editor.debug.onDidTerminateDebugSession(
      (session) => {
        const active = this.claimed ?? this.registration?.getClaimed()
        if (active && session.id === active.sessionId) this.finishIfUnfinished()
      },
    )
    this.disposables.push(this.terminateListener)
    const folder = this.editor.workspace.getWorkspaceFolder(
      this.editor.Uri.file(input.workspace),
    )
    const release = this.openRelease()
    const notStarted = new StudyError(
      'RUST_TEST_FAILED',
      'codebook-lldb did not start an owned debug session.',
      undefined,
      undefined,
      undefined,
      { reason: 'launch-failed' },
    )
    try {
      // The launch is over once the test was released to run. A refused stop rejects the release, also while the editor still waits for the session to start.
      await raceWithTimeout(
        Promise.race([
          Promise.resolve(
            this.editor.debug.startDebugging(
              folder,
              registration.configuration,
            ),
          ).then((didStart) =>
            didStart ? release.promise : Promise.reject(notStarted),
          ),
          release.promise,
        ]),
        RUST_TEST_LAUNCH_TIMEOUT_MS,
        signal,
        `codebook-lldb did not start the test within ${RUST_TEST_LAUNCH_TIMEOUT_MS / 1000} s (on macOS, check Developer Mode authorization).`,
      )
      const claimed = registration.getClaimed()
      if (!claimed) throw notStarted
      this.claimed = claimed
    } catch (error) {
      registration.revoke()
      await this.cleanupAfterFailedLaunch()
      if (error instanceof StudyError) throw error
      throw new StudyError(
        'RUST_TEST_FAILED',
        `codebook-lldb failed to start: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        undefined,
        error,
        { reason: 'launch-failed' },
      )
    }
  }

  /** Opens the promise that settles when the test is released to run, or the launch fails before that; a rejection nobody awaits any more is not an unhandled one. */
  private openRelease(): NonNullable<VscodeRustLldbDebugger['release']> {
    let resolve = (): void => undefined
    let reject = (_error: unknown): void => undefined
    const promise = new Promise<void>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    promise.catch(() => undefined)
    this.release = { promise, resolve, reject }
    return this.release
  }

  async continuePause(input: PauseIdentity): Promise<void> {
    const pause = this.activePause
    const claimed = this.claimed
    if (pause && pause.stopIndex === undefined)
      throw new StudyError(
        'LEARNER_PAUSED',
        'The Rust test is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    if (
      this.terminal ||
      !pause ||
      !claimed ||
      pause.identity.generation !== input.generation ||
      pause.identity.sessionId !== input.sessionId ||
      pause.identity.threadId !== input.threadId
    )
      throw new StudyError(
        'STALE_PAUSE',
        'That Rust pause is no longer active; read the run resource for the current state.',
      )
    // Serialize continuation behind any in-flight pause processing.
    await this.pauseQueue
    if (this.activePause !== pause || this.terminal)
      throw new StudyError(
        'STALE_PAUSE',
        'That Rust pause ended before continuation began.',
      )
    const bindingToDisarm = this.bindings.find(
      (item) => item.stop.index === pause.stopIndex,
    )
    if (bindingToDisarm && !bindingToDisarm.removed)
      await this.disarmOwnedStop(bindingToDisarm)
    this.clearActivePause()
    this.launchInput?.onResumed()
    await claimed.session.customRequest('continue', {
      threadId: input.threadId,
    })
  }

  async stop(deadlineMs: number): Promise<{ cleanupConfirmed: boolean }> {
    if (this.stopping) return this.stopping
    const runStop = this.performStop(deadlineMs)
    this.stopping = runStop
    const result = await runStop
    // Retain retry capability if cleanup could not be confirmed within the deadline.
    if (!result.cleanupConfirmed) this.stopping = undefined
    return result
  }

  private async performStop(
    deadlineMs: number,
  ): Promise<{ cleanupConfirmed: boolean }> {
    this.terminal = true
    const endAt = Date.now() + Math.max(0, deadlineMs)
    this.registration?.revoke()
    this.clearActivePause()
    this.resolveAllDisarmWaiters()
    this.removeAllOwnedBreakpoints()
    const claimed = this.claimed
    if (claimed) {
      const gracefulMs = Math.max(200, Math.floor((endAt - Date.now()) / 2))
      const gracefulAbort = new AbortController()
      await Promise.race([
        stopRunDebugSessions([claimed.session], (session) =>
          this.editor.debug.stopDebugging(session),
        ).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, gracefulMs)),
      ]).finally(() => gracefulAbort.abort())
      const remainingMs = Math.max(0, endAt - Date.now())
      const treeGone = await claimed.terminateOwnedTree(remainingMs)
      this.disposeListeners()
      return { cleanupConfirmed: treeGone }
    }
    this.disposeListeners()
    return { cleanupConfirmed: true }
  }

  private async cleanupAfterFailedLaunch(): Promise<void> {
    this.removeAllOwnedBreakpoints()
    const claimed = this.registration?.getClaimed()
    if (claimed) await claimed.terminateOwnedTree(2_000)
    this.disposeListeners()
  }

  private disposeListeners(): void {
    for (const listener of this.disposables.splice(0)) listener.dispose()
    // The session is over: its stop verdicts must not outlive it in the shared ledger.
    const claimed = this.claimed ?? this.registration?.getClaimed()
    if (claimed) codebookStopLedger.forget(claimed.sessionId)
  }

  private placeOwnedBreakpoints(stops: readonly CheckedRustStop[]): void {
    const created: vscode.SourceBreakpoint[] = []
    this.bindings = stops.map((stop) => {
      const uri = this.editor.Uri.file(stop.realPath)
      // Bound by line: `lldb-dap` takes a column as an exact column of the line table, and a statement's first instruction seldom sits on the column a citation names (E1, Cycle 0176: `let d = f(x)` cited at column 9 has its code at column 29 and stayed unverified).
      const location = new this.editor.Location(
        uri,
        new this.editor.Position(stop.line - 1, 0),
      )
      const breakpoint = new this.editor.SourceBreakpoint(location, true)
      this.ownedBreakpointSet.add(breakpoint)
      created.push(breakpoint)
      return { stop, breakpoint, consumed: false, removed: false }
    })
    if (created.length > 0) this.editor.debug.addBreakpoints(created)
  }

  /**
   * Refuses to run the test unless the debugger bound every declared stop on its own line.
   * Called through the adapter's `beforeRun` when the editor has sent every breakpoint: a line the binary holds no code for (no debug information, a comment, code compiled out) would let the test run to its end with no pause.
   * @throws `RUST_TEST_FAILED` (`reason: 'breakpoint-unbound'`) naming each stop and the line the debugger bound, if any; the run has failed terminally by then.
   */
  private async assertStopsBound(): Promise<void> {
    // The answers to `setBreakpoints` are applied in order; wait for the last one before judging.
    await this.breakpointUpdateQueue
    const unbound = this.bindings.filter(
      (binding) => binding.verifiedLine !== binding.stop.line,
    )
    if (unbound.length === 0) {
      this.release?.resolve()
      return
    }
    const described = unbound
      .map((binding) =>
        binding.verifiedLine === undefined
          ? `stop ${binding.stop.index} (${binding.stop.declaredPath}:${binding.stop.line}) did not bind`
          : `stop ${binding.stop.index} (${binding.stop.declaredPath}:${binding.stop.line}) bound on line ${binding.verifiedLine} instead`,
      )
      .join('; ')
    const error = new StudyError(
      'RUST_TEST_FAILED',
      `The debugger found no code of the compiled test binary on a declared line: ${described}. The test did not run. Declare each stop on a line that holds a statement the test executes.`,
      undefined,
      undefined,
      undefined,
      {
        reason: 'breakpoint-unbound',
        sideEffects: 'none',
        stops: unbound.map((binding) => ({
          index: binding.stop.index,
          path: binding.stop.declaredPath,
          line: binding.stop.line,
          ...(binding.verifiedLine === undefined
            ? {}
            : { boundLine: binding.verifiedLine }),
        })),
      },
    )
    this.failTerminally(error)
    throw error
  }

  private removeAllOwnedBreakpoints(): void {
    const active = this.bindings
      .filter((item) => !item.removed)
      .map((item) => {
        item.removed = true
        return item.breakpoint
      })
    if (active.length > 0) this.editor.debug.removeBreakpoints(active)
    this.ownedBreakpointSet.clear()
  }

  /** Removes only one reached owned breakpoint and awaits `lldb-dap`'s `setBreakpoints` acknowledgement so Rust macro expansions never double-stop. */
  private async disarmOwnedStop(binding: OwnedRustStopBinding): Promise<void> {
    binding.removed = true
    const key = binding.stop.realPath
    let resolveAck = (): void => undefined
    const acked = new Promise<void>((resolve) => {
      resolveAck = resolve
      const list = this.disarmWaiters.get(key) ?? []
      list.push(resolve)
      this.disarmWaiters.set(key, list)
    })
    this.editor.debug.removeBreakpoints([binding.breakpoint])
    this.ownedBreakpointSet.delete(binding.breakpoint)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        acked,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DISARM_ACK_TIMEOUT_MS)
        }),
      ])
    } finally {
      clearTimeout(timer)
      const list = this.disarmWaiters.get(key)
      if (list) {
        const idx = list.indexOf(resolveAck)
        if (idx >= 0) list.splice(idx, 1)
        if (list.length === 0) this.disarmWaiters.delete(key)
      }
    }
  }

  private resolveAllDisarmWaiters(): void {
    for (const waiters of this.disarmWaiters.values())
      for (const resolve of waiters) resolve()
    this.disarmWaiters.clear()
  }

  private clearActivePause(): void {
    this.pauseGeneration += 1
    this.activeCaptureAbort?.abort()
    this.activeCaptureAbort = undefined
    this.activePause = undefined
  }

  private handleDapRequest(request: DebugProtocol.Request): void {
    if (this.terminal || request.command !== 'setBreakpoints') return
    const args = request.arguments as
      DebugProtocol.SetBreakpointsArguments | undefined
    const sourcePath = args?.source?.path
    if (!sourcePath) return
    const lines = (args.breakpoints ?? []).map((item) => item.line)
    this.pendingSetBreakpoints.set(request.seq, { sourcePath, lines })
  }

  private handleDapResponse(response: DebugProtocol.Response): void {
    if (this.terminal) return
    if (response.command !== 'setBreakpoints') return
    const pending = this.pendingSetBreakpoints.get(response.request_seq)
    this.pendingSetBreakpoints.delete(response.request_seq)
    if (!response.success) return
    const body = response.body as
      DebugProtocol.SetBreakpointsResponse['body'] | undefined
    const breakpoints = body?.breakpoints ?? []
    this.breakpointUpdateQueue = this.breakpointUpdateQueue
      .then(() => this.applySetBreakpointsResponse(breakpoints, pending))
      .catch(() => undefined)
  }

  private async applySetBreakpointsResponse(
    breakpoints: readonly DebugProtocol.Breakpoint[],
    pending: { sourcePath: string; lines: number[] } | undefined,
  ): Promise<void> {
    for (let i = 0; i < breakpoints.length; i += 1) {
      const bp = breakpoints[i]!
      await this.recordAdapterBreakpointAsync(
        bp,
        pending?.sourcePath,
        pending?.lines[i],
      )
    }
    const targetPaths = new Set<string>()
    if (pending?.sourcePath) targetPaths.add(pending.sourcePath)
    for (const bp of breakpoints)
      if (bp.source?.path) targetPaths.add(bp.source.path)
    if (targetPaths.size === 0 && breakpoints.length === 0) {
      this.resolveAllDisarmWaiters()
      return
    }
    for (const target of targetPaths) {
      const canonical = await this.canonicalizePath(target)
      if (!canonical) continue
      const waiters = this.disarmWaiters.get(canonical)
      if (!waiters) continue
      this.disarmWaiters.delete(canonical)
      for (const resolve of waiters) resolve()
    }
  }

  private handleDapEvent(event: DebugProtocol.Event): void {
    if (this.terminal) return
    if (event.event === 'output') {
      const body = event.body as DebugProtocol.OutputEvent['body'] | undefined
      if (
        body &&
        typeof body.output === 'string' &&
        (body.category === 'stdout' || body.category === 'stderr')
      )
        this.launchInput?.onOutput(body.output, body.category)
      return
    }
    if (event.event === 'breakpoint') {
      const body = event.body as
        DebugProtocol.BreakpointEvent['body'] | undefined
      if (body?.breakpoint) {
        const bp = body.breakpoint
        this.breakpointUpdateQueue = this.breakpointUpdateQueue
          .then(() => this.recordAdapterBreakpointAsync(bp))
          .catch(() => undefined)
      }
      return
    }
    if (event.event === 'continued') {
      // Manual resume in Run and Debug invalidates any in-flight capture immediately.
      if (this.activePause || this.activeCaptureAbort) {
        this.clearActivePause()
        this.launchInput?.onResumed()
      }
      return
    }
    if (event.event === 'exited') {
      const body = event.body as DebugProtocol.ExitedEvent['body'] | undefined
      if (typeof body?.exitCode === 'number')
        this.reportedExitCode = body.exitCode
      return
    }
    if (event.event === 'terminated') {
      this.finishIfUnfinished()
      return
    }
    if (event.event === 'stopped') {
      const body = event.body as DebugProtocol.StoppedEvent['body'] | undefined
      if (!body || typeof body.threadId !== 'number') return
      this.pauseQueue = this.pauseQueue
        .then(() => this.processStoppedEvent(body))
        .catch(() => undefined)
    }
  }

  private async recordAdapterBreakpointAsync(
    bp: DebugProtocol.Breakpoint,
    fallbackPath?: string,
    requestedLine?: number,
  ): Promise<void> {
    const bpPath = bp.source?.path ?? fallbackPath
    if (!bpPath || typeof bp.id !== 'number') return
    const canonical = await this.canonicalizePath(bpPath)
    if (!canonical) return
    for (const binding of this.bindings) {
      if (binding.removed || binding.stop.realPath !== canonical) continue
      const matchesLine =
        bp.line === binding.stop.line ||
        requestedLine === binding.stop.line ||
        binding.adapterId === bp.id
      if (!matchesLine) continue
      binding.adapterId = bp.id
      if (bp.verified && typeof bp.line === 'number')
        binding.verifiedLine = bp.line
    }
  }

  /** Checks whether the learner has an enabled breakpoint of their own on the exact same canonical file and line. */
  private async hasCompetingLearnerBreakpoint(
    realPath: string,
    line: number,
  ): Promise<boolean> {
    for (const bp of this.editor.debug.breakpoints) {
      if (this.ownedBreakpointSet.has(bp) || !bp.enabled) continue
      if (!(bp instanceof this.editor.SourceBreakpoint)) continue
      if (bp.location.range.start.line + 1 !== line) continue
      const canonical = await this.canonicalizePath(bp.location.uri.fsPath)
      if (canonical === realPath) return true
    }
    return false
  }

  /** Serialized pause handler implementing Codex P1 #6's explicit pause-ownership rule. */
  private async processStoppedEvent(
    body: DebugProtocol.StoppedEvent['body'],
  ): Promise<void> {
    const claimed = this.claimed ?? this.registration?.getClaimed()
    const input = this.launchInput
    if (
      this.terminal ||
      !claimed ||
      !input ||
      typeof body.threadId !== 'number'
    )
      return
    this.claimed = claimed
    // Ensure pending `setBreakpoints` responses have bound their canonical adapter IDs before attributing this pause.
    await this.breakpointUpdateQueue
    const attribution = await this.resolveOwnedStopBinding(body)
    if (attribution.kind === 'stale') {
      await this.passStaleStop(claimed, attribution.binding, body.threadId)
      return
    }
    const generation = ++this.pauseGeneration
    this.activeCaptureAbort?.abort()
    const captureAbort = new AbortController()
    this.activeCaptureAbort = captureAbort
    const identity: PauseIdentity = {
      sessionId: claimed.sessionId,
      threadId: body.threadId,
      generation,
    }
    if (attribution.kind === 'learner') {
      this.publishLearnerPause(input, identity, generation, attribution.reason)
      return
    }
    await this.inspectAndPublishDeclaredStop({
      claimed,
      input,
      binding: attribution.binding,
      identity,
      generation,
      signal: captureAbort.signal,
    })
  }

  /**
   * Lets the test go on from a stop Codebook already captured.
   * Each declared stop pauses once. Its breakpoint is still armed only when the learner resumed that pause themselves (Codebook disarms it in its own continue), and then the line is reached again in a loop: the hit is Codebook's own leftover, never the learner's pause, so Codebook removes the breakpoint and resumes.
   * @param claimed - The owned debug session.
   * @param binding - The captured stop whose breakpoint was hit again.
   * @param threadId - The stopped thread.
   */
  private async passStaleStop(
    claimed: ClaimedLldbLaunch,
    binding: OwnedRustStopBinding,
    threadId: number,
  ): Promise<void> {
    if (!binding.removed) await this.disarmOwnedStop(binding)
    if (this.terminal) return
    try {
      await claimed.session.customRequest('continue', { threadId })
    } catch (error) {
      // The test is paused with no pause published: end the run rather than leave it reading `running`.
      this.failTerminally(
        new StudyError(
          'RUST_TEST_FAILED',
          'The debugger did not resume the test after a stop that was already captured.',
          undefined,
          undefined,
          error,
          { reason: 'pause-failed' },
        ),
      )
    }
  }

  /** Publishes a learner-owned pause (no `continueArguments`; Codebook never resumes it). */
  private publishLearnerPause(
    input: RustLldbLaunchInput,
    identity: PauseIdentity,
    generation: number,
    reason: string,
  ): void {
    if (this.terminal || this.pauseGeneration !== generation) return
    // A stop the learner caused (a step, their own breakpoint) is not Codebook's.
    codebookStopLedger.recordStop(identity.sessionId, false)
    this.activePause = { identity }
    input.onLearnerPause(identity, reason)
  }

  /** Attributes a DAP `stopped` event either to an unconsumed owned binding or to a learner-pause reason string. */
  private async resolveOwnedStopBinding(
    body: DebugProtocol.StoppedEvent['body'],
  ): Promise<RustStopAttribution> {
    if (body.reason !== 'breakpoint')
      return { kind: 'learner', reason: `Paused for ${body.reason}.` }
    const hitIds = Array.isArray(body.hitBreakpointIds)
      ? body.hitBreakpointIds
      : []
    const hitBindings = this.bindings.filter(
      (item) => item.adapterId !== undefined && hitIds.includes(item.adapterId),
    )
    const declared = hitBindings.find((item) => !item.removed && !item.consumed)
    const stale = hitBindings.find((item) => item.consumed)
    const matched = declared ?? stale
    if (!matched)
      return {
        kind: 'learner',
        reason: 'Paused at a breakpoint that is not a stop of this run.',
      }
    const competing = await this.hasCompetingLearnerBreakpoint(
      matched.stop.realPath,
      matched.stop.line,
    )
    if (competing)
      return {
        kind: 'learner',
        reason:
          'Paused on a line that also holds a breakpoint of the learner; the pause is theirs.',
      }
    return declared
      ? { kind: 'declared', binding: declared }
      : { kind: 'stale', binding: matched }
  }

  /** Inspects the top stack frame and allowlisted Rust locals for an owned stop and publishes the pause and capture. */
  private async inspectAndPublishDeclaredStop(context: {
    claimed: ClaimedLldbLaunch
    input: RustLldbLaunchInput
    binding: OwnedRustStopBinding
    identity: PauseIdentity
    generation: number
    signal: AbortSignal
  }): Promise<void> {
    const { claimed, input, binding, identity, generation, signal } = context
    try {
      const top = await this.readMatchingTopFrame(
        claimed,
        binding,
        identity.threadId,
        signal,
      )
      if (!top) {
        this.publishLearnerPause(
          input,
          identity,
          generation,
          'Paused frame did not match the declared Rust stop source and line.',
        )
        return
      }
      assertConfiguredSourceDocuments(
        input.workspace,
        input.citedSources,
        this.editor.workspace.textDocuments,
      )
      const { facts, unavailable } = await this.readRustFrameFacts(
        claimed,
        top.id,
        binding.stop.inspections,
        signal,
      )
      if (this.terminal || this.pauseGeneration !== generation) return
      binding.consumed = true
      // A declared stop is Codebook's own: the reader gives it the keyboard as it does for the other owned runs.
      codebookStopLedger.recordStop(claimed.sessionId, true)
      const column = top.column > 0 ? top.column : 1
      const sourceInfo = {
        path: binding.stop.declaredPath,
        hash: binding.stop.hash,
        line: top.line,
        column,
      }
      const frameInfo = {
        name: redactSecretText(top.name),
        line: top.line,
        column,
      }
      const capture: RustTestCapture = {
        stopIndex: binding.stop.index,
        source: sourceInfo,
        frame: frameInfo,
        facts,
        unavailableFacts: unavailable,
        capturedAtMs: Date.now(),
      }
      this.activePause = { identity, stopIndex: binding.stop.index }
      input.onDeclaredStop(identity, capture)
    } catch (error) {
      if (
        this.terminal ||
        this.pauseGeneration !== generation ||
        signal.aborted
      )
        return
      const studyError =
        error instanceof StudyError
          ? error
          : new StudyError(
              'RUST_TEST_FAILED',
              `Failed to inspect Rust stop: ${error instanceof Error ? error.message : String(error)}`,
              undefined,
              undefined,
              error,
              { reason: 'pause-failed' },
            )
      this.failTerminally(studyError)
    }
  }

  /** Reads the top DAP stack frame and verifies its canonical path and line match `binding`. */
  private async readMatchingTopFrame(
    claimed: ClaimedLldbLaunch,
    binding: OwnedRustStopBinding,
    threadId: number,
    signal: AbortSignal,
  ): Promise<DebugProtocol.StackFrame | undefined> {
    const stack = (await awaitResponse(
      Promise.resolve(
        claimed.session.customRequest('stackTrace', {
          threadId,
          startFrame: 0,
          levels: 5,
        }),
      ),
      'Rust debugger stackTrace',
      signal,
    )) as DebugProtocol.StackTraceResponse['body']
    const top = stack?.stackFrames?.[0]
    if (!top?.source?.path) return undefined
    const frameRealPath = await this.canonicalizePath(top.source.path)
    const expectedLine = binding.verifiedLine ?? binding.stop.line
    if (frameRealPath !== binding.stop.realPath || top.line !== expectedLine)
      return undefined
    return top
  }

  /** Reads scopes and declared variable paths for one paused Rust frame. */
  private async readRustFrameFacts(
    claimed: ClaimedLldbLaunch,
    frameId: number,
    inspections: CheckedRustStop['inspections'],
    signal: AbortSignal,
  ) {
    const scopesBody = (await awaitResponse(
      Promise.resolve(claimed.session.customRequest('scopes', { frameId })),
      'Rust debugger scopes',
      signal,
    )) as DebugProtocol.ScopesResponse['body']
    return inspectRustVariables(
      async (variablesReference) => {
        const response = (await awaitResponse(
          Promise.resolve(
            claimed.session.customRequest('variables', { variablesReference }),
          ),
          'Rust debugger variables',
          signal,
        )) as DebugProtocol.VariablesResponse['body']
        return Array.isArray(response?.variables) ? response.variables : []
      },
      scopesBody?.scopes ?? [],
      inspections,
      signal,
    )
  }

  private finishIfUnfinished(): void {
    if (this.terminal) return
    this.terminal = true
    this.clearActivePause()
    this.resolveAllDisarmWaiters()
    this.removeAllOwnedBreakpoints()
    this.disposeListeners()
    this.release?.reject(
      new StudyError(
        'RUST_TEST_FAILED',
        'The debug session ended before the test started.',
        undefined,
        undefined,
        undefined,
        { reason: 'launch-failed' },
      ),
    )
    this.launchInput?.onEnded(this.reportedExitCode)
  }

  private failTerminally(error: StudyError): void {
    if (this.terminal) return
    this.terminal = true
    this.clearActivePause()
    this.resolveAllDisarmWaiters()
    this.removeAllOwnedBreakpoints()
    this.disposeListeners()
    this.release?.reject(error)
    this.launchInput?.onFailed(error)
  }
}
