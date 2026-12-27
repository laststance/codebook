import { z } from 'zod'

/** A process as it is told from a later one of the same id: by its start ({@link readProcessStart}). */
const recordedProcessSchema = z.strictObject({
  processId: z.number().int().positive(),
  startedAt: z.string().min(1),
})

/** The file by which a run's private folder says whose it is. */
export const PHP_RUN_OWNER_FILE = 'owner.json'

/** Whose a run's private folder is: the editor window's process, and the test once it was started. Written by {@link PhpRunFolder}, read by {@link removeLeftPhpRuns}. */
export const phpRunOwnerSchema = z.strictObject({
  host: recordedProcessSchema,
  test: recordedProcessSchema.optional(),
})
export type RecordedPhpProcess = z.infer<typeof recordedProcessSchema>
