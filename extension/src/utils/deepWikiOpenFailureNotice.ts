import { WikiPathRefusedError } from './wikiPathRefusedError'
import { withFinalPeriod } from './withFinalPeriod'

/**
 * Keeps a path refusal's repair step intact when {@link activate} reports an Open DeepWiki failure.
 * @param error - The failure caught while opening the reader or its browser.
 * @param isWikiThere - Whether a manifest stands in the Wiki folder: Generate only offers the update there.
 * @returns The complete notice, with the refusal's own repair step, or the command that writes a missing Wiki or repairs the one that is there; a reason that already ends with a full stop keeps that one.
 * @example
 * deepWikiOpenFailureNotice(new Error('Missing entry page'), true)
 * // => 'Codebook could not open DeepWiki: Error: Missing entry page. Run Codebook: Update LLM Wiki in this project, then retry.'
 */
export function deepWikiOpenFailureNotice(
  error: unknown,
  isWikiThere: boolean,
): string {
  // A path refusal already names its next step; other failures need the command that helps, after one full stop that ends the reason.
  return error instanceof WikiPathRefusedError
    ? `Codebook could not open DeepWiki: ${error.message}`
    : `Codebook could not open DeepWiki: ${withFinalPeriod(String(error))} Run Codebook: ${isWikiThere ? 'Update' : 'Generate'} LLM Wiki in this project, then retry.`
}
