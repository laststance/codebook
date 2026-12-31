import { CLAUDE_SIDE_BAR_OPEN_COMMAND } from '../constants'

import { failureAtDraft, failureBeforeDraft } from './draftHandOverFailures'
import {
  runBoundedPanelHandOver,
  type PanelHandOverOptions,
  type PanelWikiHandOver,
} from './runBoundedEditorCommand'
import type { WikiRunKind } from './wikiUpdateRun'

/** What the learner reads when the Claude Code extension of this window lacks its command, as while it is still starting. */
const CLAUDE_COMMAND_MISSING_SENTENCE = `The Claude Code extension of this window does not offer its command ${CLAUDE_SIDE_BAR_OPEN_COMMAND} yet, so nothing was placed in Claude Code. Open Claude Code once, then try again.`

/**
 * Words where a Wiki request goes when the learner chose Claude Code, before they confirm.
 * Called by the confirmations of Generate LLM Wiki and of the browser's Update LLM Wiki.
 * @param runKind - Whether the confirmation is for a generation or an update.
 * @returns Two sentences: the new session that gets the draft, and the Enter that starts it.
 * @example
 * describeClaudeWikiHandOver('update')
 * // => 'Codebook opens a new Claude Code session in the side bar and prefills the update request for this project (your other sessions stay in the session history). Press Enter in Claude Code to start it.'
 */
export function describeClaudeWikiHandOver(runKind: WikiRunKind): string {
  const requestName =
    runKind === 'generate' ? 'the generate request' : 'the update request'
  return `Codebook opens a new Claude Code session in the side bar and prefills ${requestName} for this project (your other sessions stay in the session history). Press Enter in Claude Code to start it.`
}

/**
 * Puts a Wiki generate or update request into the prompt box of a new Claude Code session in this window; the learner sends it.
 *
 * Why this command: Claude Code documents `claude-vscode.sidebar.open` with a `prompt` for prefilling a new conversation from version 2.1.330 on (https://code.claude.com/docs/en/vs-code-settings, read against extension 2.1.352). It acts in this window and adds no editor group; the documented link `vscode://anthropic.claude-code/open` opens an editor tab in whichever window has the focus.
 * Called by the extension's launch of a Wiki run whose host is `claude`, inside the window's guard over Claude Code.
 * @param options - Prompt, run kind, command registry and executor, abort signal, bound of a command and context check.
 * @returns `working` once the prompt box was filled, `cancelled` on an abort, or `failed` with its sentence; a failure or an abort after the command ran leaves a draft that can still be sent.
 * @example
 * await handWikiRequestToClaude({ query: '/codebook Update LLM Wiki …', runKind: 'update', getCommands, runCommand, signal, commandTimeoutMs: 5_000 })
 * // => { outcome: 'working' }
 */
export function handWikiRequestToClaude(
  options: PanelHandOverOptions,
): Promise<PanelWikiHandOver> {
  return runBoundedPanelHandOver({
    ...options,
    preSendSteps: () => [],
    finalStep: () =>
      options.runCommand(CLAUDE_SIDE_BAR_OPEN_COMMAND, {
        prompt: options.query,
      }),
    unavailableReason: (commands) =>
      commands.includes(CLAUDE_SIDE_BAR_OPEN_COMMAND)
        ? undefined
        : CLAUDE_COMMAND_MISSING_SENTENCE,
    failBeforeSend: (stepLabel, outcome) =>
      failureBeforeDraft(
        'Claude Code',
        stepLabel,
        outcome,
        options.commandTimeoutMs,
        options.runKind,
      ),
    failAtSend: (outcome) =>
      failureAtDraft(
        'Claude Code',
        outcome,
        options.commandTimeoutMs,
        options.runKind,
      ),
  })
}
