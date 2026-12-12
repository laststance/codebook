import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import { EXTENSION_BUILD_TREE_POLL_MS, RUST_LLDB_DEBUG_TYPE } from './constants'
import { isProcessGroupGone } from './utils/isProcessGroupGone'
import { signalProcessGroup } from './utils/signalProcessGroup'
import { windowsSystemProgramPath } from './utils/windowsSystemProgramPath'

/** Maximum lifetime of an unclaimed `codebookRustOwner` launch token before automatic expiry. */
const LAUNCH_TOKEN_TTL_MS = 30_000

/** Maximum DAP message buffer size (16 MiB) from `lldb-dap` to prevent unbounded growth. */
const MAX_DAP_BUFFER_BYTES = 16 * 1024 * 1024

/** Strict allowlist of `session.configuration` keys accepted for an owned `codebook-lldb` launch. */
const ALLOWED_LAUNCH_CONFIG_KEYS = new Set([
  'type',
  'name',
  'request',
  'program',
  'args',
  'cwd',
  'env',
  'initCommands',
  'internalConsoleOptions',
  'codebookRustOwner',
  '__configurationTarget',
  '__sessionId',
])

/** Immutable launch specification bound to one single-use `codebookRustOwner` token. */
export type ExpectedLldbLaunch = {
  workspace: string
  sessionName: string
  lldbDapExecutable: string
  program: string
  args: readonly string[]
  cwd: string
  env: Readonly<Record<string, string>>
  initCommands: readonly string[]
  onDapRequest?(message: DebugProtocol.Request): void
  /**
   * Called when the editor has sent every breakpoint and asks the debuggee to run (`configurationDone`).
   * The request reaches `lldb-dap` only once this settles without throwing, so a run whose stops did not bind never executes the test; after a refusal the debuggee stays stopped at its entry until the owner ends the session.
   */
  beforeRun?(): Promise<void>
  onDapEvent(message: DebugProtocol.Event): void
  onDapResponse(message: DebugProtocol.Response): void
  onAdapterExit(code: number | null, signal: NodeJS.Signals | null): void
}

/** Handle to one spawned `lldb-dap` process and its OS process tree, injectable for unit tests. */
export type SpawnedLldbProcess = {
  readonly pid: number | undefined
  writeStdin(data: Buffer): void
  onStdout(listener: (chunk: Buffer) => void): void
  onStderr(listener: (chunk: Buffer) => void): void
  onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void
  onError(listener: (error: Error) => void): void
  signalTree(signal: 'SIGTERM' | 'SIGKILL'): void
  isTreeGone(): boolean
}

/** Factory spawning `lldb-dap` in an owned detached process group; tests inject a fake. */
export type LldbProcessSpawner = (
  executable: string,
  env: NodeJS.ProcessEnv,
) => SpawnedLldbProcess

/** Claimed session state returned synchronously once `createDebugAdapterDescriptor` validates and starts `lldb-dap`. */
export type ClaimedLldbLaunch = {
  readonly sessionId: string
  readonly session: vscode.DebugSession
  terminateOwnedTree(deadlineMs: number): Promise<boolean>
}

/** Pending launch registration returned by {@link LldbDebugAdapterHost.registerLaunch}. */
export type RegisteredLldbLaunch = {
  readonly token: string
  readonly configuration: vscode.DebugConfiguration
  /** Synchronously populated before `createDebugAdapterDescriptor` returns. */
  getClaimed(): ClaimedLldbLaunch | undefined
  /** Revokes the pending token so a cancelled or timed-out `startDebugging` cannot claim it later. */
  revoke(): void
}

/** Spawns real `lldb-dap` in a detached POSIX process group (or Windows `taskkill /T /F` tree). */
function defaultSpawnLldbProcess(
  executable: string,
  env: NodeJS.ProcessEnv,
): SpawnedLldbProcess {
  const child: ChildProcess = spawn(executable, [], {
    env,
    detached: process.platform !== 'win32',
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let exited = false
  child.once('close', () => {
    exited = true
  })
  child.once('error', () => {
    exited = true
  })
  const pid = child.pid
  return {
    pid,
    writeStdin(data): void {
      if (!child.stdin || child.stdin.destroyed) return
      child.stdin.write(data)
    },
    onStdout(listener): void {
      child.stdout?.on('data', listener)
    },
    onStderr(listener): void {
      child.stderr?.on('data', listener)
    },
    onExit(listener): void {
      child.once('close', (code, signal) => listener(code, signal))
    },
    onError(listener): void {
      child.once('error', listener)
    },
    signalTree(signal): void {
      if (pid === undefined) return
      if (process.platform !== 'win32') {
        signalProcessGroup(pid, signal)
        return
      }
      const taskkill = windowsSystemProgramPath(['System32', 'taskkill.exe'])
      if (!taskkill) {
        child.kill(signal)
        return
      }
      spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }).on('error', () => undefined)
    },
    isTreeGone() {
      if (pid === undefined) return true
      if (process.platform === 'win32') return exited
      return exited && isProcessGroupGone(pid)
    },
  }
}

