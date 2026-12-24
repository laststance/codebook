import type { z } from 'zod'

import { REPOSITORY_CONFIG_LIMIT_BYTES } from '../constants'

/**
 * Refuses a declaration larger than a run's configuration may be.
 * Called by the refinements of {@link rustTestConfigSchema} and {@link swiftTestConfigSchema}.
 * @param configuration - The declaration.
 * @param context - The refinement context the issue is added to.
 * @param subject - How the sentence names the declaration (`Rust test`).
 * @example addConfigurationSizeIssue(configuration, context, 'Swift test') // adds 'Swift test configuration exceeds 65536 bytes.'
 */
export function addConfigurationSizeIssue(
  configuration: unknown,
  context: z.RefinementCtx,
  subject: string,
): void {
  if (
    Buffer.byteLength(JSON.stringify(configuration)) >
    REPOSITORY_CONFIG_LIMIT_BYTES
  )
    context.addIssue({
      code: 'custom',
      message: `${subject} configuration exceeds ${REPOSITORY_CONFIG_LIMIT_BYTES} bytes.`,
    })
}
