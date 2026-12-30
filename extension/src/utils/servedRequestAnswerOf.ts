import { z } from 'zod'

import { unquotedDebugText } from './unquotedDebugText'

/** What the server's own process says of the request that its paused code works for. */
const servedRequestSchema = z.object({
  method: z.string().max(64),
  path: z.string().max(4_096),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  origin: z.string().max(4_096).optional(),
  asksFirst: z.boolean(),
  isAnswered: z.boolean(),
})

/** What a stop in the extension's own server knows of its request: the request, that the code runs for none, or nothing at all. */
export type ServedRequestAnswer =
  | { kind: 'request'; request: z.infer<typeof servedRequestSchema> }
  | { kind: 'none' }
  | { kind: 'unknown' }

/**
 * Reads the answer of {@link SERVED_REQUEST_EXPRESSION} on a paused frame. It comes from the learner's process, so it is checked as untrusted text.
 * Called by {@link ExtensionApiServer} for each hit of a declared stop.
 * @param text - The result as the debugger renders it, quotes included; `undefined` when nothing answered in time.
 * @example servedRequestAnswerOf("'none'") // => { kind: 'none' }
 * @example servedRequestAnswerOf(undefined) // => { kind: 'unknown' }
 */
export function servedRequestAnswerOf(
  text: string | undefined,
): ServedRequestAnswer {
  const said = unquotedDebugText(text?.trim() ?? '')
  if (said === 'none') return { kind: 'none' }
  try {
    return {
      kind: 'request',
      request: servedRequestSchema.parse(JSON.parse(said)),
    }
  } catch {
    return { kind: 'unknown' }
  }
}
