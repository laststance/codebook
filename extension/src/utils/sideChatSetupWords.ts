import type { SideChatWords } from './createSideChatSetup'

/** What the learner reads about the setup of the Claude Code extension; its files are shared by every session of the user, and Codebook never runs `claude mcp remove`, so the question names both. */
export const CLAUDE_SETUP_WORDS: SideChatWords = {
  setUpRefused: 'Codebook could not set up the Claude Code extension',
  refreshRefused: 'Codebook could not refresh its Claude Code setup',
  extensionGone:
    'The Claude Code extension is uninstalled or turned off here, so bring it back first: then Codebook: Set Up AI Chat repairs the setup, and Codebook: Remove Managed Claude Code Setup takes the skill away and says how the server goes.',
  removalQuestion:
    'Remove the Codebook skill from the Claude Code extension? Every Claude Code session of yours shares it. Codebook never removes its MCP server; the result names the command that does.',
  removalAction: 'Remove Claude Code setup',
  removalStepRunning:
    'Codebook did not remove its Claude Code setup: a Claude Code skill step of this window is still running and could write the skill again. Reload the window (Developer: Reload Window) to end it, then run Codebook: Remove Managed Claude Code Setup again.',
}

/** What the learner reads about the setup of the Codex extension; the skill stands in the open skill folder of the home folder and the server in Codex's own configuration, so the question names who else uses them. */
export const CODEX_SETUP_WORDS: SideChatWords = {
  setUpRefused: 'Codebook could not set up the Codex extension',
  refreshRefused: 'Codebook could not refresh its Codex setup',
  extensionGone:
    'The Codex extension is uninstalled or turned off here, so bring it back first: then Codebook: Set Up AI Chat repairs the setup, and Codebook: Remove Managed Codex Setup takes it away.',
  removalQuestion:
    'Remove the Codebook skill and MCP server from Codex? The skill is in ~/.agents/skills, which other agents read too, and every Codex session of yours shares the server. Codebook removes only what it placed.',
  removalAction: 'Remove Codex setup',
  removalStepRunning:
    'Codebook did not remove its Codex setup: a Codex skill step of this window is still running and could write the skill again. Reload the window (Developer: Reload Window) to end it, then run Codebook: Remove Managed Codex Setup again.',
}
