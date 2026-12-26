import { StudyError } from '../errors'
import { viteRefusal, viteResealFailureSentence } from '../viteRefusals'

/**
 * Turns the failure of a stop's renewed seal into the refusal of the run: it says that the browser had opened and that one new start may pass, unlike the failure of a first seal.
 *
 * Called by {@link ConfiguredBrowserRun} when it seals the stops again for a new page generation.
 * @param error - What the renewed seal threw.
 * @param generation - The page generation the seal was renewed for.
 * @returns The refusal of a `VITE_SEAL_FAILED`, with a library refusal's reason and fields kept; every other error as it is.
 * @example throw viteResealFailure(error, 1) // VITE_SEAL_FAILED: Sealing the stops again after page load 1 failed: …
 */
export function viteResealFailure(error: unknown, generation: number): unknown {
  if (!(error instanceof StudyError) || error.code !== 'VITE_SEAL_FAILED')
    return error
  const message = viteResealFailureSentence(generation, error.message)
  const reason = error.details?.reason
  if (typeof reason !== 'string' || !reason.startsWith('library-'))
    return viteRefusal('VITE_SEAL_FAILED', message)
  return new StudyError(
    error.code,
    message,
    // The cause words the renewal that failed, like the message, not the first seal's text.
    message,
    // The general recovery covers a seal renewed after a page load; the library one says nothing ran.
    undefined,
    undefined,
    // The page had loaded, so its side effects are no longer none.
    { ...error.details, sideEffects: 'unknown' },
  )
}
