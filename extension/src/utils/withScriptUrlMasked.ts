import type { ConfiguredObservation } from '../configuredStudySchemas'

import { isPhpObservedSource } from './isPhpObservedSource'

/**
 * Masks the address of the script in the source of a pause, the one text of it that came from the running page.
 * Called where a snapshot or an observation is shown to a chat or written to disk; a pause in PHP has no such address and stays as it is.
 * @param source - The source of the pause.
 * @param mask - Hides the learner's secrets in the address.
 * @returns The source with the masked address.
 * @example withScriptUrlMasked(observation.source, (url) => maskLearnerSecretText(url, secrets))
 */
export function withScriptUrlMasked(
  source: ConfiguredObservation['source'],
  mask: (scriptUrl: string) => string,
): ConfiguredObservation['source'] {
  return isPhpObservedSource(source)
    ? source
    : { ...source, scriptUrl: mask(source.scriptUrl) }
}
