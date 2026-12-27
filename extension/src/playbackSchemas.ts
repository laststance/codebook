import { z } from 'zod'

import { PLAYBACK_SEEK_STOP_SNAP_MS, RECORDING_VERSION } from './constants'
import type { StudyId } from './domainTypes'
import { studyIdSchema } from './legacyStudySchemas'
import { recordingHashSchema } from './recordingSchemas'

/** What the playback controller runs: every control names its study and the revision it was decided on. */
export type PlaybackCommand = { studyId: StudyId; expectedRevision: number } & (
  { action: 'open' | 'play' | 'pause' } | { action: 'seek'; positionMs: number }
)

const expectedRevision = z.number().int().nonnegative()
const identity = {
  instanceId: z.uuid(),
  studyId: studyIdSchema,
  expectedRevision,
}
const positionMs = z.number().finite().nonnegative()
/**
 * What an agent sends to `codebook_playback`. An open moves nothing the agent has to have read first, so it may leave out the revision, and may name the run in place of the study: Codebook looks both up ({@link StudyService.playback}).
 */
export const playbackRequestSchema = z.discriminatedUnion('action', [
  z
    .strictObject({
      instanceId: z.uuid(),
      studyId: studyIdSchema.optional(),
      runId: z.uuid().optional(),
      expectedRevision: expectedRevision.optional(),
      action: z.literal('open'),
    })
    .refine(
      ({ studyId, runId }) => (studyId === undefined) !== (runId === undefined),
      'open names one replay: the runId of a run of this window, or the studyId of a saved recording.',
    ),
  z.strictObject({ ...identity, action: z.enum(['play', 'pause']) }),
  z.strictObject({ ...identity, action: z.literal('seek'), positionMs }),
])
export type PlaybackRequest = z.infer<typeof playbackRequestSchema>
// SDK 1.x publishes only object schemas; retain {@link playbackRequestSchema}'s conditional validation at this discoverable boundary.
export const playbackToolSchema = z
  .strictObject({
    instanceId: z.uuid(),
    action: z.enum(['open', 'play', 'pause', 'seek']),
    runId: z
      .uuid()
      .optional()
      .describe(
        'Only for open: the run of this window whose replay opens. Send it in place of studyId.',
      ),
    studyId: studyIdSchema
      .optional()
      .describe(
        'Required for play, pause and seek. For open: a recording of an earlier window, copied from codebook://<instanceId>/library.',
      ),
    expectedRevision: expectedRevision
      .optional()
      .describe(
        'Required for play, pause and seek: the revision of the last playback answer. Leave it out for open.',
      ),
    positionMs: positionMs
      .optional()
      .describe(
        `Required only for seek; use a position within the returned recording range. A position less than ${PLAYBACK_SEEK_STOP_SNAP_MS} ms before a recorded stop presents that stop. Omit for open, play and pause.`,
      ),
  })
  .superRefine((input, context) => {
    const parsed = playbackRequestSchema.safeParse(input)
    if (!parsed.success)
      for (const issue of parsed.error.issues) context.addIssue({ ...issue })
  })
export const playbackPreferenceSchema = z.strictObject({
  version: z.literal(RECORDING_VERSION),
  workspaceKey: recordingHashSchema,
  studyId: studyIdSchema,
  contextHash: recordingHashSchema.optional(),
  positionMs: z.number().finite().nonnegative(),
})
export type PlaybackPreference = z.infer<typeof playbackPreferenceSchema>
