import { z } from 'zod'

import { REPOSITORY_INSPECTION_LIMIT } from './constants'

/**
 * Builds the `inspections` field of a stop that runs under `codebook-lldb`: the shape and bounds of every profile's inspections with one language's own path rule.
 * Why it exists: the JavaScript profiles refuse JavaScript's reserved words in a path; a Rust or Swift path is never evaluated, only looked up by name, so each language states its own names.
 * Called by {@link rustStopInspectionsSchema} and {@link swiftStopInspectionsSchema}; {@link addStopInspectionIssues} adds the rule that a stop needs a required value.
 * @param inspectionPath - The language's path rule.
 * @param description - What a chat reads about the field in the profile's help.
 * @returns The schema of a stop's inspections.
 * @example lldbStopInspectionsSchema(z.string(), 'What the paused function holds.').parse([{ path: 'count', mode: 'value', required: true }])
 */
export function lldbStopInspectionsSchema<Path extends z.ZodType<string>>(
  inspectionPath: Path,
  description: string,
) {
  return z
    .array(
      z.strictObject({
        path: inspectionPath,
        mode: z.enum(['value', 'type']),
        required: z.boolean(),
      }),
    )
    .min(1)
    .max(REPOSITORY_INSPECTION_LIMIT)
    .describe(description)
}
