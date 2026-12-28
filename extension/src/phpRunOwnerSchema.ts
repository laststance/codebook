import { z } from 'zod'

/** A process as it is told from a later one of the same id: by its start ({@link readProcessStart}). */
const recordedProcessSchema = z.strictObject({
  processId: z.number().int().positive(),
  startedAt: z.string().min(1),
})

/** The file by which a run's private folder says whose it is. */
export const PHP_RUN_OWNER_FILE = 'owner.json'

/** Whose a run's private folder is: the editor window's process, the test once it was started, without its start where the system did not tell that, and the port of a web server, which is known before. Written by {@link PhpRunFolder}, read by {@link removeLeftPhpRuns}. */
export const phpRunOwnerSchema = z.strictObject({
  host: recordedProcessSchema,
  test: recordedProcessSchema.partial({ startedAt: true }).optional(),
  port: z.number().int().positive().optional(),
})
export type RecordedPhpProcess = z.infer<typeof recordedProcessSchema>
export type PhpRunOwner = z.infer<typeof phpRunOwnerSchema>
