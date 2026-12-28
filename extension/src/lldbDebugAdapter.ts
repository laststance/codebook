import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import {
  BASH_DEBUG_TYPE,
  EXTENSION_BUILD_TREE_POLL_MS,
  LLDB_DAP_HEADER_SEPARATOR,
  LLDB_DAP_MAX_BODY_BYTES,
  LLDB_DAP_MAX_HEADER_BYTES,
  LLDB_DAP_SIGTERM_MIN_WAIT_MS,
  LLDB_DAP_TREE_POLL_MAX_MS,
  PHP_DEBUG_TYPE,
  RUST_LLDB_DEBUG_TYPE,
  RUST_LLDB_LAUNCH_TOKEN_TTL_MS,
} from './constants'
import type { DebugSessionId, StopIndex } from './domainTypes'
import { addModuleCommand } from './utils/addModuleCommand'
import type { ProcessTreeSignal } from './utils/buildProcessTypes'
import { isProcessGroupGone } from './utils/isProcessGroupGone'
import { isUnchangedFile } from './utils/isUnchangedFile'
import type { LldbTestEntry } from './utils/lldbBreakpointTables'
import type { LldbRunProfile } from './utils/lldbRunWords'
import {
  LldbSessionGate,
  type LldbGateNotice,
  type LldbGateStop,
} from './utils/lldbSessionGate'
import { type HeldLldbRequest, LldbTestScope } from './utils/lldbTestScope'
import type { RustTargetEvidence } from './utils/nextRustTargetEvidence'
import type { FileIdentity } from './utils/readFileIdentity'
import { sendGroupSignal } from './utils/sendGroupSignal'
import {
  isUnchangedDirectory,
  type DirectoryIdentity,
} from './utils/verifyRustBinCwd'
import { watchBuildTree } from './utils/watchBuildTree'
import { windowsSystemProgramPath } from './utils/windowsSystemProgramPath'
import { withLocatedBreakpoints } from './utils/withLocatedBreakpoints'

/** The refusal of a `codebook-lldb` session no pending launch token names: a `launch.json` entry, or a token Codebook never registered. */
const NOT_FROM_LAUNCH_JSON =
  "Codebook Rust debugging is started by Codebook's rust-test run, not directly from launch.json."

/** The refusal of a session whose run Codebook stopped before the editor started it (a cancelled or timed-out launch revoked its token). */
const STOPPED_BEFORE_START =
  'This Codebook rust-test run was stopped before its debugger started; nothing ran. Start a new run from Codebook.'

/**
 * Strict allowlist of `session.configuration` keys accepted for an owned `codebook-lldb` launch: the session's identity only.
 * The test's program, arguments, folder, environment and init commands never enter the configuration: other extensions read a session's configuration, and the editor substitutes `${…}` variables in it before the adapter starts. The sealed `launch` sends them to `lldb-dap` from the registration.
 */
const ALLOWED_LAUNCH_CONFIG_KEYS = new Set([
  'type',
  'name',
  'request',
  'internalConsoleOptions',
  'codebookRustOwner',
  '__configurationTarget',
  '__sessionId',
])

/** Requests the adapter answers with an error and never forwards: Codebook runs the test once, and `lldb-dap` would start a process the run never registered (it advertises `supportsRestartRequest`, so the editor's Restart button sends `restart`). */
const REFUSED_REQUESTS = new Set(['restart', 'attach'])

/** The answer to a request that would run the test a second time: `restart`, `attach`, or a second `launch`. */
const RUNS_ONCE =
  'Codebook runs the test once; start a new Codebook run to run it again.'

/** How a refusal names the run: a Rust binary's session has always read as `rust-test`. */
function runNameOf(profile: LldbRunProfile | undefined): string {
  return profile === undefined || profile === 'rust-bin' ? 'rust-test' : profile
}

/** The answer to a `launch` that arrives after the owner admitted a stop or a failure of the run: no test is started for a run that ended. */
function launchAfterEnd(profile: LldbRunProfile | undefined): string {
  return `This Codebook ${runNameOf(profile)} run ended before its test was launched; nothing ran. Start a new run from Codebook.`
}

/** Immutable launch specification bound to one single-use `codebookRustOwner` token. */
export type ExpectedLldbLaunch = {
  /** Which run profile registered this launch (`'rust-test'` by default). */
  runProfile?: LldbRunProfile
  workspace: string
  sessionName: string
  lldbDapExecutable: string
  /** The debugger of a language `lldb-dap` does not know, run inside the extension host in its place; it is started where `lldb-dap` would be. */
  ownDebugger?: OwnDebugger
  program: string
  /** The test binary's identity recorded where its hash was checked ({@link verifyRustBinaryForLaunch}); the editor's `configurationDone` reaches `lldb-dap` only while {@link ExpectedLldbLaunch.program} still names that file ({@link LldbSessionGate.launchVerdict}). Set by every run; a launch without it (unit tests of the adapter alone) is not compared. */
  programIdentity?: FileIdentity
  args: readonly string[]
  cwd: string
  /** Directory `{ dev, ino }` identity recorded when `cwd` was approved; re-verified synchronously right before forwarding sealed DAP `launch` so a swapped folder prevents launching. */
  cwdIdentity?: DirectoryIdentity
  /** The test process's environment, sent only in the DAP `launch` arguments (Cargo's, as {@link captureRustTestEnvironment} recorded it). */
  env: Readonly<Record<string, string>>
  /** `lldb-dap`'s own environment: the trusted allowlist of {@link buildRustEnvironment}; a repository's `[env]` value never reaches the debugger process. */
  adapterEnv: Readonly<Record<string, string>>
  initCommands: readonly string[]
  /** The stops Codebook declared: the editor's `configurationDone`, which lets the test run, reaches `lldb-dap` only once each is bound in its own file on its own line ({@link LldbSessionGate.launchVerdict}); none by default. */
  declaredStops?: readonly LldbGateStop[]
  /** The library with the code to pause in, for a program that loads it only once it runs (a test runner and its bundle). `lldb-dap` learns of it before the breakpoints are set, so each one's line is known before the program is released; with a changed file nothing starts. */
  testBundle?: { path: string; identity: FileIdentity }
  /** Keeps the declared stops to one test of a program that runs many ({@link LldbTestScope}); without it every declared stop is armed from the start. */
  testScope?: {
    entry: LldbTestEntry
    /** The program reached the test; `functionName` is the function that holds the test's body. */
    onEntered(functionName: string): void
    /** A declared stop was hit on a thread that does not hold the test's body, while another one does; it was not shown. */
    onUnattributedHit(stopIndex: StopIndex): void
    /** Whether the learner has a breakpoint of their own on the line of this stop. */
    hasLearnerBreakpoint(stopIndex: StopIndex): boolean
  }
  /** Rewrites the debugger's text of a value before anyone reads it ({@link readableSwiftValue}); without it a value stays as `lldb-dap` wrote it. */
  readableValue?(value: string, type: string | undefined): string
  /** Hears each editor request the adapter does not refuse, before it goes on to `lldb-dap`; a refused one ({@link InlineLldbDebugAdapter.refusalOf}, a Codebook `continue` the gate refused) is never heard. */
  onDapRequest?(message: DebugProtocol.Request): void
  /** Hears what the session's gate decided (a pause, its end, the outcome of Codebook's `continue`, a withdrawn stop, the launch verdict), synchronously, in the order of the messages that caused it, before each message goes on. */
  onGateNotice?(notice: LldbGateNotice): void
  /** Whether the owner still waits for its `continue` of this id; a request it gave up (its bound passed, the run ended) is refused when it reaches the adapter. None is live by default. */
  isCodebookContinueLive?(requestId: number): boolean
  /** Whether the owner admitted a stop or a failure of the run; a held `configurationDone` is never forwarded then, and a `launch` arriving then is refused. */
  isStopAdmitted(): boolean
  /** Optional sanitizer applied to DAP `output` text forwarded to the editor's Debug Console (`rust-bin` masks private roots, secrets, and sensitive CLI argument values here). Throwing fails closed by dropping the editor event. */
  sanitizeEditorOutput?: (text: string) => string
  /** Whether a stop of the run has spent its time budget; the editor's disposal of the adapter ({@link InlineLldbDebugAdapter.dispose}) then sends no signal, since that stop already reported its cleanup. None is spent by default. */
  isStopBudgetSpent?(): boolean
  onDapEvent(message: DebugProtocol.Event): void
  onDapResponse(message: DebugProtocol.Response): void
  onAdapterExit(code: number | null, signal: NodeJS.Signals | null): void
  /** Called once when `lldb-dap`'s message stream cannot be read any more (a header or a body over its bound, a header without a length, a body that is not JSON, a breakpoint answer without a list); the adapter reads nothing after it, because a session that lost one message can only hang. */
  onProtocolFailure(reason: string): void
}