/** Encodes one DAP JSON message with `Content-Length` framing. */
function encodeDapMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8')
  return Buffer.concat([header, body])
}

/** Compares two string arrays for exact element-by-element equality. */
function sameStringArray(a: unknown, b: readonly string[]): boolean {
  return (
    Array.isArray(a) &&
    a.length === b.length &&
    a.every((item, index) => item === b[index])
  )
}

/** Compares a configuration `env` object against the immutable expected environment map. */
function sameStringRecord(
  actual: unknown,
  expected: Readonly<Record<string, string>>,
): boolean {
  if (!actual || typeof actual !== 'object' || Array.isArray(actual))
    return false
  const actualEntries = Object.entries(actual as Record<string, unknown>)
  const expectedEntries = Object.entries(expected)
  if (actualEntries.length !== expectedEntries.length) return false
  return expectedEntries.every(
    ([key, value]) => (actual as Record<string, unknown>)[key] === value,
  )
}

/** Canonicalizes a path best-effort via `realpathSync` for workspace ownership checks. */
function tryCanonicalPath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return target
  }
}

/** Validates that a VS Code debug session configuration matches the immutable registered launch with zero extra LLDB fields. */
function validateLaunchConfiguration(
  session: vscode.DebugSession,
  expected: ExpectedLldbLaunch,
): void {
  const config = session.configuration
  for (const key of Object.keys(config)) {
    if (!ALLOWED_LAUNCH_CONFIG_KEYS.has(key))
      throw new Error(
        `Unexpected codebook-lldb launch property "${key}" was refused.`,
      )
  }
  if (
    config.type !== RUST_LLDB_DEBUG_TYPE ||
    config.request !== 'launch' ||
    config.name !== expected.sessionName ||
    config.program !== expected.program ||
    config.cwd !== expected.cwd ||
    config.internalConsoleOptions !== 'neverOpen' ||
    !sameStringArray(config.args, expected.args) ||
    !sameStringArray(config.initCommands, expected.initCommands) ||
    !sameStringRecord(config.env, expected.env)
  )
    throw new Error(
      'codebook-lldb launch configuration did not match the registered Codebook rust-test launch.',
    )
  if (session.workspaceFolder) {
    const folderReal = tryCanonicalPath(session.workspaceFolder.uri.fsPath)
    const expectedReal = tryCanonicalPath(expected.workspace)
    if (folderReal !== expectedReal)
      throw new Error(
        'codebook-lldb launch workspace did not match the registered Codebook workspace.',
      )
  }
}

/**
 * Inline VS Code debug adapter bridging stdio DAP frames directly to an owned detached-process-group `lldb-dap` child.
 *
 * Why it exists: `DebugAdapterExecutable` hides the `lldb-dap` child handle inside VS Code, preventing spawn-time process-group ownership and deterministic teardown; bridging directly gives synchronous wire-level launch enforcement, exact DAP observation, and guaranteed process-tree termination without PID-reuse guesses.
 * Created exclusively by {@link LldbDebugAdapterHost}.
 */
export class InlineLldbDebugAdapter implements vscode.DebugAdapter {
  private readonly emitter: vscode.EventEmitter<vscode.DebugProtocolMessage>
  readonly onDidSendMessage: vscode.Event<vscode.DebugProtocolMessage>
  private buffer: Buffer = Buffer.alloc(0)
  private disposed = false

  constructor(
    private readonly proc: SpawnedLldbProcess,
    private readonly expected: ExpectedLldbLaunch,
    EventEmitterCtor: typeof vscode.EventEmitter = vscode.EventEmitter,
  ) {
    this.emitter = new EventEmitterCtor<vscode.DebugProtocolMessage>()
    this.onDidSendMessage = this.emitter.event
    this.proc.onStdout((chunk) => this.consumeStdout(chunk))
    this.proc.onStderr(() => undefined)
    this.proc.onExit((code, signal) =>
      this.expected.onAdapterExit(code, signal),
    )
    this.proc.onError(() => this.expected.onAdapterExit(null, null))
  }

