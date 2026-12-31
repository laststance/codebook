// The editor's side of a stdio bridge for the tests of a window without a setup: it sends JSON-RPC lines and keeps every message the bridge wrote.

import { spawn } from 'node:child_process'

import { z } from 'zod'

import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

/** One message a bridge wrote to its stdout. */
const messageSchema = z.looseObject({
  id: z.number().optional(),
  method: z.string().optional(),
  result: z.looseObject({}).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
})
type BridgeMessage = z.infer<typeof messageSchema>

/** A running bridge and the editor's end of its pipes. */
export interface BridgeClient {
  /** Writes text as it is, so a test can split a message. */
  write: (text: string) => void
  /** Sends one request and gives its answer, however long the bridge takes. */
  ask: (method: string, params?: object) => Promise<BridgeMessage>
  /** Makes the handshake a chat makes. */
  initialize: () => Promise<BridgeMessage>
  /** Waits for the answer to a request whose text the test wrote itself. */
  answerTo: (id: number) => Promise<BridgeMessage>
  /** Every message so far. */
  messages: () => BridgeMessage[]
  readStderr: () => string
  /** Closes the bridge's stdin, as an editor ends a server. */
  closeInput: () => void
  exited: Promise<number | null>
}

/**
 * Starts a bridge process; the test's end kills it when it still runs.
 * @param context - The test.
 * @param nodeArguments - What Node runs: the bridge's entry and its arguments.
 * @param options - The working folder and the environment the editor gives a bridge, and another copy of Node when the bridge reads its parent's program.
 * @returns The editor's side.
 * @example const client = startBridgeClient(context, [entry, agentDir], { cwd: workspace, env: { WINDSURF_EXT_HOST_PID: '4242' } })
 */
export function startBridgeClient(
  context: { after: (callback: () => void) => void },
  nodeArguments: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; program?: string },
): BridgeClient {
  const { program = process.execPath, ...spawnOptions } = options
  const child = spawn(program, nodeArguments, spawnOptions)
  context.after(() => {
    child.kill('SIGKILL')
  })
  let stdout = '',
    stderr = '',
    nextId = 1
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString('utf8')
  })
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8')
  })
  const exited = new Promise<number | null>((done) => {
    child.on('close', (code) => done(code))
  })
  const messages = (): BridgeMessage[] =>
    stdout
      // The last piece may be half a message.
      .split('\n')
      .slice(0, -1)
      .map((line) => messageSchema.parse(JSON.parse(line)))
  const write = (text: string): void => {
    child.stdin.write(text)
  }
  const answerTo = (id: number): Promise<BridgeMessage> =>
    waitUntil(
      () => messages().find((message) => message.id === id),
      `the answer to request ${id}`,
      20_000,
    )
  const ask = (method: string, params: object = {}): Promise<BridgeMessage> => {
    const id = nextId++
    write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    return answerTo(id)
  }
  return {
    write,
    ask,
    answerTo,
    messages,
    exited,
    readStderr: () => stderr,
    closeInput: () => child.stdin.end(),
    initialize: async () => {
      const answer = await ask('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'bridge-test', version: '1.0' },
      })
      write(
        `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
      )
      return answer
    },
  }
}
