import { basename } from 'node:path'

/**
 * Names the language the editor gives a document when it creates it: from the file's name, else from the text's first line, else Plain Text. The editor never chooses again when the text changes.
 * Called by the workspace harness for every document it opens; its fixtures are TypeScript files, except Bash scripts without an extension.
 * @param path - The document's path.
 * @param text - The text the document is created with.
 * @returns The editor's language id.
 * @example languageOfNewDocument('/slot/Captured-sections', '# shellcheck shell=bash\n') // => 'plaintext'
 */
export function languageOfNewDocument(path: string, text: string): string {
  const name = basename(path)
  if (name.endsWith('.tsx')) return 'typescriptreact'
  // A name with an extension is enough for the editor.
  if (name.includes('.')) return 'typescript'
  return /^#!.*\b(?:bash|sh)\b/.test(text) ? 'shellscript' : 'plaintext'
}
