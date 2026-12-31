/**
 * Runs one managed skill removal step and captures its status or thrown failure without aborting an independent MCP config cleanup step.
 *
 * Why it exists: `antigravitySetup`, `claudeCodeSetup` and `codexSetup` remove the managed skill and settle the independent MCP entry record under one setup lock so a refusal in one piece still runs and reports the other.
 * Called by `removeUnderLock` in `antigravitySetup.ts`, `claudeCodeSetup.ts` and `codexSetup.ts`.
 *
 * @param remove - Managed skill removal invocation returning `{ status }`.
 * @returns `{ status }` on success, or `{ status: 'not-installed', failure }` when removal threw.
 * @example
 * ```ts
 * await captureSkillRemoval(() => Promise.resolve({ status: 'removed' as const })) // => { status: 'removed' }
 * ```
 */
export async function captureSkillRemoval<Status extends string>(
  remove: () => Promise<{ status: Status }>,
): Promise<{ status: Status | 'not-installed'; failure?: Error }> {
  try {
    const removal = await remove()
    return { status: removal.status }
  } catch (error: unknown) {
    return {
      status: 'not-installed',
      failure: error instanceof Error ? error : new Error(String(error)),
    }
  }
}
