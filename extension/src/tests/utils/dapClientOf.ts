import type { DebugProtocol } from '@vscode/debugprotocol'

import type { SpawnedLldbProcess } from '../../lldbDebugAdapter'

import { dapFrame } from './fakeLldbDap'

/** What the editor does with a debugger of Codebook's own. */
export type DapClient = {
  /** Sends a request and gives its answer's body. @throws The sentence of a refusal. */
  request<Body>(command: string, args?: unknown): Promise<Body>
  /** Every event so far, in order. */
  readonly events: DebugProtocol.Event[]
  /** The bodies of the events of one kind. */
  bodiesOf<Body>(event: string): Body[]
  /** The order of answers and events: `response continue`, `event stopped`. */
  readonly order: string[]
}

/**
 * Speaks to a debugger as the editor does, over its framed messages.
 * Used by the tests of {@link PhpDebugServer}.
 * @example await dapClientOf(server).request('initialize')
 */
export function dapClientOf(server: SpawnedLldbProcess): DapClient {
  const waiting = new Map<number, (answer: DebugProtocol.Response) => void>()
  const events: DebugProtocol.Event[] = []
  const order: string[] = []
  let lastSeq = 0
  server.onStdout((frame) => {
    const message: DebugProtocol.Response | DebugProtocol.Event = JSON.parse(
      frame.subarray(frame.indexOf('\r\n\r\n') + 4).toString('utf8'),
    )
    if ('event' in message) {
      events.push(message)
      order.push(`event ${message.event}`)
      return
    }
    order.push(`response ${message.command}`)
    waiting.get(message.request_seq)?.(message)
  })
  return {
    events,
    order,
    bodiesOf: (event) =>
      events
        .filter((candidate) => candidate.event === event)
        .map(({ body }) => body),
    async request(command, args) {
      const seq = (lastSeq += 1)
      const answered = new Promise<DebugProtocol.Response>((resolve) =>
        waiting.set(seq, resolve),
      )
      server.writeStdin(
        dapFrame({ seq, type: 'request', command, arguments: args }),
      )
      const answer = await answered
      if (!answer.success) throw new Error(answer.message)
      return answer.body
    },
  }
}

/** The sentences of the Debug Console so far. Used by the tests of {@link PhpDebugServer}. */
export function consoleOf(dap: DapClient): string[] {
  return dap
    .bodiesOf<DebugProtocol.OutputEvent['body']>('output')
    .filter(({ category }) => category === 'console')
    .map(({ output }) => output.trim())
}
