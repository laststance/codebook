import type { DebugProtocol } from '@vscode/debugprotocol'

/** What the DAP stream of one `rust-test` session told about the test process: the only evidence a stop has of the test's end, since Codebook reads no process it did not spawn. */
export type RustTargetEvidence = {
  /** How far the stream took the test process: no `launch` forwarded to `lldb-dap`, a `launch` forwarded, or its exit reported with an exit code. */
  readonly target: 'not-launched' | 'launched' | 'exited'
  /** Whether the stream holds a reason that a reported exit may not cover every test process the session started: `lldb-dap` answered the `launch` with a failure (it may have created the process first), or a command typed in the Debug Console reached `lldb-dap` (it can detach the test or start another process). */
  readonly isInDoubt: boolean
  /** The exit code the `exited` event reported; set with `exited` only. */
  readonly exitCode?: number
}

/** The evidence of a session before any message: no test process. */
export const NO_RUST_TARGET: RustTargetEvidence = {
  target: 'not-launched',
  isInDoubt: false,
}

/**
 * Whether a message casts doubt on the exit a later `exited` event reports: a failed answer to the `launch`, or a Debug Console request (`evaluate` with context `repl`, which `lldb-dap` may run as a debugger command).
 * @example castsDoubt({ seq: 3, type: 'response', request_seq: 2, command: 'launch', success: false }) // => true
 */
function castsDoubt(message: DebugProtocol.ProtocolMessage): boolean {
  if (message.type === 'response') {
    const response = message as DebugProtocol.Response
    return response.command === 'launch' && !response.success
  }
  if (message.type !== 'request') return false
  const request = message as DebugProtocol.Request
  const args = request.arguments as { context?: unknown } | undefined
  return request.command === 'evaluate' && args?.context === 'repl'
}

/**
 * Whether a message is the editor's `launch` request.
 * @example isLaunchRequest({ seq: 2, type: 'request', command: 'launch' }) // => true
 */
function isLaunchRequest(message: DebugProtocol.ProtocolMessage): boolean {
  return (
    message.type === 'request' &&
    (message as DebugProtocol.Request).command === 'launch'
  )
}

/**
 * Gives the real exit code of an `exited` event, a whole number from 0: LLDB reports `-1` when it lost its connection to its debug helper, which says nothing about the test process.
 * @returns The exit code; `undefined` for another message, or an `exited` event without a real exit code.
 * @example reportedExitCodeOf({ seq: 9, type: 'event', event: 'exited', body: { exitCode: -1 } }) // => undefined
 */
function reportedExitCodeOf(
  message: DebugProtocol.ProtocolMessage,
): number | undefined {
  if (message.type !== 'event') return undefined
  const event = message as DebugProtocol.ExitedEvent
  const exitCode: unknown = event.body?.exitCode
  const isRealCode =
    event.event === 'exited' &&
    typeof exitCode === 'number' &&
    Number.isSafeInteger(exitCode) &&
    exitCode >= 0
  return isRealCode ? exitCode : undefined
}

/**
 * Gives the evidence of the test process after one more message of the session's DAP stream.
 * Why it exists: the one record every DAP message passes in order ({@link LldbSessionGate}) keeps the evidence, so a stop never asks the system about a process Codebook did not spawn.
 * Called by {@link LldbSessionGate} for each editor request the adapter forwards to `lldb-dap` (the sealed `launch` included) and for each message `lldb-dap` sends, before anyone else hears that message.
 * @param evidence - The evidence before the message.
 * @param message - An editor request the adapter forwards (never one it refused), or a message `lldb-dap` sent.
 * @returns
 * - a failed `launch` answer or a Debug Console request: the same target, in doubt from then on
 * - a forwarded `launch` while nothing was launched: `launched`
 * - an `exited` event with a real exit code while launched: `exited`, with that code
 * - anything else: the evidence unchanged
 * @example
 * nextRustTargetEvidence(NO_RUST_TARGET, { seq: 2, type: 'request', command: 'launch' }) // => { target: 'launched', isInDoubt: false }
 * nextRustTargetEvidence({ target: 'launched', isInDoubt: false }, { seq: 9, type: 'event', event: 'exited', body: { exitCode: 0 } }) // => { target: 'exited', isInDoubt: false, exitCode: 0 }
 */
export function nextRustTargetEvidence(
  evidence: RustTargetEvidence,
  message: DebugProtocol.ProtocolMessage,
): RustTargetEvidence {
  if (castsDoubt(message)) return { ...evidence, isInDoubt: true }
  if (evidence.target === 'not-launched' && isLaunchRequest(message))
    return { ...evidence, target: 'launched' }
  const exitCode = reportedExitCodeOf(message)
  if (evidence.target === 'launched' && exitCode !== undefined)
    return { ...evidence, target: 'exited', exitCode }
  return evidence
}
