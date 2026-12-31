import { WIKI_CHAT_SETTING_KEY } from '../constants'

import { OR_COPILOT, type SideWikiChat } from './createWikiChatChoice'

/**
 * Describes the Codex extension as a chat that can get this window's LLM Wiki requests.
 * Called once by {@link activate} for {@link createWikiChatChoice}.
 * @param extension.platform - The system this window's extensions run on.
 * @param extension.isInstalled - Whether this window has the extension; `false` when it is turned off.
 * @param extension.isSkillInstalled - Whether Codebook placed its skill for it ({@link hasInstalledCodexSkill}).
 * @returns See {@link SideWikiChat}.
 * @example codexWikiChat({ platform: 'win32', isInstalled: () => true, isSkillInstalled }).refusal() // => 'Codebook uses the Codex extension on macOS and Linux only in this version. Set codebook.wikiChat to copilot.'
 */
export const codexWikiChat = (extension: {
  platform: NodeJS.Platform
  isInstalled: () => boolean
  isSkillInstalled: () => Promise<boolean>
}): SideWikiChat => ({
  chat: 'codex',
  item: {
    label: 'Codex',
    description: 'copies the request and opens Codex; you paste it and send it',
  },
  isSkillInstalled: extension.isSkillInstalled,
  refusal: () => {
    if (extension.platform === 'win32')
      return `Codebook uses the Codex extension on macOS and Linux only in this version. Set codebook.${WIKI_CHAT_SETTING_KEY} to copilot.`
    return extension.isInstalled()
      ? undefined
      : `Codebook sends LLM Wiki requests to Codex, but the Codex extension is not installed or is turned off in this window. Install it, ${OR_COPILOT}`
  },
})
