import { StudyError } from '../errors'

import { apiServerRefusalOf } from './apiServerRefusalOf'

/** The help that the refusals of a page run's server point at, and the one of an extension run. */
const PAGE_HELP = 'codebook://help/repository-browser#api-server-'
const EXTENSION_HELP = 'codebook://help/chrome-extension#api-server-'

/**
 * Words a failure of the extension's own server for the chat: the words of a page run's server, with the help of an extension run.
 * Called by {@link OwnedChromeExtensionRun} when the server's check or its start fails.
 * @param error - What the step threw.
 * @param context - The step, the port, the exit once the process ended, and the failure's words without private paths.
 * @returns The refusal; an error that is no {@link StudyError} of the server as it came.
 * @example await extensionServerRefusalOf(error, { step: 'api-server-check', port: 4100, cause: 'x' }) // => a StudyError whose recovery names codebook://help/chrome-extension#api-server-PORT_UNAVAILABLE
 */
export async function extensionServerRefusalOf(
  error: unknown,
  context: Omit<Parameters<typeof apiServerRefusalOf>[1], 'journalUri'>,
): Promise<unknown> {
  const refusal = await apiServerRefusalOf(error, {
    ...context,
    journalUri: 'codebook://help/chrome-extension',
  })
  return refusal instanceof StudyError
    ? new StudyError(
        refusal.code,
        refusal.message,
        refusal.causeDetail,
        refusal.recoveryOverride?.replaceAll(PAGE_HELP, EXTENSION_HELP),
        undefined,
        refusal.details,
      )
    : refusal
}