/** A debugger of Codebook's own that speaks `lldb-dap`'s framed messages ({@link BashDebugServer}, {@link PhpDebugServer}, {@link PhpRequestDebugServer}). */
export type OwnDebugger = {
  /** The session's contributed debug type. */
  readonly debugType: typeof BASH_DEBUG_TYPE | typeof PHP_DEBUG_TYPE
  /** Creates the debugger of one session; nothing of the repository runs yet. */
  start(): SpawnedLldbProcess
  /** Gives the sentence a request is answered with instead of reaching the debugger and the gate; a pause then stays whose it was. */
  refusalOf(command: string): string | undefined
  /**
   * Set when a declared stop keeps its line: the first pause that names it is the stop's, also where a breakpoint of the learner stands there, too; every later one is theirs.
   * Without it a line that the learner marked, too, is theirs from the start.
   */
  readonly keepsStopLines?: true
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
  /** Called when the adapter could not be started. */
  onError(listener: (error: Error) => void): void
  signalTree(signal: ProcessTreeSignal): void
  isTreeGone(): boolean
}

/** Factory spawning `lldb-dap` in an owned detached process group; tests inject a fake. */
export type LldbProcessSpawner = (
  executable: string,
  env: NodeJS.ProcessEnv,
) => SpawnedLldbProcess

/** Claimed session state returned synchronously once `createDebugAdapterDescriptor` validates and starts `lldb-dap`. */
export type ClaimedLldbLaunch = {
  readonly sessionId: DebugSessionId
  readonly session: vscode.DebugSession
  /** The `lldb-dap` process Codebook spawned for the session; it leads its own process group, so the id also names that group. */
  readonly adapterPid: number | undefined
  terminateOwnedTree(
    deadlineMs: number,
    deadlineAtMs?: number,
  ): Promise<boolean>
  /** What the session's DAP stream told about the test process so far ({@link LldbSessionGate.targetEvidence}). */
  targetEvidence(): RustTargetEvidence
  /** Whether the test is still paused at the pause of this generation ({@link LldbSessionGate.isCurrentPause}). */
  isCurrentPause(generation: number): boolean
  /** Whether that pause is still current and Codebook's to resume: no Debug Console command ran at it ({@link LldbSessionGate.mayCodebookResume}). */
  mayCodebookResume(generation: number): boolean
  /** Whether a tagged Codebook scope `variables` read at `generation` was refused because another frame's `scopes` ran first ({@link LldbSessionGate.wasScopeReadFrameChanged}). */
  wasScopeReadFrameChanged(generation: number, readId: number): boolean
}

/** Pending launch registration returned by {@link LldbDebugAdapterHost.registerLaunch}. */
export type RegisteredLldbLaunch = {
  readonly token: string
  /** The session's identity for `startDebugging`: type, name, request, console option and token; no launch field and no environment. */
  readonly configuration: vscode.DebugConfiguration
  /** Synchronously populated before `createDebugAdapterDescriptor` returns. */
  getClaimed(): ClaimedLldbLaunch | undefined
  /** Revokes the pending token so a cancelled or timed-out `startDebugging` cannot claim it later. */
  revoke(): void
}

/**
 * Spawns real `lldb-dap` in a detached POSIX process group (or Windows `taskkill /T /F` tree); the default {@link LldbProcessSpawner} of {@link LldbDebugAdapterHost}.
 * Every stream and the process get an `error` listener: a write after the adapter exited (`EPIPE`) or a failed signal must not throw in the extension host.
 * The adapter's group is watched from its exit on ({@link watchBuildTree}): once seen gone, its id is never probed or signalled again, since the system may hand it to another group.
 * @param executable - The verified `lldb-dap` path.
 * @param env - The adapter's complete environment.
 * @returns The process handle.
 * @example const adapter = spawnLldbDapProcess('/Library/Developer/CommandLineTools/usr/bin/lldb-dap', env)
 */
