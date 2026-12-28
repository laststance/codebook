import type { DebugProtocol } from '@vscode/debugprotocol'

/**
 * Counts a breakpoint as bound once `lldb-dap` knows its place in the source.
 * A place it knows has an address, not a real one before the library is loaded, and a column. The line of a macro (`#expect(…)`) has an address and no column: the code there belongs to the macro's own text, where none of the source's variables exist, so it stays unbound.
 */
function located(
  breakpoint: DebugProtocol.Breakpoint,
): DebugProtocol.Breakpoint {
  const isLocated =
    breakpoint.instructionReference !== undefined &&
    breakpoint.column !== undefined
  return isLocated ? { ...breakpoint, verified: true } : breakpoint
}

/**
 * Gives a message of `lldb-dap` with every breakpoint whose place is known reported as bound; any other message as it is.
 *
 * Why it exists: a test runner loads the code under test only once it runs, and until then `lldb-dap` calls each breakpoint there unverified, although it has found its line. Codebook releases a program only when every declared stop is bound, so a line without code is refused before anything runs.
 * Called by {@link InlineLldbDebugAdapter} for each message of a launch with a test bundle, before its gate sees it.
 *
 * @param message - The message as `lldb-dap` sent it.
 * @returns The message for the gate, the run and the editor.
 * @example withLocatedBreakpoints(answer) // `{ id: 1, line: 14, column: 18, instructionReference: '0xFFFFFFFFFFFFFFFF', verified: false }` reads `verified: true`
 */
export function withLocatedBreakpoints(
  message: DebugProtocol.ProtocolMessage,
): DebugProtocol.ProtocolMessage {
  if (message.type === 'response') {
    const response = message as DebugProtocol.SetBreakpointsResponse
    if (response.command !== 'setBreakpoints' || !response.success)
      return message
    const answer: DebugProtocol.SetBreakpointsResponse = {
      ...response,
      body: {
        ...response.body,
        breakpoints: response.body.breakpoints.map(located),
      },
    }
    return answer
  }
  const event = message as DebugProtocol.BreakpointEvent
  if (event.type !== 'event' || event.event !== 'breakpoint') return message
  const changed: DebugProtocol.BreakpointEvent = {
    ...event,
    body: { ...event.body, breakpoint: located(event.body.breakpoint) },
  }
  return changed
}
