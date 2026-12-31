import { MIN_NODE_MAJOR_VERSION } from '../constants'

import { SET_UP_AI_CHAT_COMMAND } from './startOverBy'

/**
 * Words what a learner reads when Codebook finds no external Node.js that an editor's AI chat could start Codebook's bridge with.
 *
 * Why it exists: the lookup's own text (`spawn node ENOENT`) names neither what is missing nor what to do, and can carry the program's output. Called for Cursor by Set Up AI Chat and by the registration at a window's start, and for the setups of Devin Desktop, the Claude Code extension and the Codex extension.
 *
 * @param chat - Whose connection needs the Node.js, as the learner knows it.
 * @param editor - The editor to restart: it finds only what was installed before it started.
 * @returns What is missing, the two ways out and the command that follows; without the lookup's own text.
 * @example missingNodeSentence('Claude Code', 'VS Code') // => 'Codebook found no Node.js 24 or later for its connection to Claude Code. Install it from nodejs.org and restart VS Code, or enter its path in the setting codebook.nodeExecutable. Then run Codebook: Set Up AI Chat again.'
 */
export function missingNodeSentence(chat: string, editor: string): string {
  return `Codebook found no Node.js ${MIN_NODE_MAJOR_VERSION} or later for its connection to ${chat}. Install it from nodejs.org and restart ${editor}, or enter its path in the setting codebook.nodeExecutable. Then run ${SET_UP_AI_CHAT_COMMAND} again.`
}
