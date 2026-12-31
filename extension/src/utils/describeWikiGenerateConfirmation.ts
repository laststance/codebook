import { describeMinutes } from './describeMinutes'
import type { OpenWikiDraft } from './readOpenWikiDraft'
import type { WikiUpdateHost } from './wikiUpdateRun'

/** The confirmation every generation shows before anything starts: its title and its detail. */
type WikiGenerateConfirmation = { title: string; detail: string }

/**
 * Words the confirmation of a first LLM Wiki generation: the project, the resolved folder it is written to, where the request goes, what the learner does while it runs and when Codebook stops waiting.
 *
 * Why: PRODUCT_GOAL requires the resolved destination to show before a generation, and a generation uses the learner's plan for many minutes. VS Code's chat asks to approve many commands, so its detail says so instead of "You can keep working"; the Cursor agent CLI runs without prompts, with the model it is set to use.
 * Trigger: {@link startWikiGenerate} asks for it through the extension before the marker is claimed.
 *
 * @param options.host - The editor host that runs the generation.
 * @param options.projectName - The opened folder's name.
 * @param options.outputDirectory - The resolved Wiki folder.
 * @param options.chatHandOver - For VS Code: where the request goes ({@link describeWikiChatHandOver} with `generate`); ignored for Cursor.
 * @param options.timeoutMs - How long nothing may be written, named in whole minutes.
 * @param options.draft - What an earlier generation left unfinished, with which this one goes on; none for a new start.
 * @returns The title and the detail.
 * @example
 * describeWikiGenerateConfirmation({ host: 'cursor', projectName: 'recipes', outputDirectory: '/repo/.codebook/wiki', chatHandOver: '', timeoutMs: 1_200_000 }).title
 * // => 'Generate the LLM Wiki of recipes?'
 */
export function describeWikiGenerateConfirmation(options: {
  host: WikiUpdateHost
  projectName: string
  outputDirectory: string
  chatHandOver: string
  timeoutMs: number
  draft?: OpenWikiDraft
}): WikiGenerateConfirmation {
  const limit = describeMinutes(options.timeoutMs)
  const watch = `Codebook watches until nothing is written for ${limit}.`
  // Each host says where the request goes and what the learner does while it runs; a host without a line here does not compile.
  const runners: Record<WikiUpdateHost, string> = {
    vscode: `${options.chatHandOver} The chat asks you to approve its commands and may ask you to Continue, so keep the Chat view open; it uses your chat plan. ${watch}`,
    cursor: `It runs through Cursor’s agent CLI (cursor-agent) without further prompts and uses your Cursor plan; the agent can edit files and run commands in this project. The model is the one cursor-agent is set to use; Codebook does not choose it. Codebook stops it when it writes nothing for ${limit}; you can keep working.`,
    antigravity: `${options.chatHandOver} Keep the Agent panel open in case it asks for confirmation; it uses your Antigravity plan. ${watch}`,
    devin: `${options.chatHandOver} Keep Devin Local open in case it asks for confirmation; it uses your Devin plan. ${watch}`,
    claude: `${options.chatHandOver} Keep Claude Code open: it asks you to approve its commands and uses your Claude plan. ${watch}`,
    codex: `${options.chatHandOver} Keep Codex open in case it asks you to approve a command; it uses the account you signed in to Codex with. ${watch}`,
  }
  const earlierWork = options.draft
    ? ' An earlier generation stopped before it was published; this one goes on with its notes and pages.'
    : ''
  return {
    title: `Generate the LLM Wiki of ${options.projectName}?`,
    detail: `It is written to ${options.outputDirectory}.${earlierWork}\n\n${runners[options.host]}`,
  }
}
