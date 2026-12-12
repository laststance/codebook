import { ANTIGRAVITY_URI_SCHEME } from '../constants'

import type { EditorHost } from './editorHost'

/** The URI scheme whose editor opens the Wiki reader's source, update and settings links. */
export type WikiEditorScheme =
  'vscode' | 'cursor' | 'devin' | typeof ANTIGRAVITY_URI_SCHEME

/** Every URI scheme Codebook accepts and rebinds for its own Wiki links. */
export const WIKI_EDITOR_SCHEMES: readonly WikiEditorScheme[] = [
  'vscode',
  'cursor',
  'devin',
  ANTIGRAVITY_URI_SCHEME,
]

/** Maps each detected editor host to the URI scheme its OS protocol handler registers. */
const WIKI_EDITOR_SCHEME_BY_HOST: Readonly<
  Record<EditorHost, WikiEditorScheme>
> = {
  vscode: 'vscode',
  cursor: 'cursor',
  devin: 'devin',
  antigravity: ANTIGRAVITY_URI_SCHEME,
}

/**
 * Names the URI scheme of the editor serving this window's Wiki reader.
 *
 * Devin Desktop and Antigravity IDE keep VS Code-compatible runtime plumbing ({@link WikiUpdateHost}) while registering their own `devin` and `antigravity-ide` URI schemes, so reader and citation links use this scheme while update orchestration keeps the runtime host.
 *
 * @param host - The detected editor host ({@link editorHost}).
 * @returns The registered URI scheme for `host`.
 * @example
 * ```ts
 * wikiEditorSchemeOf('antigravity') // => 'antigravity-ide'
 * wikiEditorSchemeOf('devin')       // => 'devin'
 * ```
 */
export function wikiEditorSchemeOf(host: EditorHost): WikiEditorScheme {
  return WIKI_EDITOR_SCHEME_BY_HOST[host]
}
