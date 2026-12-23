/** The chat of a VS Code window that gets Codebook's LLM Wiki requests, as the setting `codebook.wikiChat` names it. */
export type WikiChat = 'copilot' | 'claude-code'

/** Tells whether a value of the setting names a chat; `ask`, an unknown value and no value do not. @example isWikiChat('ask') // => false */
const isWikiChat = (setting: unknown): setting is WikiChat =>
  setting === 'copilot' || setting === 'claude-code'

/**
 * Decides which chat of a VS Code window gets a Wiki request, and asks the learner only when both chats can take it and neither was chosen before.
 * Called by {@link createWikiChatChoice} before each generation, each update and each question the reader's own models cannot answer.
 * @param options.setting - The value of `codebook.wikiChat`.
 * @param options.isClaudeReady - Whether the Claude Code extension is here, new enough and set up.
 * @param options.hasEditorModel - Whether the editor offers any model; without one Copilot Chat cannot answer.
 * @param options.pick - Asks the learner and keeps the answer.
 * @returns
 * - The chosen chat of the setting, ready or not: the caller refuses with the reason instead of sending the request elsewhere
 * - `copilot` while Claude Code is not ready
 * - `claude-code` when it is ready and the editor has no model
 * - The learner's pick otherwise; `undefined` when they dismissed it
 * @example
 * await resolveWikiChat({ setting: 'ask', isClaudeReady: async () => false, hasEditorModel, pick }) // => 'copilot', without a question
 */
export async function resolveWikiChat(options: {
  setting: unknown
  isClaudeReady: () => Promise<boolean>
  hasEditorModel: () => Promise<boolean>
  pick: () => Promise<WikiChat | undefined>
}): Promise<WikiChat | undefined> {
  if (isWikiChat(options.setting)) return options.setting
  if (!(await options.isClaudeReady())) return 'copilot'
  return (await options.hasEditorModel()) ? options.pick() : 'claude-code'
}
