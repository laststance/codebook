import type { TextDocument } from 'vscode'

/** The part of an open editor document that {@link hasUnsavedEditsAt} reads. */
type OpenDocument = Pick<TextDocument, 'isDirty' | 'getText'> & {
  uri: Pick<TextDocument['uri'], 'scheme' | 'fsPath'>
}

/**
 * Says whether the editor holds edits of one file that are not saved yet, so **Copy Entry** does not hand out text for the saved file while the learner's own text differs.
 * Called by the paste route of the Antigravity setup each time **Copy Entry** is pressed, with the editor's open documents. The file itself counts when its document is dirty. The untitled document **Open MCP Config** makes for a config that does not exist yet counts only once it holds text: the editor reports it dirty from the start, and an empty one is where Copy Entry's text is to be pasted.
 * @param documents - The documents the editor has open.
 * @param fsPath - The path of the file, as the editor words the path of a `file:` URI.
 * @returns `true` when a dirty `file:` document of that path, or an untitled one that holds text, is open.
 * @example hasUnsavedEditsAt(vscode.workspace.textDocuments, vscode.Uri.file('/home/me/.gemini/config/mcp_config.json').fsPath) // => false until the learner types in it
 */
export function hasUnsavedEditsAt(
  documents: readonly OpenDocument[],
  fsPath: string,
): boolean {
  return documents.some(
    (document) =>
      document.isDirty &&
      document.uri.fsPath === fsPath &&
      // The untitled document of a missing file is dirty while empty; only the text the learner put in it is an edit.
      (document.uri.scheme === 'file' ||
        (document.uri.scheme === 'untitled' && document.getText() !== '')),
  )
}
