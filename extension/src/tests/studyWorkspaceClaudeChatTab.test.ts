/**
 * The Claude Code extension's chat in VS Code 1.149.0 (Cycle 0160, Issue 402, Task 5).
 *
 * The extension opens its chat in the secondary side bar by default (`claudeCode.preferredLocation: panel`), which adds no editor group: the first `codebook_presentation` of such a window is confirmed. A learner who moves the chat into an editor tab gets a fourth editor group, and the Study refuses it with its fixed sentence about more than three editor groups. The take `vscode-claude-tab-first-presentation-chat-open-vscode-1.149.0.jsonl` (sanitized, recorded in the QA VM) records the start layout of the second case (four editor groups, the Claude webview `mainThreadWebview-claudeVSCodePanel` as a tab in a group of its own) and the panes that open during the first presentation. It does not record the refusal sentence: that was observed natively (cycle Issue 402, E1 Q4), and the refusal test below builds the take's start layout and asserts the sentence.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

import { workspaceHarness } from './studyWorkspaceHarness'
import { parseHostTrace } from './utils/hostTraceReplay'

/** The fixed sentence the Study refuses a fourth editor group with. */
const FOUR_GROUPS_SENTENCE =
  'More than three editor groups are open. Keep your tabs and consolidate groups, or use Focus application/source/explanation.'

/** The view type the Claude Code extension's chat tab reports in VS Code 1.149.0, without the `mainThreadWebview-` prefix the harness adds. */
const CLAUDE_VIEW_TYPE = 'claudeVSCodePanel'

/**
 * Asks for the Study presentation as the chat's first `codebook_presentation` does.
 * @param harness - The workspace harness, its reader closed.
 * @returns The presentation's answer.
 */
function selectStudyAsTheChat(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
) {
  const state = harness.reader.presentationState()
  return harness.reader.changePresentation(
    {
      presentationId: state.presentationId,
      expectedRevision: state.presentationControlRevision,
      mode: 'study-workspace',
      action: 'select',
    },
    'agent',
  )
}

// Value: protects=the committed take of the Claude Code chat as an editor tab: its start has four editor groups and the Claude webview tab in the last, the shape the tests below build; fails_when=the take is replaced by another or loses the Claude tab, so the refusal test no longer rests on a real recording
test('the Claude chat tab take starts with four editor groups and the Claude Code webview tab in the last', () => {
  // Arrange
  const text = readFileSync(
    join(
      __dirname,
      '..',
      '..',
      'src',
      'tests',
      'fixtures',
      'host-traces',
      'vscode-claude-tab-first-presentation-chat-open-vscode-1.149.0.jsonl',
    ),
    'utf8',
  )
  // Act
  const trace = parseHostTrace(text)
  // The first snapshot is the take's start state, read from the file's own lines.
  const startLine = text
    .split('\n')
    .map((line) => (line.trim() ? JSON.parse(line) : undefined))
    .find((record) => record?.kind === 'tabGroups')
  // Assert
  assert.equal(trace.header.host, 'Visual Studio Code')
  assert.equal(trace.header.hostVersion, '1.149.0')
  const groups: Array<{ tabs: Array<{ input: { viewType?: string } }> }> =
    startLine.data.groups
  assert.equal(groups.length, 4)
  assert.deepEqual(
    groups.flatMap((group) => group.tabs.map((tab) => tab.input.viewType)),
    ['mainThreadWebview-claudeVSCodePanel'],
  )
})

// Value: protects=a learner whose Claude Code chat stays in the side bar (its default): the first presentation arranges the Study in three groups and is confirmed; fails_when=the presentation refuses, or the layout is not confirmed
test("the first presentation beside Claude Code's chat in the side bar is confirmed", async () => {
  // Arrange: VS Code with one editor group; the chat is a view of the secondary side bar and adds no group.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}] })
  harness.modelSideBars({ primary: false, auxiliary: true })
  try {
    // Act
    const selected = await selectStudyAsTheChat(harness)
    // Assert
    assert.equal(selected.layoutConfirmed, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=a learner who moved the Claude Code chat into an editor tab: the fourth editor group makes the presentation refuse with the fixed sentence and the learner reads how to recover; fails_when=the presentation is confirmed over a fourth group, or the sentence differs; no_claim=the window after the refusal: the presentation's own open puts the Application, source and Study panes into the first three groups before the placement counts the groups, and this test asserts none of them
test('the first presentation beside a Claude Code chat tab in a fourth editor group is refused with the four-groups sentence', async () => {
  // Arrange: VS Code with four editor groups; the Claude Code chat is the webview tab of the last one, as in the take.
  const harness = await workspaceHarness(false)
  harness.useNativeLayout({ orientation: 0, groups: [{}, {}, {}, {}] })
  harness.addForeignWebviewTab(CLAUDE_VIEW_TYPE, 'webview', 4)
  try {
    // Act
    const message = await selectStudyAsTheChat(harness).then(
      (answer) => `confirmed:${answer.layoutConfirmed}`,
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, FOUR_GROUPS_SENTENCE)
  } finally {
    await harness.close()
  }
})
