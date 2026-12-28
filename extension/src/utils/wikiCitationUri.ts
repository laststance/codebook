import type { WikiCitation } from './storedWikiConversation'
import type { WikiEditorScheme } from './wikiEditorSchemeOf'

/**
 * Writes the link that opens a cited line in the editor: the opened repository, the file, its line and the hash the file had when it was read, by which the editor warns about a newer file.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for each citation it checked, and by {@link wikiTurnViewOf} for the page. A model's own link never gets here.
 * @param projectRoot - Canonical opened repository.
 * @param editorScheme - The scheme of the editor's links.
 * @param citation - The checked citation.
 * @returns The link.
 * @example wikiCitationUri('/repo', 'vscode', { path: 'src/a.ts', line: 3, sha256 }) // => 'vscode://laststance.codebook/source?root=%2Frepo&path=src%2Fa.ts&line=3&sha256=…'
 */
export function wikiCitationUri(
  projectRoot: string,
  editorScheme: WikiEditorScheme,
  citation: Pick<WikiCitation, 'path' | 'line' | 'sha256'>,
): string {
  const parameters = new URLSearchParams({
    root: projectRoot,
    path: citation.path,
    line: String(citation.line),
    sha256: citation.sha256,
  })
  // The editor reads the percent codes and leaves a `+` as it is, so only a `+` of the name may be one.
  const query = String(parameters).replaceAll('+', '%20')
  return `${editorScheme}://laststance.codebook/source?${query}`
}
