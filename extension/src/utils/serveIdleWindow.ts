import type { Readable, Writable } from 'node:stream'

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  deserializeMessage,
  serializeMessage,
} from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type JSONRPCMessage,
} from '@modelcontextprotocol/sdk/types.js'

import {
  BRIDGE_STARTUP_INPUT_LIMIT_BYTES,
  CODEX_TOOL_CACHE_CAPABILITY,
  EXTENSION_VERSION,
} from '../constants'

import { SET_UP_AI_CHAT_COMMAND } from './startOverBy'

/** The client's side of a bridge: its stdin and its stdout, or a test's stand-ins. */
interface BridgeStdio {
  input: Readable
  output: Writable
}

const NEWLINE_BYTE = 0x0a

/**
 * Reads the client's messages line by line and can leave its input to the next reader without losing a byte, which the SDK's stdio transport cannot: it drops the message it holds in part when it closes.
 * Made by {@link serveIdleWindow} for the time no Codebook server is connected.
 * @example
 * const lines = new InterruptibleLines({ input: process.stdin, output: process.stdout }, () => {})
 * await server.connect(lines)
 * await lines.leaveInput() // process.stdin is paused, a half read message stands at its front
 */
class InterruptibleLines implements Transport {
  onmessage?: (message: JSONRPCMessage) => void
  onclose?: () => void
  onerror?: (error: Error) => void
  /** The bytes after the last whole line. */
  private partial: Buffer = Buffer.alloc(0)

  constructor(
    private readonly stdio: BridgeStdio,
    /** Hears that the client closed its side, or that its input failed. */
    private readonly inputEnded: () => void,
  ) {}

  /** Begins to read; the SDK calls it on connect. */
  async start(): Promise<void> {
    const { input } = this.stdio
    if (input.readableEnded || input.destroyed) return this.inputEnded()
    input.on('data', this.read)
    input.once('end', this.inputEnded)
    input.once('error', this.inputEnded)
    input.resume()
  }

  /** Hands every whole line on and keeps the rest; a client that sends no line end within the startup limit counts as gone. */
  private readonly read = (chunk: Buffer): void => {
    const bytes = Buffer.concat([this.partial, chunk])
    const lineEnd = bytes.lastIndexOf(NEWLINE_BYTE) + 1
    this.partial = bytes.subarray(lineEnd)
    if (this.partial.length > BRIDGE_STARTUP_INPUT_LIMIT_BYTES)
      return this.inputEnded()
    for (const line of bytes.toString('utf8', 0, lineEnd).split('\n')) {
      if (!line.trim()) continue
      try {
        this.onmessage?.(deserializeMessage(line))
      } catch (error) {
        // A line that is no message is passed over, as the SDK's transport does.
        this.onerror?.(
          error instanceof Error ? error : new Error(String(error)),
        )
      }
    }
  }

  /** Writes one message; the SDK calls it for every answer. */
  async send(message: JSONRPCMessage): Promise<void> {
    this.stdio.output.write(serializeMessage(message))
  }

  /** Stops reading and puts back what is not a whole message yet; the answers to the messages read so far are out when it settles. */
  async leaveInput(): Promise<void> {
    const { input } = this.stdio
    input.off('data', this.read)
    input.off('end', this.inputEnded)
    input.off('error', this.inputEnded)
    input.pause()
    if (this.partial.length > 0 && !input.readableEnded && !input.destroyed)
      input.unshift(this.partial)
    this.partial = Buffer.alloc(0)
    // Every answer here needs no more than the turns of this one.
    await new Promise((resolve) => setImmediate(resolve))
  }

  /** Ends the transport for the SDK; the input was left before. */
  async close(): Promise<void> {
    this.onclose?.()
  }
}

/**
 * Completes the sentence a chat reads while its window has no Codebook server: what is missing, that nothing ran, and what the learner and the chat do.
 * @param missing - What is missing, as a whole sentence.
 * @param afterSetUp - What follows the setup; the call of `codebook_status` when left out.
 * @returns The sentence with the way out.
 * @example idleWindowSentence('AI chat is not set up for app.') // => 'AI chat is not set up for app. Nothing ran. Ask the learner to run Codebook: Set Up AI Chat in this window, then call codebook_status again.'
 */
