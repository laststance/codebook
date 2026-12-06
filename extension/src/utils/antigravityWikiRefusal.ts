import type { EditorHost } from './editorHost'
import type { WikiRunKind } from './wikiUpdateRun'

/** What the learner types in Antigravity's Agent panel to have the Wiki written or brought up to date there; the generate request is also the one the `viewsWelcome` row of Antigravity in `package.json` names, which a manifest test pins. */
const AGENT_PANEL_WIKI_REQUESTS: Record<WikiRunKind, string> = {
  generate: '/codebook Generate the LLM Wiki for this project',
  update: '/codebook Update LLM Wiki for this project',
}

/**
 * Words why Generate and Update LLM Wiki start nothing in Antigravity and how to ask the Agent panel instead, so no run opens Copilot Chat, which that editor does not have.
 * Called by {@link generateDeepWiki} and {@link updateDeepWiki} (the Command Palette, the view's rows, the reader's Update button) before any start check, confirmation or marker; the hand-over to the Agent panel is a later cycle (Issue 412, I7).
 * @param host - The editor this window runs in ({@link editorHost}).
 * @param kind - The run the learner asked for.
 * @returns
 * - In Antigravity: the sentence that names the Agent panel and the request to type there
 * - In every other editor: `undefined`, so the start goes on as before
 * @example
 * antigravityWikiRefusal('antigravity', 'generate')
 * // => "Codebook does not hand the LLM Wiki to Antigravity's Agent panel yet. Open the Agent panel and ask it: /codebook Generate the LLM Wiki for this project"
 * antigravityWikiRefusal('vscode', 'update') // => undefined
 */
export function antigravityWikiRefusal(
  host: EditorHost,
  kind: WikiRunKind,
): string | undefined {
  if (host !== 'antigravity') return undefined
  return `Codebook does not hand the LLM Wiki to Antigravity's Agent panel yet. Open the Agent panel and ask it: ${AGENT_PANEL_WIKI_REQUESTS[kind]}`
}
