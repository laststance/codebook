import { z } from 'zod'

import {
  NODE_SERVER_REQUEST_CONTEXT_SEEN_LIMIT_COUNT,
  NODE_SERVER_REQUEST_CONTEXT_VALUE_LIMIT_CHARS,
} from '../constants'
import type { NodeServerRequestContext } from '../nodeServerDebugger'

import { unquotedDebugText } from './unquotedDebugText'

/** The JSON text the request-context read answers when the process holds a Codebook request context. */
const readAnswerSchema = z.object({
  context: z
    .string()
    .max(NODE_SERVER_REQUEST_CONTEXT_VALUE_LIMIT_CHARS)
    .nullable(),
  seen: z
    .array(z.string().max(NODE_SERVER_REQUEST_CONTEXT_VALUE_LIMIT_CHARS))
    .max(NODE_SERVER_REQUEST_CONTEXT_SEEN_LIMIT_COUNT),
})

/**
 * Reads the answer of the request-context read on a declared stop's paused frame ({@link NODE_SERVER_REQUEST_CONTEXT_EXPRESSION}).
 * Why it exists: the answer comes from the server process, so it is checked as untrusted text and bounded before the run decides by it ({@link requestContextVerdict}).
 * Called by the editor's node-server debugger with the DAP `evaluate` result, and by the real-process tests' inspector stand-in with the CDP value.
 * @param result - The evaluate's result, a string when the runtime answered.
 * @returns
 * - `{ kind: 'no-store' }` when the process holds no Codebook request context
 * - `{ kind: 'read', context, seen }` for the JSON answer
 * - `undefined` for no answer, or one that is not one of those shapes
 * @example
 * requestContextAnswerOf(`'{"context":"run-1/declared","seen":["run-1/declared"]}'`) // => { kind: 'read', context: 'run-1/declared', seen: ['run-1/declared'] }
 * requestContextAnswerOf("'no-store'") // => { kind: 'no-store' }
 * requestContextAnswerOf(undefined) // => undefined
 */
export function requestContextAnswerOf(
  result: unknown,
): NodeServerRequestContext | undefined {
  if (typeof result !== 'string') return undefined
  const text = unquotedDebugText(result.trim())
  if (text === 'no-store') return { kind: 'no-store' }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    // A text that is no JSON is no answer: the window decides.
    return undefined
  }
  const answer = readAnswerSchema.safeParse(parsed)
  return answer.success
    ? { kind: 'read', context: answer.data.context, seen: answer.data.seen }
    : undefined
}