export function spawnLldbDapProcess(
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
  // `error` also fires on a live child (a failed signal); only a child that never started has exited by it.
  child.on('error', () => {
    if (child.pid === undefined) exited = true
  })
  // A write to an adapter that has exited fails asynchronously on its stdin; the exit itself reports the end.
  child.stdin?.on('error', () => undefined)
  const pid = child.pid
  const group = watchBuildTree({
    // Only the adapter's own exit counts: an `error` of a live child (a failed signal) is none.
    hasLeaderExited: () =>
      pid === undefined || child.exitCode !== null || child.signalCode !== null,
    // Windows has no process group to probe; the adapter's exit is the best signal there.
    probe: () =>
      pid === undefined ||
      process.platform === 'win32' ||
      isProcessGroupGone(pid),
    deliver(signal) {
      if (pid === undefined) return undefined
      // The system's answer to a group signal reaches the watcher, which latches an end it proves.
      if (process.platform !== 'win32') return sendGroupSignal(pid, signal)
      const taskkill = windowsSystemProgramPath(['System32', 'taskkill.exe'])
      if (!taskkill) {
        child.kill(signal)
        return undefined
      }
      spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }).on('error', () => undefined)
      return undefined
    },
    pollMs: EXTENSION_BUILD_TREE_POLL_MS,
  })
  // The first look comes at the adapter's exit itself, not at its `close`, which waits for every holder of its output to let go.
  child.once('exit', () => {
    group.isTreeGone()
  })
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
      child.on('error', (error) => {
        // Only a start failure ends the adapter; a failed signal to a live one does not.
        if (child.pid === undefined) listener(error)
      })
    },
    signalTree: group.signalTree,
    isTreeGone() {
      // The adapter counts as ended once its output closed as well; a failed probe reads present, and the stop reports it unconfirmed.
      return pid === undefined || (exited && group.isTreeGone())
    },
  }
}

/** Encodes one DAP JSON message with `Content-Length` framing. */
function encodeDapMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8')
  return Buffer.concat([header, body])
}

/**
 * Reads one DAP message body `lldb-dap` sent.
 * Called by {@link InlineLldbDebugAdapter} for each framed message; a failure ends the stream, since reading the `type` of `null` would throw inside the stdout listener.
 * @param rawBody - The message body, as framed.
 * @returns The message, or the reason the stream fails: a body that is not JSON, or JSON that is no object (`null`, a number, an array).
 * @example
 * parseDapBody('{"seq":1,"type":"event","event":"terminated"}') // => { seq: 1, type: 'event', event: 'terminated' }
 * parseDapBody('null') // => 'lldb-dap sent a message that is not a JSON object'
 */
function parseDapBody(rawBody: string): DebugProtocol.ProtocolMessage | string {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return 'lldb-dap sent a message that is not JSON'
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return 'lldb-dap sent a message that is not a JSON object'
  const message = parsed as DebugProtocol.ProtocolMessage
  return malformedBreakpointsReason(message) ?? message
}

/**
 * Says why a successful answer's breakpoint list cannot be read: the session's gate spreads a `setBreakpoints` answer's `breakpoints` and reads each entry's fields, so a list that is missing, no array, or holds an entry that is no object would throw inside the stdout listener.
 * Called by {@link parseDapBody} for each message, before the gate sees it; an error answer keeps no breakpoint and is not checked.
 * @param message - A message `lldb-dap` sent, already known to be an object.
 * @returns The reason the stream fails, or `undefined` when the message carries no breakpoint list to check or a well-formed one.
 * @example
 * malformedBreakpointsReason({ seq: 4, type: 'response', request_seq: 3, command: 'setBreakpoints', success: true, body: { breakpoints: {} } }) // => 'lldb-dap answered a breakpoint request without a list of breakpoints'
 * malformedBreakpointsReason({ seq: 5, type: 'response', request_seq: 4, command: 'setBreakpoints', success: false }) // => undefined
 */
function malformedBreakpointsReason(
  message: DebugProtocol.ProtocolMessage,
): string | undefined {
  if (message.type !== 'response') return undefined
  const response = message as DebugProtocol.Response
  if (!response.success) return undefined
  const breakpoints: unknown = (
    response.body as { breakpoints?: unknown } | undefined
  )?.breakpoints
  // Only a `setBreakpoints` answer must carry the list; another answer may carry one (setFunctionBreakpoints), checked alike.
  if (breakpoints === undefined && response.command !== 'setBreakpoints')
    return undefined
  const isList =
    Array.isArray(breakpoints) &&
    breakpoints.every(
      (entry: unknown) =>
        typeof entry === 'object' && entry !== null && !Array.isArray(entry),
    )
  // A fixed sentence: the command text is lldb-dap's and reaches the run's error.
  return isList
    ? undefined
    : 'lldb-dap answered a breakpoint request without a list of breakpoints'
}

/** Applies optional `sanitizeEditorOutput` to an `output` event's text, returning `undefined` (fail closed) if the sanitizer throws. */
function sanitizedEditorOutputText(
  text: string,
  sanitizeEditorOutput?: (text: string) => string,
): string | undefined {
  if (!sanitizeEditorOutput || typeof text !== 'string') return text
  try {
    return sanitizeEditorOutput(text)
  } catch {
    // Fail closed: omit the Debug Console event rather than leaking unsanitized output.
    return undefined
  }
}

/**
 * Gives the message the editor receives for one message `lldb-dap` sent: an `output` event of category `important` goes on with category `console`, and when `sanitizeEditorOutput` is configured, its `output` text is sanitized fail-closed (dropping the event if the sanitizer throws); every other message goes on as it came.
 * Why it exists: the editor shows an `important` output as a notification (`warning: This version of LLDB has no plugin for the language "rust"…`), and `rust-bin` masks sensitive CLI argument values and secrets before they reach the editor's Debug Console.
 * Called by {@link InlineLldbDebugAdapter} for each message before the editor gets it; the owner still receives the message as `lldb-dap` sent it.
 * @param message - The message `lldb-dap` sent.
 * @param sanitizeEditorOutput - Optional sanitizer for Debug Console `output` text.
 * @returns The message for the editor, or `undefined` when sanitization throws (fail closed).
 * @example
 * editorMessageOf({ seq: 4, type: 'event', event: 'output', body: { category: 'important', output: 'warning: …' } })
 * // => { seq: 4, type: 'event', event: 'output', body: { category: 'console', output: 'warning: …' } }
 */
function editorMessageOf(
  message: DebugProtocol.ProtocolMessage,
  sanitizeEditorOutput?: (text: string) => string,
): DebugProtocol.ProtocolMessage | undefined {
  if (
    message.type !== 'event' ||
    (message as DebugProtocol.Event).event !== 'output'
  )
    return message
  const event = message as DebugProtocol.OutputEvent
  const body: DebugProtocol.OutputEvent['body'] | undefined = event.body
  if (!body) return message
  const output = sanitizedEditorOutputText(body.output, sanitizeEditorOutput)
  if (output === undefined) return undefined
  const shown: DebugProtocol.OutputEvent = {
    ...event,
    body: { ...body, output },
  }
  if (body.category === 'important') shown.body.category = 'console'
  return shown
}

