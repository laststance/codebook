import { CLAUDE_PROMPT_MIN_VERSION, WIKI_CHAT_SETTING_KEY } from '../constants'

import { OR_COPILOT, type SideWikiChat } from './createWikiChatChoice'
import { isNewerExtensionVersion } from './isNewerExtensionVersion'

/**
 * Describes the Claude Code extension as a chat that can get this window's LLM Wiki requests.
 * Called once by {@link activate} for {@link createWikiChatChoice}.
 * @param extension.platform - The system this window's extensions run on.
 * @param extension.readVersion - The version of the extension in this window; `undefined` when it is not installed or turned off.
 * @param extension.isSkillInstalled - Whether Codebook placed its skill for it ({@link hasInstalledClaudeSkill}).
 * @returns See {@link SideWikiChat}.
 * @example claudeWikiChat({ platform: 'darwin', readVersion: () => '2.1.352', isSkillInstalled }).refusal() // => undefined
 */
export const claudeWikiChat = (extension: {
  platform: NodeJS.Platform
  readVersion: () => string | undefined
  isSkillInstalled: () => Promise<boolean>
}): SideWikiChat => ({
  chat: 'claude-code',
  item: {
    label: 'Claude Code',
    description: 'fills the prompt box of a new session; you press Enter',
  },
  isSkillInstalled: extension.isSkillInstalled,
  refusal: () => {
    if (extension.platform === 'win32')
      return `Codebook uses the Claude Code extension on macOS and Linux only in this version. Set codebook.${WIKI_CHAT_SETTING_KEY} to copilot.`
    const version = extension.readVersion()
    if (version === undefined)
      return `Codebook sends LLM Wiki requests to Claude Code, but the Claude Code extension is not installed or is turned off in this window. Install it, ${OR_COPILOT}`
    // An older extension opens its side bar and leaves the prompt box empty.
    if (isNewerExtensionVersion(CLAUDE_PROMPT_MIN_VERSION, version))
      return `Codebook can fill the prompt box of the Claude Code extension from its version ${CLAUDE_PROMPT_MIN_VERSION} on, and this window has ${version}. Update that extension, ${OR_COPILOT}`
    return undefined
  },
})
