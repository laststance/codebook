import { z } from 'zod'

import { SUMMARY_PART_MAX_SHARE, SUMMARY_PART_MIN_SHARE } from '../constants'

/** How much of the Application pane's height the Learning summary takes. */
export const summaryShareSchema = z
  .number()
  .min(SUMMARY_PART_MIN_SHARE)
  .max(SUMMARY_PART_MAX_SHARE)

/** What the lower part of the Application pane's page tells {@link SummaryInApplicationPane}; `page` names the load of the page that says it. */
export const summaryPartReportSchema = z.strictObject({
  type: z.literal('codebook-summary'),
  page: z.uuid(),
  content: z.discriminatedUnion('kind', [
    /** The page was loaded and waits for the summary. */
    z.strictObject({ kind: z.literal('page-ready') }),
    /** The Learning summary's own page said something; its schema is {@link messageSchema}. */
    z.strictObject({ kind: z.literal('message'), message: z.unknown() }),
    /** The learner pressed Hide or Show. */
    z.strictObject({ kind: z.literal('hidden'), isHidden: z.boolean() }),
    /** The learner moved the divider. */
    z.strictObject({ kind: z.literal('share'), share: summaryShareSchema }),
  ]),
})
export type SummaryPartReport = z.infer<typeof summaryPartReportSchema>

/** What {@link SummaryInApplicationPane} asks of that page. */
export interface SummaryPartRequest {
  type: 'codebook-summary'
  page: string
  content:
    | {
        kind: 'document'
        /** The Learning summary's page. */
        html: string
        share: number
        isHidden: boolean
        /** Whether the keyboard stood in the summary of the page before this one. */
        hadKeyboard: boolean
      }
    | { kind: 'withdraw' }
    | { kind: 'message'; message: unknown }
    | { kind: 'show' }
    /** The summary, or the application's part, gets the keyboard if the pane has it, else once it has it again. */
    | { kind: 'keyboard' }
    | { kind: 'application' }
}