/**
 * Gives an answer to `variables` or `evaluate` with every value's text rewritten; any other message as it is.
 * Called by {@link InlineLldbDebugAdapter} for each message when the launch names a rewriting.
 * @param message - A message of `lldb-dap`.
 * @param readableValue - The rewriting of the launch's language.
 * @returns The message to hand on.
 * @example withReadableValues(answer, readableSwiftValue) // `{ value: 'nil nil' }` reads `{ value: 'nil' }`
 */
function withReadableValues(
  message: DebugProtocol.ProtocolMessage,
  readableValue: NonNullable<ExpectedLldbLaunch['readableValue']>,
): DebugProtocol.ProtocolMessage {
  if (message.type !== 'response') return message
  const response = message as DebugProtocol.Response
  if (!response.success) return message
  if (response.command === 'variables') {
    const body = response.body as
      DebugProtocol.VariablesResponse['body'] | undefined
    if (!Array.isArray(body?.variables)) return message
    const variables = body.variables.map((variable) => ({
      ...variable,
      value: readableValue(variable.value, variable.type),
    }))
    const readable: DebugProtocol.Response = {
      ...response,
      body: { ...body, variables },
    }
    return readable
  }
  if (response.command !== 'evaluate') return message
  const body = response.body as
    DebugProtocol.EvaluateResponse['body'] | undefined
  // A Debug Console command answers with text of its own and no type.
  if (typeof body?.result !== 'string' || body.type === undefined)
    return message
  const readable: DebugProtocol.Response = {
    ...response,
    body: { ...body, result: readableValue(body.result, body.type) },
  }
  return readable
}

/** Canonicalizes a path best-effort via `realpathSync` for workspace ownership checks. */
function tryCanonicalPath(target: string): string {
  try {
    return realpathSync(target)
  } catch {
    return target
  }
}

/** The contributed debug type of a launch. */
function debugTypeOf(
  expected: Pick<ExpectedLldbLaunch, 'ownDebugger'>,
): string {
  return expected.ownDebugger?.debugType ?? RUST_LLDB_DEBUG_TYPE
}

/**
 * Tells whether the identity fields of a session configuration equal the registered launch.
 *
 * Why it exists: the adapter accepts only the session Codebook registered, so each field the configuration carries is compared, not merely present; the launch itself is sealed from the registration ({@link InlineLldbDebugAdapter}).
 * Called by {@link validateLaunchConfiguration} after the key allowlist passed.
 *
 * @param config - The `session.configuration` VS Code passes to the adapter factory.
 * @param expected - The immutable launch Codebook registered for this run.
 * @returns `true` only when type, request, name and console option all match.
 *
 * @example
 * ```ts
 * matchesRegisteredLaunch({ ...registered, internalConsoleOptions: 'openOnSessionStart' }, expected) // => false
 * ```
 */
function matchesRegisteredLaunch(
  config: vscode.DebugConfiguration,
  expected: ExpectedLldbLaunch,
): boolean {
  return (
    config.type === debugTypeOf(expected) &&
    config.request === 'launch' &&
    config.name === expected.sessionName &&
    config.internalConsoleOptions === 'neverOpen'
  )
}

