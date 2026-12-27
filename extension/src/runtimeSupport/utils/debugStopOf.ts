import { z } from 'zod'

import type { DebugThreadId } from '../../domainTypes'

const stoppedEventSchema = z.object({
  type: z.literal('event'),
  event: z.literal('stopped'),
  body: z
    .object({
      reason: z.string().optional(),
      preserveFocusHint: z.boolean().optional(),
      threadId: z.number().optional(),
    })
    .optional(),
})

/**
 * Reads a debug adapter's `stopped` event from one of its messages; asked by {@link StudyWorkspace}'s debug adapter tracker for every message of every session.
 * The adapter sends that event when the debugged program stops (a breakpoint, a step, an exception) and never when the learner selects another frame in the Call Stack view, which the editor reports to an extension the same way, as a new active stack frame. The event also says why the program stopped, which tells a stop the learner started (a step) from one that happened by itself, whether the adapter asks the editor to keep the focus where it is (`preserveFocusHint`), in which case the editor does not bring the stop to the front, and which thread stopped, whose frames the editor then asks for and picks the focused one from.
 * @param message - A message of the Debug Adapter Protocol as the tracker receives it.
 * @returns The stop for an event named `stopped`: `reason` is the one the adapter gave (`breakpoint`, `step`, ...; `undefined` when it gave none), `keepsFocus` is `true` only when the adapter set `preserveFocusHint`, and `threadId` is the stopped thread (`undefined` when the adapter named none). `undefined` for every other event, for requests and responses, and for what is no message.
 * @example
 * debugStopOf({ type: 'event', event: 'stopped', body: { reason: 'step', threadId: 1 } }) // => { reason: 'step', keepsFocus: false, threadId: 1 }
 * debugStopOf({ type: 'response', command: 'stackTrace' }) // => undefined
 */
export function debugStopOf(message: unknown):
  | {
      reason: string | undefined
      keepsFocus: boolean
      threadId: DebugThreadId | undefined
    }
  | undefined {
  const parsed = stoppedEventSchema.safeParse(message)
  if (!parsed.success) return undefined
  return {
    reason: parsed.data.body?.reason,
    keepsFocus: parsed.data.body?.preserveFocusHint === true,
    threadId: parsed.data.body?.threadId,
  }
}
