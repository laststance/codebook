/** The two sentences of the shared launcher's `ready` with a status below 500: a redirect, or a page that is not there. */
const ENTRY_NOT_SERVED_PATTERN =
  /^(?:Application root failed: |Selected application page failed or redirected: )[1-4]\d\d\b/

/**
 * Tells whether the server built the application and answered that the entry page is elsewhere or missing, so nothing about the build explains the failure.
 *
 * Why it exists: a failure of Next is followed by what Codebook does otherwise than the project's own `dev` script, which would mislead beside a redirect. Called by {@link ConfiguredBrowserRun} after the readiness check of a Next app threw.
 * @param error - What the readiness check threw.
 * @returns `true` for an answer with a status below 500; `false` for a server error, a server that ended and everything else.
 * @example isEntryNotServed(new Error('Selected application page failed or redirected: 307. Select …')) // => true
 */
export function isEntryNotServed(error: unknown): boolean {
  return error instanceof Error && ENTRY_NOT_SERVED_PATTERN.test(error.message)
}