/** Validates that a VS Code debug session configuration carries the registered session's identity and nothing else (no LLDB field, no launch field). */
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
  if (!matchesRegisteredLaunch(config, expected))
    throw new Error(
      `codebook-lldb launch configuration did not match the registered Codebook ${runNameOf(expected.runProfile)} launch.`,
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
  /** Set once the stream could not be read; nothing after it is read. */
  private streamFailed = false
  /** The one record of the session's state every message passes, in order: who may resume a pause, which breakpoints are Codebook's stops, whether the test may run, and what the stream told about the test process (a `launch` already forwarded is refused a second time from it). */
  private readonly gate: LldbSessionGate
  /** The editor's `configurationDone`, held until the gate decides it ({@link InlineLldbDebugAdapter.settleHeldConfigurationDone}). */
  private heldConfigurationDone?: DebugProtocol.Request
  /** Between `lldb-dap` and the gate when the launch belongs to one test of many. */
  private readonly testScope?: LldbTestScope

  constructor(
    private readonly proc: SpawnedLldbProcess,
    private readonly expected: ExpectedLldbLaunch,
    EventEmitterCtor: typeof vscode.EventEmitter = vscode.EventEmitter,
  ) {
    this.emitter = new EventEmitterCtor<vscode.DebugProtocolMessage>()
    this.onDidSendMessage = this.emitter.event
    this.gate = new LldbSessionGate(
      expected.declaredStops ?? [],
      (requestId) => expected.isCodebookContinueLive?.(requestId) ?? false,
      expected.programIdentity && {
        path: expected.program,
        identity: expected.programIdentity,
      },
    )
    if (expected.testScope)
      this.testScope = new LldbTestScope({
        stops: expected.declaredStops ?? [],
        ...expected.testScope,
        send: (request) => this.proc.writeStdin(encodeDapMessage(request)),
        deliver: (message) => this.deliverMessage(message),
        takeHeldRequest: (held) => this.takeHeldRequest(held),
        currentPause: () => this.gate.currentPause(),
        mayPassUnseenStop: () => this.gate.mayPassUnseenStop(),
        onWithdrawn: () => this.settleHeldConfigurationDone(),
        fail: (reason) => this.failStream(reason),
      })
    this.proc.onStdout((chunk) => this.consumeStdout(chunk))
    this.proc.onStderr(() => undefined)
    this.proc.onExit((code, signal) => {
      // No answer comes any more.
      this.testScope?.dispose()
      this.expected.onAdapterExit(code, signal)
    })
    this.proc.onError(() => this.expected.onAdapterExit(null, null))
  }

  handleMessage(message: vscode.DebugProtocolMessage): void {
    if (this.disposed) return
    const payload = message as DebugProtocol.ProtocolMessage
    if (payload.type === 'request')
      this.handleRequest(payload as DebugProtocol.Request)
    else this.proc.writeStdin(encodeDapMessage(message))
  }

  /**
   * Takes one editor request: a refused one is answered with an error; `launch` goes on sealed to the registered launch; `configurationDone` is held until the gate decides it; every other request passes the gate, which may refuse Codebook's `continue` for a pause that is no longer its own.
   * Called by {@link InlineLldbDebugAdapter.handleMessage}.
   * @param request - The editor's request.
   * @example this.handleRequest({ seq: 9, type: 'request', command: 'next', arguments: { threadId: 1 } }) // forwarded; the pause is reserved until lldb-dap answers
   */
  private handleRequest(request: DebugProtocol.Request): void {
    // Nothing may move the program while the test scope judges a stop; the request comes to `takeHeldRequest` right after.
    if (this.testScope?.holdsBack(request)) return
    const refusal = this.refusalOf(request)
    // A refused request never reaches lldb-dap, and the owner never counts it as sent.
    if (refusal) {
      this.answerWithError(request, refusal)
      return
    }
    if (
      request.command === 'launch' ||
      request.command === 'configurationDone'
    ) {
      this.expected.onDapRequest?.(request)
      if (request.command === 'launch') this.forwardSealedLaunch(request)
      else this.holdConfigurationDone(request)
      return
    }
    const { admission, notices } = this.gate.admitRequest(request)
    this.deliverNotices(notices)
    if (admission.kind === 'refuse') {
      this.answerWithError(request, admission.message)
      return
    }
    this.expected.onDapRequest?.(admission.request)
    this.proc.writeStdin(
      encodeDapMessage(
        this.testScope?.admitRequest(admission.request) ?? admission.request,
      ),
    )
    // A request that ends the session refuses a held `configurationDone` at once.
    this.settleHeldConfigurationDone()
  }

  /** Takes a request that waited while a stop was judged: it is refused when it belongs to a pause that is over ({@link LldbSessionGate.refusalOfHeld}), else it is taken as if it arrived now. Called by {@link LldbTestScope}. */
  private takeHeldRequest({ request, madeAt }: HeldLldbRequest): void {
    const refusal = this.gate.refusalOfHeld(request, madeAt)
    if (refusal === undefined) this.handleRequest(request)
    else this.answerWithError(request, refusal)
  }

  /** Compares the program, the test bundle and the folder of the registered launch with what Codebook checked. Called by {@link InlineLldbDebugAdapter.forwardSealedLaunch}. @returns What the owner and the editor are told of the first one that changed; `undefined` while none did. */
  private changeSinceCheck():
    { notice: LldbGateNotice; refusal: string } | undefined {
    const { program, programIdentity, testBundle, cwd, cwdIdentity } =
      this.expected
    const checkedFiles = [
      programIdentity && { path: program, identity: programIdentity },
      testBundle,
    ]
    if (
      checkedFiles.some(
        (file) => file && !isUnchangedFile(file.path, file.identity),
      )
    )
      return {
        notice: { kind: 'binary-changed' },
        refusal:
          'The program changed after it was checked; Codebook did not start it.',
      }
    if (cwdIdentity && !isUnchangedDirectory(cwd, cwdIdentity))
      return {
        notice: { kind: 'cwd-changed' },
        refusal:
          'Working folder changed after it was approved; Codebook did not start the program.',
      }
    return undefined
  }

  /** Defense-in-depth: the `launch` that reaches `lldb-dap` carries the immutable registered launch, whatever the editor's request held, and nothing is forwarded once a part of it changed ({@link InlineLldbDebugAdapter.changeSinceCheck}, in the same synchronous step). */
  private forwardSealedLaunch(request: DebugProtocol.Request): void {
    const change = this.changeSinceCheck()
    if (change) {
      this.expected.onGateNotice?.(change.notice)
      this.answerWithError(request, change.refusal)
      return
    }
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
        // After the process exists and before the editor sends its breakpoints: a module named earlier is dropped at the start.
        ...(this.expected.testBundle
          ? {
              postRunCommands: [
                addModuleCommand(this.expected.testBundle.path),
              ],
            }
          : {}),
      },
    }
    this.gate.forwardLaunch(sealed)
    this.proc.writeStdin(encodeDapMessage(sealed))
  }

  /** The debuggee starts running at `configurationDone`: it is held, then decided as soon as the gate can. */
  private holdConfigurationDone(request: DebugProtocol.Request): void {
    this.heldConfigurationDone = request
    this.settleHeldConfigurationDone()
  }

  /**
   * Decides the held `configurationDone`, in the same synchronous step as the message that made it decidable, so no editor message is handled between the decision and the write: it stays held while a `setBreakpoints` is unanswered; it is answered with a DAP error once the owner admitted a stop or failure, the session ends, the launched binary is no longer the one Codebook checked (the owner hears `binary-changed`), or a declared stop is not bound (the owner hears `unbound`); else the owner hears `released` and it reaches `lldb-dap`.
   * Called after each request the gate admitted and after each message of `lldb-dap`; the owner's launch deadline ends a launch that never settles.
   * @example this.settleHeldConfigurationDone() // writes configurationDone once every declared stop is bound
   */
  private settleHeldConfigurationDone(): void {
    const held = this.heldConfigurationDone
    if (!held || this.disposed) return
    const verdict = this.expected.isStopAdmitted()
      ? { kind: 'ended' as const }
      : this.gate.launchVerdict()
    if (verdict.kind === 'pending') return
    // Every stop is bound: those of one test are taken back before the program's other tests run.
    if (
      verdict.kind === 'released' &&
      this.testScope &&
      !this.testScope.isReadyToRun()
    ) {
      this.testScope.withdrawStops()
      return
    }
    this.heldConfigurationDone = undefined
    if (verdict.kind !== 'ended') this.expected.onGateNotice?.(verdict)
    if (verdict.kind === 'released') {
      this.proc.writeStdin(encodeDapMessage(held))
      return
    }
    this.answerWithError(
      held,
      'Codebook did not start the test; the Codebook run says why.',
    )
  }

  /** Hands the gate's notices to the owner, in order. */
  private deliverNotices(notices: readonly LldbGateNotice[]): void {
    for (const notice of notices) this.expected.onGateNotice?.(notice)
  }

  /**
   * Gives the error an editor request is answered with instead of reaching `lldb-dap`: a request of {@link REFUSED_REQUESTS} always, and a `launch` once a `launch` was forwarded (the test runs once) or the owner admitted a stop or a failure of the run (a run that ended starts no test).
   * Called by {@link InlineLldbDebugAdapter.handleRequest} before the owner hears of the request.
   * @param request - The editor's request.
   * @returns The message the editor shows, or `undefined` for a request that goes on.
   * @example this.refusalOf({ seq: 3, type: 'request', command: 'launch' }) // => RUNS_ONCE after a first launch was forwarded
   */
  private refusalOf(request: DebugProtocol.Request): string | undefined {
    if (REFUSED_REQUESTS.has(request.command)) return RUNS_ONCE
    const unserved = this.expected.ownDebugger?.refusalOf(request.command)
    if (unserved !== undefined) return unserved
    if (request.command !== 'launch') return undefined
    if (this.gate.targetEvidence().target !== 'not-launched') return RUNS_ONCE
    return this.expected.isStopAdmitted()
      ? launchAfterEnd(this.expected.runProfile)
      : undefined
  }

  /**
   * Answers an editor request with a DAP error response instead of forwarding it, so the editor waits on no request.
   * Called by {@link InlineLldbDebugAdapter.handleRequest} for a refused request ({@link InlineLldbDebugAdapter.refusalOf}, a Codebook `continue` the gate refused) and by {@link InlineLldbDebugAdapter.settleHeldConfigurationDone} for a held `configurationDone` that may not run the test.
   * @param request - The editor's request.
   * @param message - What the editor shows.
   * @example this.answerWithError(restartRequest, 'Codebook runs the test once; start a new Codebook run to run it again.')
   */
  private answerWithError(
    request: DebugProtocol.Request,
    message: string,
  ): void {
    const refusal: DebugProtocol.Response = {
      seq: 0,
      type: 'response',
      request_seq: request.seq,
      command: request.command,
      success: false,
      message,
    }
    this.emitter.fire(refusal)
  }

  /**
   * Gives what the session's DAP stream told about the test process so far, as the session's gate keeps it ({@link LldbSessionGate.targetEvidence}): the stop's only evidence of the test's end.
   * Called through {@link ClaimedLldbLaunch.targetEvidence} by {@link VscodeRustLldbDebugger} at its stop and at the session's end. Every message `lldb-dap` wrote before it exited is in it once {@link InlineLldbDebugAdapter.terminateOwnedTree} reports the group gone, since the process record counts the adapter gone only after its output closed.
   * @returns The evidence.
   * @example adapter.targetEvidence() // => { target: 'exited', isInDoubt: false, exitCode: 9 } after `exited` with exit code 9
   */
  targetEvidence(): RustTargetEvidence {
    return this.gate.targetEvidence()
  }

  /**
   * Says whether the test is still paused at the pause of one generation, as the session's gate keeps it ({@link LldbSessionGate.isCurrentPause}).
   * Called through {@link ClaimedLldbLaunch.isCurrentPause} by {@link VscodeRustLldbDebugger} before it inspects or publishes a pause.
   * @param generation - The generation of the pause's `paused` notice.
   * @returns `true` while that pause is the current one.
   * @example adapter.isCurrentPause(1) // => false once the learner's `continue` of pause 1 was answered
   */
  isCurrentPause(generation: number): boolean {
    return this.gate.isCurrentPause(generation)
  }

  /**
   * Says whether the pause of one generation is still current and Codebook's to resume, as the session's gate keeps it ({@link LldbSessionGate.mayCodebookResume}).
   * Called through {@link ClaimedLldbLaunch.mayCodebookResume} by {@link VscodeRustLldbDebugger} before it records a declared stop.
   * @param generation - The generation of the pause's `paused` notice.
   * @returns `true` while that pause is current and no Debug Console command ran at it.
   * @example adapter.mayCodebookResume(1) // => false once a Debug Console command ran at pause 1
   */
  mayCodebookResume(generation: number): boolean {
    return this.gate.mayCodebookResume(generation)
  }

  /**
   * Says whether one of Codebook's top-level scope `variables` reads at `generation` was refused because another stack frame's `scopes` ran first ({@link LldbSessionGate.wasScopeReadFrameChanged}).
   * Called through {@link ClaimedLldbLaunch.wasScopeReadFrameChanged} by {@link VscodeRustLldbDebugger}.
   * @param generation - The generation of the pause's `paused` notice.
   * @param readId - The read id Codebook sent with the scope read.
   * @returns `true` while that pause is current and `readId` was refused for a frame change.
   * @example adapter.wasScopeReadFrameChanged(1, 1) // => true after learner selected another frame before Codebook read Locals
   */
  wasScopeReadFrameChanged(generation: number, readId: number): boolean {
    return this.gate.wasScopeReadFrameChanged(generation, readId)
  }

  /**
   * Polls until the spawned `lldb-dap` process group is gone or the monotonic clock reaches `until`.
   * Called by {@link InlineLldbDebugAdapter.terminateOwnedTree} after each signal.
   * @param until - Monotonic `performance.now()` deadline for this signal's wait window.
   * @returns Whether the group is confirmed gone.
   * @example await this.waitForTreeExit(performance.now() + 200) // => true once the process group exits
   */
  private async waitForTreeExit(until: number): Promise<boolean> {
    const pollMs = Math.min(
      EXTENSION_BUILD_TREE_POLL_MS,
      LLDB_DAP_TREE_POLL_MAX_MS,
    )
    while (performance.now() < until) {
      if (this.proc.isTreeGone()) return true
      await new Promise((resolve) => setTimeout(resolve, pollMs))
    }
    return this.proc.isTreeGone()
  }

  /**
   * Terminates the spawned `lldb-dap` process group within `deadlineMs` (or before the caller's absolute monotonic `deadlineAtMs` when passed) (`SIGTERM`, then `SIGKILL`) and reports whether tree exit was confirmed; a group the process record ({@link spawnLldbDapProcess}) saw gone gets no signal and no probe.
   * The monotonic deadline is anchored before probing `isTreeGone()` and read again right before each signal: once it passed, nothing more is sent and the answer is unconfirmed unless the group is gone; a later stop signals again with its own budget.
   * @param deadlineMs - The budget left; `0` sends nothing.
   * @param deadlineAtMs - Optional absolute `performance.now()` deadline owned by the caller so no scheduling pause or tree probe shifts the budget forward.
   * @returns Whether the group is known to be gone.
   * @example await adapter.terminateOwnedTree(0) // => false while lldb-dap lives, and no signal was sent
   */
  async terminateOwnedTree(
    deadlineMs: number,
    deadlineAtMs?: number,
  ): Promise<boolean> {
    const endAt = deadlineAtMs ?? performance.now() + Math.max(0, deadlineMs)
    if (this.proc.isTreeGone()) return true
    const sigtermWaitMs = Math.max(
      LLDB_DAP_SIGTERM_MIN_WAIT_MS,
      Math.floor(deadlineMs / 2),
    )
    const signals: Array<ProcessTreeSignal> = ['SIGTERM', 'SIGKILL']
    for (const sig of signals) {
      // A signal after the budget is spent would act past the stop the caller reports.
      if (performance.now() >= endAt) return this.proc.isTreeGone()
      try {
        this.proc.signalTree(sig)
      } catch {
        return this.proc.isTreeGone()
      }
      const stepUntil =
        sig === 'SIGTERM'
          ? Math.min(endAt, performance.now() + sigtermWaitMs)
          : endAt
      if (await this.waitForTreeExit(stepUntil)) return true
    }
    return this.proc.isTreeGone()
  }

  /**
   * Ends the adapter for the editor: it reads and sends nothing more, and `lldb-dap`'s own process group gets SIGTERM unless it is gone or a stop of the run spent its budget ({@link ExpectedLldbLaunch.isStopBudgetSpent}).
   * The editor calls it when the session ends, also right after the `disconnect` a stop sends with no budget left; that stop already reported `lldb-dap` as possibly running, so a later stop (with its own budget) or deactivation ({@link InlineLldbDebugAdapter.endAtDeactivation}) ends the group instead.
   * @example adapter.dispose() // SIGTERM to the group of a live lldb-dap no spent stop reported
   */
  dispose(): void {
    this.closeToEditor()
    // A signal after a stop's budget would act past the cleanup that stop reported.
    if (this.expected.isStopBudgetSpent?.()) return
    this.signalLiveGroup()
  }

  /**
   * Ends the adapter at deactivation: as {@link InlineLldbDebugAdapter.dispose}, but `lldb-dap`'s group gets SIGTERM while it lives whatever a stop's budget, since nothing of Codebook is left afterwards to end it. The signal is not waited for.
   * Called by {@link LldbDebugAdapterHost.dispose} for every adapter whose `lldb-dap` has not exited, also one the editor disposed already, since an `lldb-dap` can outlive the first SIGTERM.
   * @example adapter.endAtDeactivation() // SIGTERM to the group of a live lldb-dap
   */
  endAtDeactivation(): void {
    this.closeToEditor()
    this.signalLiveGroup()
  }

  /** Stops passing messages to the editor, once. */
  private closeToEditor(): void {
    if (this.disposed) return
    this.disposed = true
    this.testScope?.dispose()
    this.emitter.dispose()
  }

  /** Sends SIGTERM to `lldb-dap`'s own process group unless the process record saw it gone; nothing waits for it. */
  private signalLiveGroup(): void {
    if (this.proc.isTreeGone()) return
    try {
      this.proc.signalTree('SIGTERM')
    } catch {
      // A failed signal is reported by the stop's own terminateOwnedTree, which reads the group again.
    }
  }

  /** Frames `lldb-dap`'s stdout into DAP messages; chunks may split or join messages anywhere. The buffer holds at most one header ({@link LLDB_DAP_MAX_HEADER_BYTES}), one body ({@link LLDB_DAP_MAX_BODY_BYTES}) and the rest of the chunk that completed it, since each complete message is taken off before the next one is judged. */
  private consumeStdout(chunk: Buffer): void {
    if (this.streamFailed) return
    this.buffer = Buffer.concat([this.buffer, chunk])
    // Every complete message is dispatched; a partial one waits for its next chunk.
    for (
      let body = this.takeFrame();
      body !== undefined;
      body = this.takeFrame()
    )
      this.dispatchIncoming(body)
  }

  /**
   * Takes the next complete message body off the buffer: the header is bounded by {@link LLDB_DAP_MAX_HEADER_BYTES}, the body by its declared `Content-Length` up to {@link LLDB_DAP_MAX_BODY_BYTES}.
   * @returns The body, or `undefined` while no message is complete or after the stream failed (a header over its bound or without a readable `Content-Length`, a body over its bound).
   */
  private takeFrame(): string | undefined {
    const separator = this.headerEnd()
    if (separator === undefined) return undefined
    const header = this.buffer.subarray(0, separator).toString('utf8')
    const length = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1])
    if (!Number.isSafeInteger(length)) {
      this.failStream(
        'lldb-dap sent a message header without a readable length',
      )
      return undefined
    }
    if (length > LLDB_DAP_MAX_BODY_BYTES) {
      this.failStream(
        `lldb-dap sent a message longer than the ${LLDB_DAP_MAX_BODY_BYTES} bytes Codebook reads`,
      )
      return undefined
    }
    const frameEnd = separator + LLDB_DAP_HEADER_SEPARATOR.length + length
    if (this.buffer.length < frameEnd) return undefined
    const body = this.buffer
      .subarray(separator + LLDB_DAP_HEADER_SEPARATOR.length, frameEnd)
      .toString('utf8')
    this.buffer = this.buffer.subarray(frameEnd)
    return body
  }

  /**
   * Finds where the buffered message's header ends, within the header's own bound.
   * Called by {@link InlineLldbDebugAdapter.takeFrame} for each message.
   * @returns The offset of the blank line that ends the header, or `undefined` while it has not arrived, or after the stream failed (also when the header runs past {@link LLDB_DAP_MAX_HEADER_BYTES}, which fails it now).
   */
  private headerEnd(): number | undefined {
    if (this.streamFailed) return undefined
    const separator = this.buffer.indexOf(LLDB_DAP_HEADER_SEPARATOR)
    // Without its blank line yet, the buffer's end may hold the first bytes of it.
    const headerLength =
      separator === -1
        ? this.buffer.length - (LLDB_DAP_HEADER_SEPARATOR.length - 1)
        : separator
    if (headerLength > LLDB_DAP_MAX_HEADER_BYTES) {
      this.failStream(
        `lldb-dap sent a message header longer than the ${LLDB_DAP_MAX_HEADER_BYTES} bytes Codebook reads`,
      )
      return undefined
    }
    return separator === -1 ? undefined : separator
  }

  /** Stops reading the stream for good and tells the owner, once. */
  private failStream(reason: string): void {
    if (this.streamFailed) return
    this.streamFailed = true
    this.buffer = Buffer.alloc(0)
    this.expected.onProtocolFailure(reason)
  }

  /** Reads one message of `lldb-dap` and hands it on, through the test scope when there is one. */
  private dispatchIncoming(rawBody: string): void {
    const parsed = parseDapBody(rawBody)
    if (typeof parsed === 'string') {
      this.failStream(parsed)
      return
    }
    const located = this.expected.testBundle
      ? withLocatedBreakpoints(parsed)
      : parsed
    const readable = this.expected.readableValue
      ? withReadableValues(located, this.expected.readableValue)
      : located
    if (this.testScope) this.testScope.receive(readable)
    else this.deliverMessage(readable)
  }

  /** Hands one message of `lldb-dap` to the gate and the owner, decides a held `configurationDone` it made decidable, then passes it to the editor. */
  private deliverMessage(parsed: DebugProtocol.ProtocolMessage): void {
    const notices = this.gate.observe(parsed)
    if (parsed.type === 'event')
      this.expected.onDapEvent(parsed as DebugProtocol.Event)
    else if (parsed.type === 'response')
      this.expected.onDapResponse(parsed as DebugProtocol.Response)
    this.deliverNotices(notices)
    this.settleHeldConfigurationDone()
    if (!this.disposed) {
      const editorMessage = editorMessageOf(
        parsed,
        this.expected.sanitizeEditorOutput,
      )
      if (editorMessage) this.emitter.fire(editorMessage)
    }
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
 * Created once per editor window by `createEnvironment` (`src/environment.ts`) and disposed with it; injected into {@link VscodeRustLldbDebugger}.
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
  /** Tokens revoked while still pending, with the time each is forgotten: the editor may still start their session, and its refusal then says the run was stopped. */
  private readonly revoked = new Map<string, number>()
  /** The adapters this host started whose `lldb-dap` has not exited yet; deactivation ends them. */
  private readonly activeAdapters = new Set<InlineLldbDebugAdapter>()
  private readonly disposables: vscode.Disposable[]
  private closed = false

  constructor(
    private readonly editor: Pick<
      typeof vscode,
      'DebugAdapterInlineImplementation'
    > & {
      EventEmitter?: typeof vscode.EventEmitter
      debug: Pick<typeof vscode.debug, 'registerDebugAdapterDescriptorFactory'>
    },
    private readonly spawnLldb: LldbProcessSpawner = spawnLldbDapProcess,
    private readonly nowMs: () => number = () => Date.now(),
  ) {
    this.disposables = [
      RUST_LLDB_DEBUG_TYPE,
      BASH_DEBUG_TYPE,
      PHP_DEBUG_TYPE,
    ].map((debugType) =>
      this.editor.debug.registerDebugAdapterDescriptorFactory(debugType, {
        createDebugAdapterDescriptor: (session) =>
          this.createDescriptor(session),
      }),
    )
  }

  /** Registers one immutable launch expectation and returns its single-use configuration (the session's identity only; {@link ExpectedLldbLaunch} stays with the host) and revocation handle. */
  registerLaunch(expected: ExpectedLldbLaunch): RegisteredLldbLaunch {
    if (this.closed)
      throw new Error('Codebook Rust debug adapter host is disposed.')
    const token = randomUUID()
    let claimed: ClaimedLldbLaunch | undefined
    this.pending.set(token, {
      expected,
      expiresAtMs: this.nowMs() + RUST_LLDB_LAUNCH_TOKEN_TTL_MS,
      onClaimed(claim) {
        claimed = claim
      },
    })
    // Identity only: the program, arguments, folder, environment and init commands travel in the sealed `launch`, out of the editor's reach.
    const configuration: vscode.DebugConfiguration = {
      type: debugTypeOf(expected),
      name: expected.sessionName,
      request: 'launch',
      internalConsoleOptions: 'neverOpen',
      codebookRustOwner: token,
    }
    return {
      token,
      configuration,
      getClaimed: () => claimed,
      revoke: (): void => {
        // Only a token still pending is remembered: a claimed one has started its session.
        if (this.pending.delete(token)) this.rememberRevoked(token)
      },
    }
  }

  /**
   * Remembers a revoked token for one token lifetime, so a session the editor starts for it late is refused with {@link STOPPED_BEFORE_START}.
   * Called by the `revoke` of {@link LldbDebugAdapterHost.registerLaunch} for a token still pending.
   * @param token - The revoked token.
   * @example this.rememberRevoked(token) // the editor's late start of this token reads that the run was stopped
   */
  private rememberRevoked(token: string): void {
    this.forgetExpiredRevocations()
    this.revoked.set(token, this.nowMs() + RUST_LLDB_LAUNCH_TOKEN_TTL_MS)
  }

  /** Forgets each revoked token whose lifetime passed, so the map holds at most the runs of one token lifetime. */
  private forgetExpiredRevocations(): void {
    const nowMs = this.nowMs()
    for (const [token, forgetAtMs] of this.revoked)
      if (nowMs > forgetAtMs) this.revoked.delete(token)
  }

  /**
   * Gives the refusal of a token no pending launch holds: {@link STOPPED_BEFORE_START} for a token revoked within its lifetime, used up by this refusal, else {@link NOT_FROM_LAUNCH_JSON}.
   * Called by {@link LldbDebugAdapterHost.createDescriptor}.
   * @param token - The session's `codebookRustOwner` token.
   * @returns The error the factory throws.
   * @example this.refusalOfUnheldToken(revokedToken).message // => STOPPED_BEFORE_START
   */
  private refusalOfUnheldToken(token: string): Error {
    this.forgetExpiredRevocations()
    const wasRevoked = this.revoked.delete(token)
    return new Error(wasRevoked ? STOPPED_BEFORE_START : NOT_FROM_LAUNCH_JSON)
  }

  /** Deactivation: refuses later launches, forgets pending tokens, and sends SIGTERM to every adapter whose `lldb-dap` still runs, also one the editor disposed already or a stop left after its budget ({@link InlineLldbDebugAdapter.endAtDeactivation}; `dispose` cannot wait, so the end is not confirmed). */
  dispose(): void {
    this.closed = true
    this.pending.clear()
    this.revoked.clear()
    for (const disposable of this.disposables) disposable.dispose()
    for (const adapter of this.activeAdapters) adapter.endAtDeactivation()
    this.activeAdapters.clear()
  }

  private createDescriptor(
    session: vscode.DebugSession,
  ): vscode.DebugAdapterDescriptor {
    const token = session.configuration.codebookRustOwner
    if (this.closed || typeof token !== 'string')
      throw new Error(NOT_FROM_LAUNCH_JSON)
    const entry = this.pending.get(token)
    if (!entry) throw this.refusalOfUnheldToken(token)
    // Consume token atomically before any further validation so a failed or replayed token cannot be retried.
    this.pending.delete(token)
    if (this.nowMs() > entry.expiresAtMs)
      throw new Error(
        'Codebook Rust debug launch token expired before startup.',
      )
    validateLaunchConfiguration(session, entry.expected)
    // The debugger process gets the trusted allowlist only; the test's own environment travels in the `launch` request.
    const proc =
      entry.expected.ownDebugger?.start() ??
      this.spawnLldb(entry.expected.lldbDapExecutable, {
        ...entry.expected.adapterEnv,
      })
    const adapter = new InlineLldbDebugAdapter(
      proc,
      entry.expected,
      this.editor.EventEmitter ?? vscode.EventEmitter,
    )
    this.activeAdapters.add(adapter)
    proc.onExit(() => this.activeAdapters.delete(adapter))
    proc.onError(() => this.activeAdapters.delete(adapter))
    entry.onClaimed({
      sessionId: session.id,
      session,
      // An own debugger knows its process only once the script runs.
      get adapterPid() {
        return proc.pid
      },
      terminateOwnedTree: (deadlineMs, deadlineAtMs) =>
        adapter.terminateOwnedTree(deadlineMs, deadlineAtMs),
      targetEvidence: () => adapter.targetEvidence(),
      isCurrentPause: (generation) => adapter.isCurrentPause(generation),
      mayCodebookResume: (generation) => adapter.mayCodebookResume(generation),
      wasScopeReadFrameChanged: (generation, readId) =>
        adapter.wasScopeReadFrameChanged(generation, readId),
    })
    return new this.editor.DebugAdapterInlineImplementation(adapter)
  }
}