  handleMessage(message: vscode.DebugProtocolMessage): void {
    if (this.disposed) return
    const payload = message as DebugProtocol.ProtocolMessage
    // Defense-in-depth: rewrite wire-level `launch` request arguments strictly to the immutable registered launch.
    if (payload.type === 'request') {
      const request = payload as DebugProtocol.Request
      this.expected.onDapRequest?.(request)
      if (request.command === 'launch') {
        const sealed: DebugProtocol.Request = {
          seq: request.seq,
          type: 'request',
          command: 'launch',
          arguments: {
            program: this.expected.program,
            args: [...this.expected.args],
            cwd: this.expected.cwd,
            env: { ...this.expected.env },
            initCommands: [...this.expected.initCommands],
          },
        }
        this.proc.writeStdin(encodeDapMessage(sealed))
        return
      }
      // The debuggee starts running at `configurationDone`: hold it until the owner has judged the breakpoints.
      if (request.command === 'configurationDone' && this.expected.beforeRun) {
        void this.forwardOnceAllowed(message, this.expected.beforeRun())
        return
      }
    }
    this.proc.writeStdin(encodeDapMessage(message))
  }

  /** Forwards a held request once the owner allows the run; a refusal drops it, and the owner ends the session. */
  private async forwardOnceAllowed(
    message: vscode.DebugProtocolMessage,
    allowed: Promise<void>,
  ): Promise<void> {
    try {
      await allowed
    } catch {
      return
    }
    if (!this.disposed) this.proc.writeStdin(encodeDapMessage(message))
  }

  /** Terminates the spawned `lldb-dap` process group within `deadlineMs` (`SIGTERM`, then `SIGKILL`) and reports whether tree exit was confirmed. */
  async terminateOwnedTree(deadlineMs: number): Promise<boolean> {
    if (this.proc.isTreeGone()) return true
    const endAt = Date.now() + Math.max(0, deadlineMs)
    const signals: Array<'SIGTERM' | 'SIGKILL'> = ['SIGTERM', 'SIGKILL']
    for (const sig of signals) {
      try {
        this.proc.signalTree(sig)
      } catch {
        return this.proc.isTreeGone()
      }
      const stepUntil =
        sig === 'SIGTERM'
          ? Math.min(
              endAt,
              Date.now() + Math.max(50, Math.floor(deadlineMs / 2)),
            )
          : endAt
      while (Date.now() < stepUntil) {
        if (this.proc.isTreeGone()) return true
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(EXTENSION_BUILD_TREE_POLL_MS, 50)),
        )
      }
      if (this.proc.isTreeGone()) return true
    }
    return this.proc.isTreeGone()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.emitter.dispose()
    if (!this.proc.isTreeGone()) {
      try {
        this.proc.signalTree('SIGTERM')
      } catch {
        // Ignore disposal signal error; explicit `terminateOwnedTree` reports unconfirmed cleanup.
      }
    }
  }

  private consumeStdout(chunk: Buffer): void {
    if (this.buffer.length + chunk.length > MAX_DAP_BUFFER_BYTES) {
      this.buffer = Buffer.alloc(0)
      return
    }
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (true) {
      const separator = this.buffer.indexOf('\r\n\r\n')
      if (separator === -1) break
      const header = this.buffer.subarray(0, separator).toString('utf8')
      const match = /Content-Length:\s*(\d+)/i.exec(header)
      if (!match) {
        this.buffer = this.buffer.subarray(separator + 4)
        continue
      }
      const length = Number(match[1])
      if (!Number.isSafeInteger(length) || length > MAX_DAP_BUFFER_BYTES) {
        this.buffer = Buffer.alloc(0)
        break
      }
      const frameEnd = separator + 4 + length
      if (this.buffer.length < frameEnd) break
      const rawBody = this.buffer
        .subarray(separator + 4, frameEnd)
        .toString('utf8')
      this.buffer = this.buffer.subarray(frameEnd)
      this.dispatchIncoming(rawBody)
    }
  }

  private dispatchIncoming(rawBody: string): void {
    let parsed: DebugProtocol.ProtocolMessage
    try {
      parsed = JSON.parse(rawBody) as DebugProtocol.ProtocolMessage
    } catch {
      return
    }
    if (parsed.type === 'event')
      this.expected.onDapEvent(parsed as DebugProtocol.Event)
    else if (parsed.type === 'response')
      this.expected.onDapResponse(parsed as DebugProtocol.Response)
    if (!this.disposed) this.emitter.fire(parsed)
  }
}