export function idleWindowSentence(
  missing: string,
  afterSetUp = 'then call codebook_status again',
): string {
  return `${missing} Nothing ran. Ask the learner to run ${SET_UP_AI_CHAT_COMMAND} in this window, ${afterSetUp}.`
}

/**
 * Answers a chat in place of a Codebook server that the window does not run, until there is one.
 *
 * Why it exists: a bridge that kept silent, or ended, made the editor start it again and again, and the chat learned nothing from it. Here the chat is connected at once, sees the one tool that can answer, and any call says what the learner has to do. Called by {@link runDevinMcpBridge} and {@link runClaudeMcpBridge} for a window without a setup.
 * The client's input is left as it stands when the server is there: the bridge that connects to it reads on from the next message. That bridge gets no `initialize` of its own, and {@link announceServer} tells the client that the tools are others now.
 * @param sentence - What every call answers ({@link idleWindowSentence}); a function when it changes while the chat goes on.
 * @param lookForServer - Waits for the window's server; its signal ends the wait when the client is gone.
 * @param stdio - The client's side; the process's own unless a test names another.
 * @param options.areToolsCacheable - `false` tells Codex not to hand this answer's one tool to its later chats, for which it keeps a server's list otherwise; left out, the answer is the one every chat had.
 * @returns What `lookForServer` found; `undefined` when the client closed its side first.
 * @example
 * const selection = await serveIdleWindow(sentence, (signal) => selectDevinDescriptor(agentDir, cwd, pid, { timeoutMs: Infinity, signal }))
 */
export async function serveIdleWindow<Found>(
  sentence: string | (() => string),
  lookForServer: (signal: AbortSignal) => Promise<Found | undefined>,
  stdio: BridgeStdio = { input: process.stdin, output: process.stdout },
  { areToolsCacheable }: { areToolsCacheable?: boolean } = {},
): Promise<Found | undefined> {
  const say = typeof sentence === 'string' ? () => sentence : sentence
  const server = new Server(
    { name: 'codebook', version: EXTENSION_VERSION },
    {
      capabilities: {
        tools: { listChanged: true },
        resources: { listChanged: true },
        ...(areToolsCacheable === false && {
          experimental: { [CODEX_TOOL_CACHE_CAPABILITY]: { cacheable: false } },
        }),
      },
      instructions:
        'Call codebook_status first. It says whether a Codebook server of this window is connected, and what the learner has to do while none is.',
    },
  )
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: [
      {
        name: 'codebook_status',
        description: `No Codebook server of this window is connected, so this is the only tool for now. ${say()}`,
        inputSchema: { type: 'object' as const, properties: {} },
        // As the server's own: without it Codex asks the learner to allow a call that only reads one sentence.
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
    ],
  }))
  // Any tool: a chat may still know the others from before.
  server.setRequestHandler(CallToolRequestSchema, () => ({
    isError: true,
    content: [{ type: 'text' as const, text: say() }],
  }))
  server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: [],
  }))
  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: [],
  }))
  // Codebook has no prompts and claims none, so the SDK takes no handler for them; a client that asks all the same gets the empty list.
  server.fallbackRequestHandler = async ({ method }) => {
    if (method === 'prompts/list') return { prompts: [] }
    throw new McpError(ErrorCode.MethodNotFound, 'Method not found')
  }
  server.setRequestHandler(ReadResourceRequestSchema, () => {
    throw new McpError(ErrorCode.InvalidRequest, say())
  })
  const clientGone = new AbortController()
  const lines = new InterruptibleLines(stdio, () => clientGone.abort())
  await server.connect(lines)
  try {
    const found = await lookForServer(clientGone.signal)
    return clientGone.signal.aborted ? undefined : found
  } finally {
    await lines.leaveInput()
    await server.close()
  }
}

/**
 * Tells the client of a bridge that connected after {@link serveIdleWindow} answered for it to list the tools and resources again; called once the bridge serves.
 * @param output - The client's side; the process's stdout unless a test names another.
 * @example announceServer()
 */
export function announceServer(output: Writable = process.stdout): void {
  for (const method of [
    'notifications/tools/list_changed',
    'notifications/resources/list_changed',
  ])
    output.write(serializeMessage({ jsonrpc: '2.0', method }))
}
