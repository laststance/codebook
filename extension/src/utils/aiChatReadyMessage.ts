import {
  CODEX_SKILL_COMMAND,
  DEVIN_ENTRY_REFRESHED_DISABLED_SENTENCE,
  DEVIN_ENTRY_REFRESHED_SENTENCE,
} from '../constants'

/** The editors whose **Codebook: Set Up AI Chat** ends with its own next step. */
type AiChatHost =
  'vscode' | 'cursor' | 'devin' | 'claude' | 'antigravity' | 'codex'

/** What each editor's learner reads when setup has finished. */
const READY_MESSAGES: Record<AiChatHost, string> = {
  vscode:
    'Codebook AI chat is ready for this workspace. Open a new chat and choose /codebook; the default Copilot harness and a Local session both reach Codebook. If the agent says that no Codebook tool is connected, run Codebook: Start Agent Server, then send your message again.',
  cursor:
    'Codebook skill and workspace setup saved. Check Cursor Customize > MCPs for Codebook before using /codebook; if absent, close and reopen this work window.',
  claude:
    'Codebook skill and MCP server saved for the Claude Code extension. Start a new Claude Code chat in this window, then type /codebook. A chat that was already open does not load the new server.',
  codex: `Codebook skill and MCP server saved for the Codex extension. Start a new Codex chat in this window, then type ${CODEX_SKILL_COMMAND} with your question. A chat that was already open may not find the new server.`,
  devin:
    "Codebook skill and MCP server saved for Devin Local. Reload this window so Devin Local loads Codebook's MCP server, then type /devin:codebook in a Local session.",
  antigravity:
    'Codebook placed its skill in ~/.gemini/config/skills/codebook and found its codebook entry in ~/.gemini/config/mcp_config.json. Antigravity loads a new MCP server only when a window loads, so reload this window, then open the Agent panel and type /codebook with your question.',
}

/** What the Devin Desktop learner reads instead of the reload promise when Devin's Customize keeps Codebook's entry turned off: a reload alone loads no server for it. */
const DEVIN_ENTRY_TURNED_OFF_MESSAGE =
  "Codebook skill and MCP server saved for Devin Local, but the codebook server is turned off in Devin's Customize. Turn it on there, reload this window, then type /devin:codebook in a Local session."

/**
 * Words what the learner reads when **Codebook: Set Up AI Chat** has finished, so the learner knows the next step in that editor; called by the setup command in {@link activate}.
 * VS Code opens a new chat in its Copilot harness, or in a Local session where the learner chose that; both get Codebook's server from the definition of {@link vscodeBridgeLaunch}, which stands only while the window's agent server runs. Devin Desktop's Devin Local reads its MCP config only when a window loads, and offers the skill under its source-qualified name `/devin:codebook`.
 * @param host - The editor the setup ran in: Cursor registers Codebook under Customize > MCPs, and Devin Desktop and Antigravity need a reload.
 * @param options - `devinEntryDisabled`: the Devin entry kept `"disabled": true`, so the notice sends the learner to Devin's Customize instead of promising that the reload loads the server; read only for `devin`. `codexConfigPath`: the `config.toml` that holds Codebook's entry, named because the Codex extension can read another one than this window named; read only for `codex`.
 * @returns The sentence for the editor's information message.
 * @example
 * aiChatReadyMessage('devin', { devinEntryDisabled: true }) // => "Codebook skill and MCP server saved for Devin Local, but the codebook server is turned off in Devin's Customize. Turn it on there, reload this window, then type /devin:codebook in a Local session."
 * aiChatReadyMessage('cursor') // => 'Codebook skill and workspace setup saved. Check Cursor Customize > MCPs for Codebook before using /codebook; if absent, close and reopen this work window.'
 */
export function aiChatReadyMessage(
  host: AiChatHost,
  options: { devinEntryDisabled?: boolean; codexConfigPath?: string } = {},
): string {
  // A turned-off Devin entry is never loaded by the reload, so the learner turns it on first.
  if (host === 'devin' && options.devinEntryDisabled)
    return DEVIN_ENTRY_TURNED_OFF_MESSAGE
  // The file is the learner's own, and a remote window can give the Codex extension another CODEX_HOME than Codebook sees.
  if (host === 'codex' && options.codexConfigPath)
    return `${READY_MESSAGES.codex} The server stands in ${options.codexConfigPath}.`
  return READY_MESSAGES[host]
}

/**
 * Words what a Devin Desktop learner reads after activation brought Codebook's MCP entry to this installation, so a turned-off entry sends them to Devin's Customize instead of promising that the reload starts the server; called by the activation refresh in {@link activate}.
 * @param entryDisabled - The entry kept `"disabled": true` in Devin's MCP config.
 * @returns The notice text; the reload sentence when the entry is on.
 * @example
 * devinEntryRefreshedMessage(true) // => "Codebook updated its MCP server entry for Devin Local to this installation, but the codebook server is turned off in Devin's Customize. Turn it on there, then reload this window so Devin Local starts the updated server."
 */
export function devinEntryRefreshedMessage(entryDisabled: boolean): string {
  // A turned-off entry is never loaded by the reload, so the learner turns it on first.
  return entryDisabled
    ? DEVIN_ENTRY_REFRESHED_DISABLED_SENTENCE
    : DEVIN_ENTRY_REFRESHED_SENTENCE
}
