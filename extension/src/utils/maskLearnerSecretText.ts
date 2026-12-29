import { cutSecretRangesIn } from './cutSecretRangesIn'
import { expandLearnerSecretForms } from './expandLearnerSecretForms'
import { maskRunSecrets } from './maskRunSecrets'

/**
 * Masks the learner's run secrets in a sentence, also where a JSON string, a URL or HTML escaped them, or a debugger cut the middle out.
 *
 * Why it exists: an error sentence, an Output line, a page URL or a JSON resource body may quote a secret in its escaped form (a quote, a backslash or a line break; percent-, form- or HTML-encoded), which an exact match of the raw secret would miss (ENG-4). Called by {@link ConfiguredBrowserRun} for its failures and Output lines, by {@link StudyService} for the causes it words and the lines it writes, and by the MCP protocol for resource text.
 * @param text - Any text that may hold a copy of a secret.
 * @param secrets - The learner's secrets of one run or of every live run; empty strings are ignored.
 * @returns The text with every secret, in any of those forms, replaced by the redaction mask; the text itself when there is no secret.
 * @example
 * maskLearnerSecretText('failed for "p\\"w"', new Set(['p"w'])) // => 'failed for "[masked]"'
 */
export function maskLearnerSecretText(
  text: string,
  secrets: ReadonlySet<string>,
): string {
  if (secrets.size === 0) return text
  const forms = expandLearnerSecretForms(secrets, true)
  // Whole secrets and the pieces at a cut are looked for in the same text: a mask put in first would hide the one from the search for the other.
  return maskRunSecrets(text, forms, (shown) => cutSecretRangesIn(shown, forms))
}
