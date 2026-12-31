import assert from 'node:assert/strict'
import { test } from 'node:test'

import { aiChatReadyMessage } from '../utils/aiChatReadyMessage'

// Value: protects=a learner on VS Code's default settings, whose new chat opens in the Copilot harness: the message no longer sends them to a Local session or to settings that VS Code dropped; fails_when=the message calls the default chat unable to reach Codebook, or names no way out when no tool is connected
test('after setup in VS Code the learner is told that a new chat on default settings reaches Codebook, and what to run when no tool is connected', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('vscode')
  // Assert
  assert.equal(
    message,
    'Codebook AI chat is ready for this workspace. Open a new chat and choose /codebook; the default Copilot harness and a Local session both reach Codebook. If the agent says that no Codebook tool is connected, run Codebook: Start Agent Server, then send your message again.',
  )
})

// Value: protects=Cursor's setup message keeps naming where Codebook is registered in Cursor; fails_when=the VS Code wording replaces it; why_new=the two messages now come from one utility; seam=none
test('after setup in Cursor the learner is told to check Customize > MCPs before using /codebook', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('cursor')
  // Assert
  assert.equal(
    message,
    'Codebook skill and workspace setup saved. Check Cursor Customize > MCPs for Codebook before using /codebook; if absent, close and reopen this work window.',
  )
})

// Value: protects=a Devin Desktop learner is told that the window must reload before Devin Local loads Codebook's MCP server, and which slash name the skill has there; fails_when=the VS Code or Cursor wording is shown, so the learner looks for /codebook or a Copilot setting and finds no Codebook tool until some later reload; why_new=Devin Desktop setup (Cycle 0143); seam=none
test('after setup in Devin Desktop the learner is told to reload the window and type /devin:codebook in a Local session', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('devin')
  // Assert
  assert.equal(
    message,
    "Codebook skill and MCP server saved for Devin Local. Reload this window so Devin Local loads Codebook's MCP server, then type /devin:codebook in a Local session.",
  )
})

// Value: protects=a Devin Desktop learner whose codebook entry is turned off in Devin's Customize is sent there instead of being promised that a reload loads the server; fails_when=the notice says the reload loads Codebook's MCP server although the entry stays disabled, so the learner reloads and finds no Codebook tool; why_new=review finding M6 (Cycle 0143 /ship cycle 3 final range, disabled entry); seam=none
test('after setup in Devin Desktop with the entry turned off the learner is told to turn it on in Customize before the reload', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('devin', { devinEntryDisabled: true })
  // Assert
  assert.equal(
    message,
    "Codebook skill and MCP server saved for Devin Local, but the codebook server is turned off in Devin's Customize. Turn it on there, reload this window, then type /devin:codebook in a Local session.",
  )
})

// Value: protects=a Claude Code learner is told to start a new Claude Code chat (an open chat keeps the server list it started with) and which slash name the skill has; fails_when=the VS Code Local-session wording replaces it, or the message promises tools in an already open chat
test('after setup for the Claude Code extension the learner is told to start a new chat and type /codebook', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('claude')
  // Assert
  assert.equal(
    message,
    'Codebook skill and MCP server saved for the Claude Code extension. Start a new Claude Code chat in this window, then type /codebook. A chat that was already open does not load the new server.',
  )
})

// Value: protects=an Antigravity learner reading what Set Up AI Chat wrote (the skill folder and the entry it found, by name), that the Agent panel loads a new MCP server only when a window loads, and what to type there; never a Copilot or Local-session sentence (Issue 412); fails_when=the VS Code Local-session wording, Cursor's Customize wording or a promise of tools in the already open window replaces it; no_claim=that the Agent panel then lists /codebook (the native check reads the panel)
test('after setup in Antigravity the learner is told what was written, to reload the window, and to type /codebook in the Agent panel', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('antigravity')
  // Assert
  assert.equal(
    message,
    'Codebook placed its skill in ~/.gemini/config/skills/codebook and found its codebook entry in ~/.gemini/config/mcp_config.json. Antigravity loads a new MCP server only when a window loads, so reload this window, then open the Agent panel and type /codebook with your question.',
  )
})

// Value: protects=a Codex learner is told to start a new Codex chat, how the skill is called there ($codebook, since /codebook is no command of Codex) and which file got the server; fails_when=the message names /codebook, promises the server to a chat that was already open, or hides the file when CODEX_HOME moved it
test('after setup for the Codex extension the learner is told to start a new chat, to type $codebook, and where the server stands', () => {
  // Arrange / Act
  const message = aiChatReadyMessage('codex', {
    codexConfigPath: '/data/codex/config.toml',
  })
  // Assert
  assert.equal(
    message,
    'Codebook skill and MCP server saved for the Codex extension. Start a new Codex chat in this window, then type $codebook with your question. A chat that was already open may not find the new server. The server stands in /data/codex/config.toml.',
  )
})