type PendingEntry = {
  expected: ExpectedLldbLaunch
  expiresAtMs: number
  onClaimed(claim: ClaimedLldbLaunch): void
}

/**
 * Registers Codebook's built-in `codebook-lldb` debug adapter factory and enforces immutable single-use owner tokens for every `rust-test` launch.
 *
 * Why it exists: VS Code exposes every contributed debugger type to `launch.json`; binding a random, expiring, single-use token to the full expected launch prevents unowned or altered LLDB invocations while preserving native Run and Debug UI integration.
 * Instantiated once in `extension.ts` during extension activation and injected into `VscodeRustLldbDebugger`.
 *
 * @example
 * ```ts
 * const host = new LldbDebugAdapterHost(vscode)
 * const reg = host.registerLaunch(expectedLaunch)
 * await vscode.debug.startDebugging(folder, reg.configuration)
 * ```
 */
export class LldbDebugAdapterHost implements vscode.Disposable {
  private readonly pending = new Map<string, PendingEntry>()
  private readonly disposable: vscode.Disposable
  private closed = false

  constructor(
    private readonly editor: Pick<
      typeof vscode,
      'DebugAdapterInlineImplementation'
    > & {
      EventEmitter?: typeof vscode.EventEmitter
      debug: Pick<typeof vscode.debug, 'registerDebugAdapterDescriptorFactory'>
    },
    private readonly spawnLldb: LldbProcessSpawner = defaultSpawnLldbProcess,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.disposable = this.editor.debug.registerDebugAdapterDescriptorFactory(
      RUST_LLDB_DEBUG_TYPE,
      {
        createDebugAdapterDescriptor: (session) =>
          this.createDescriptor(session),
      },
    )
  }

  /** Registers one immutable launch expectation and returns its single-use launch configuration and revocation handle. */
  registerLaunch(expected: ExpectedLldbLaunch): RegisteredLldbLaunch {
    if (this.closed)
      throw new Error('Codebook Rust debug adapter host is disposed.')
    const token = randomUUID()
    let claimed: ClaimedLldbLaunch | undefined
    this.pending.set(token, {
      expected,
      expiresAtMs: this.nowMs() + LAUNCH_TOKEN_TTL_MS,
      onClaimed(claim) {
        claimed = claim
      },
    })
    const configuration: vscode.DebugConfiguration = {
      type: RUST_LLDB_DEBUG_TYPE,
      name: expected.sessionName,
      request: 'launch',
      program: expected.program,
      args: [...expected.args],
      cwd: expected.cwd,
      env: { ...expected.env },
      initCommands: [...expected.initCommands],
      internalConsoleOptions: 'neverOpen',
      codebookRustOwner: token,
    }
    return {
      token,
      configuration,
      getClaimed: () => claimed,
      revoke: (): void => {
        this.pending.delete(token)
      },
    }
  }

  dispose(): void {
    this.closed = true
    this.pending.clear()
    this.disposable.dispose()
  }

  private createDescriptor(
    session: vscode.DebugSession,
  ): vscode.DebugAdapterDescriptor {
    const token = session.configuration.codebookRustOwner
    if (this.closed || typeof token !== 'string')
      throw new Error(
        "Codebook Rust debugging is started by Codebook's rust-test run, not directly from launch.json.",
      )
    const entry = this.pending.get(token)
    if (!entry)
      throw new Error(
        "Codebook Rust debugging is started by Codebook's rust-test run, not directly from launch.json.",
      )
    // Consume token atomically before any further validation so a failed or replayed token cannot be retried.
    this.pending.delete(token)
    if (this.nowMs() > entry.expiresAtMs)
      throw new Error(
        'Codebook Rust debug launch token expired before startup.',
      )
    validateLaunchConfiguration(session, entry.expected)
    const proc = this.spawnLldb(entry.expected.lldbDapExecutable, {
      ...entry.expected.env,
    })
    const adapter = new InlineLldbDebugAdapter(
      proc,
      entry.expected,
      this.editor.EventEmitter ?? vscode.EventEmitter,
    )
    entry.onClaimed({
      sessionId: session.id,
      session,
      terminateOwnedTree: (deadlineMs) =>
        adapter.terminateOwnedTree(deadlineMs),
    })
    return new this.editor.DebugAdapterInlineImplementation(adapter)
  }
}
