import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CLAUDE_VIEW_FOCUS_COMMAND, LLM_WIKI_ROW_ACTIONS } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { createWikiChatChoice } from '../utils/createWikiChatChoice'
import type { WikiFreshness } from '../utils/inspectDeepWikiFreshness'
import { thrownMessage } from '../utils/thrownMessage'

import { ID_OF_NO_PROCESS } from './utils/idOfNoProcess'
import {
  exists,
  openProjectWithoutWiki,
  publishGeneratedWiki,
} from './utils/openProjectWithoutWiki'
import { removeTestFolder } from './utils/removeTestFolder'
import { openWikiUpdateWindow } from './utils/wikiUpdateWindow'

const FAST = {
  WIKI_UPDATE_WATCH_POLL_MS: 10,
  WIKI_UPDATE_UNREADABLE_MANIFEST_GRACE_MS: 50,
  WIKI_CHAT_SESSION_START_TIMEOUT_MS: 500,
  LLM_WIKI_REFRESH_DEBOUNCE_MS: 20,
} as const

/** A published Wiki that matches its sources. */
const CURRENT: WikiFreshness = {
  status: 'current',
  changedPaths: [],
  addedPaths: [],
}

const GENERATE_COMMAND = 'codebook.generateDeepWiki'
const CANCEL_COMMAND = 'codebook.cancelWikiRun'
const CLAUDE_COMMAND = 'claude-vscode.sidebar.open'

/** Opens a VS Code window on a project without a Wiki, with the Claude Code extension set up for Codebook beside Copilot Chat. */
const openVsCodeWithBothChats = async (
  context: TestContext,
  options: NonNullable<Parameters<typeof openProjectWithoutWiki>[0]> = {},
) => {
  const project = await openProjectWithoutWiki({
    claude: { version: '2.1.352' },
    editorModels: [{ id: 'auto', name: 'Auto' }],
    ...options,
    constants: { ...FAST, ...options.constants },
  })
  context.after(() => project.close())
  return project
}

// Value: protects=a learner who uses the Claude Code extension: Generate LLM Wiki reaches the chat they choose, once asked, and the choice stays; fails_when=the request goes to Copilot Chat, the question comes back at the next run, the confirmation names Copilot, the draft is said to be sent, or the watch misses the publish
test('Generate LLM Wiki asks once which chat writes it, fills Claude Code’s prompt box, and reports the Wiki that Claude Code then publishes', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    answerWikiChatQuestion: 'Claude Code',
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () =>
      project.llmWiki.message() ===
      'Codebook placed the request in Claude Code — press Enter there if it is still a draft. Stop watching ends Codebook’s watch, not Claude Code.',
    'the watch of Claude Code',
    6_000,
  )
  const row = project.llmWiki.rows().find(({ id }) => id === 'run')
  const marker = JSON.parse(await readFile(project.markerPath, 'utf8'))
  project.setFreshness(CURRENT)
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await waitUntil(
    () =>
      project.notices.includes('LLM Wiki generated in .codebook/wiki.') &&
      !project.llmWiki.message(),
    'the generated Wiki',
    6_000,
  )
  // Assert
  assert.deepEqual(project.questions, ['Which chat writes the LLM Wiki?'])
  assert.deepEqual(project.writtenSettings, ['user: wikiChat=claude-code'])
  assert.match(
    project.confirmationDetails[0] ?? '',
    /Codebook opens a new Claude Code session in the side bar and prefills the generate request for this project \(your other sessions stay in the session history\)\. Press Enter in Claude Code to start it\. Keep Claude Code open: it asks you to approve its commands and uses your Claude plan\./,
  )
  assert.deepEqual(project.skillCalls, ['ensure-claude'])
  assert.deepEqual(
    project.chatRequests.map(({ name, query }) => ({
      name,
      start: query.slice(0, 41),
    })),
    [
      {
        name: 'claude-vscode.sidebar.open',
        start: '/codebook Generate the LLM Wiki for this ',
      },
    ],
  )
  assert.equal(
    project.executedCommands.some((command) =>
      command.startsWith('workbench.action.chat'),
    ),
    false,
  )
  assert.equal(row?.description, 'Ready in Claude Code · 0 min of 55')
  // An earlier Codebook knows only `vscode` and `cursor`, and still honors the run.
  assert.deepEqual(
    { host: marker.host, editorHost: marker.editorHost },
    { host: 'vscode', editorHost: 'claude' },
  )
})

// Value: protects=the reader page's Update LLM Wiki for a learner who chose Claude Code earlier; fails_when=the page's button still goes to Copilot Chat, asks again, or its confirmation names another chat than the one that gets the draft
test('Update LLM Wiki on the reader page goes to the chat kept in codebook.wikiChat, without a question', async (context) => {
  // Arrange
  const projectDirectory = await mkdtemp(join(tmpdir(), 'codebook-claude-'))
  const projectRoot = await realpath(projectDirectory)
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  await publishGeneratedWiki(outputDirectory, projectRoot)
  const window = await openWikiUpdateWindow({
    projectRoot,
    claude: { version: '2.1.352' },
    editorModels: [{ id: 'auto', name: 'Auto' }],
    wikiChat: 'claude-code',
    constants: FAST,
  })
  context.after(async () => {
    await window.close()
    await removeTestFolder(projectDirectory)
  })
  // Act
  await window.clickUpdate()
  await waitUntil(
    () => window.chatRequests.length === 1,
    'the draft in Claude Code',
    6_000,
  )
  const whileWaiting = window.status()
  window.setFreshness(CURRENT)
  await publishGeneratedWiki(
    outputDirectory,
    projectRoot,
    projectRoot,
    '2936e41913729663cc99081e3224db89bb2d8e56',
  )
  await waitUntil(
    () => window.status().state === 'succeeded',
    'the update that Claude Code published',
    6_000,
  )
  // Assert
  assert.deepEqual(window.questions, [])
  assert.match(
    window.confirmationDetails[0] ?? '',
    /prefills the update request for this project .* Press Enter in Claude Code to start it\.$/,
  )
  assert.equal(window.chatRequests[0]?.name, 'claude-vscode.sidebar.open')
  assert.match(
    window.chatRequests[0]?.query ?? '',
    /^\/codebook Update LLM Wiki for this opened repository\./,
  )
  assert.equal(
    whileWaiting.state === 'running' ? whileWaiting.host : undefined,
    'claude',
  )
})

// Value: protects=a learner who closes the question which chat writes the Wiki: nothing starts and nothing is remembered; fails_when=a dismissal counts as Copilot Chat, claims the marker or shows the confirmation
test('closing the question which chat writes the LLM Wiki starts nothing', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context)
  // Act
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.deepEqual(
    {
      questions: project.questions.length,
      confirmations: project.confirmations,
      chatRequests: project.chatRequests,
      writtenSettings: project.writtenSettings,
      hasMarker: await exists(project.markerPath),
    },
    {
      questions: 1,
      confirmations: [],
      chatRequests: [],
      writtenSettings: [],
      hasMarker: false,
    },
  )
})

// Value: protects=VS Code learners without a Claude Code setup: no new question, Copilot Chat as before; fails_when=the question also comes where only one chat can take the request
test('Generate LLM Wiki goes to Copilot Chat without a question while Claude Code is not set up for Codebook', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    claude: { version: '2.1.352', isSkillInstalled: false },
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.deepEqual(project.questions, [])
  assert.equal(project.chatRequests[0]?.name, 'workbench.action.chat.open')
})

// Value: protects=a learner without Copilot: both the generation and the reader's question reach Claude Code with no question about a chat that cannot answer, and the page claims no answer; fails_when=the question box opens VS Code's own chat, sends the question itself, or says it was answered
test('in an editor without a model, Generate LLM Wiki and a question on the Wiki page go to Claude Code without asking which chat', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, { editorModels: [] })
  project.setFreshness(CURRENT)
  await project.runCommand(GENERATE_COMMAND)
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await waitUntil(
    () => project.notices.includes('LLM Wiki generated in .codebook/wiki.'),
    'the generated Wiki',
    6_000,
  )
  await project.runCommand('codebook.openDeepWiki')
  // Act
  const answer = await project.askReaderQuestion('Where is the total computed?')
  // Assert
  assert.deepEqual(project.questions, [])
  assert.deepEqual(answer, {
    handoff:
      'Your question is ready in Claude Code. Press Enter there. The answer appears in that chat, not on this page.',
  })
  assert.deepEqual(
    project.chatRequests.map(({ name }) => name),
    [CLAUDE_COMMAND, CLAUDE_COMMAND],
  )
  assert.match(
    project.chatRequests[1]?.query ?? '',
    /^\/codebook Answer this repository question .* Question: "Where is the total computed\?"$/,
  )
})

// Value: protects=a learner whose Claude Code extension is too old to take a prompt: its side bar would open empty while Codebook waits 55 minutes; fails_when=the run starts anyway, or goes to Copilot Chat although the learner chose Claude Code
test('with Claude Code chosen but too old to be filled, Generate LLM Wiki starts nothing and names the version and both ways out', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    claude: { version: '2.1.329' },
    wikiChat: 'claude-code',
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.deepEqual(project.errors, [
    'Codebook did not start the LLM Wiki generation: Codebook can fill the prompt box of the Claude Code extension from its version 2.1.330 on, and this window has 2.1.329. Update that extension, or set codebook.wikiChat to copilot.',
  ])
  assert.deepEqual(project.chatRequests, [])
  assert.equal(await exists(project.markerPath), false)
})

// Value: protects=a learner who stops the watch while the draft still waits in Claude Code: a late Enter can still publish, so the next press is held back and Open Chat shows Claude Code, not Copilot Chat; fails_when=the sentences name the VS Code chat, no reservation stays, or Open Chat opens the wrong chat
test('after Stop watching, the LLM Wiki view waits for Claude Code, says how to stop it there, and Open Chat shows Claude Code', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    wikiChat: 'claude-code',
    missingEditorCommands: [CLAUDE_VIEW_FOCUS_COMMAND],
  })
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () =>
      project.llmWiki.message() ===
      'Codebook placed the request in Claude Code — press Enter there if it is still a draft. Stop watching ends Codebook’s watch, not Claude Code.',
    'the watch of Claude Code',
    6_000,
  )
  // Act
  await project.runCommand(CANCEL_COMMAND)
  await waitUntil(
    () => project.llmWiki.rows().some(({ id }) => id === 'reservation'),
    'the reservation row',
    6_000,
  )
  const row = project.llmWiki.rows().find(({ id }) => id === 'reservation')
  await project.runCommand(
    LLM_WIKI_ROW_ACTIONS['open-chat'].command,
    'reservation',
  )
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.equal(row?.label, 'Waiting for Claude Code')
  assert.match(
    row?.tooltip ?? '',
    /in VS Code\. Open Chat focuses Claude Code; stop or clear the session there if you do not want it to publish\./,
  )
  assert.equal(project.executedCommands.at(-1), CLAUDE_VIEW_FOCUS_COMMAND)
  assert.equal(
    project.notices.includes(
      'Codebook could not open Claude Code automatically. Open it from its icon to check the prepared LLM Wiki request.',
    ),
    true,
  )
  assert.equal(
    project.notices.some((notice) =>
      notice.includes(
        'Claude Code may still publish if the request is running or sent later;',
      ),
    ),
    true,
  )
  assert.match(
    project.errors[0] ?? '',
    /Claude Code this window asked at .* Clear any unsent draft in Claude Code or stop the running session there, then choose Generate anyway in the editor’s notification\./,
  )
})

// Value: protects=a learner whose settings.json cannot be written: the answer still starts the run, and the window does not ask at every press; fails_when=the failed write ends the start, or the same window asks again
test('an answer that cannot be written to the settings still starts the run, and the same window does not ask again', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    answerWikiChatQuestion: 'Claude Code',
    refuseSettingWrite: true,
    declineConfirmation: true,
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.equal(project.questions.length, 1)
  assert.equal(project.confirmations.length, 2)
  assert.match(project.confirmationDetails[1] ?? '', /Claude Code/)
})

// Value: protects=a learner who edited Codebook's skill for Claude Code: the run would follow other instructions than Codebook's; fails_when=the draft is placed although the skill was refused, or the marker stays and holds back the next press
test('a Claude Code skill that Codebook refuses to use ends the generation before anything is placed', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    claude: {
      version: '2.1.352',
      readySkill: async () => {
        throw new Error('The Codebook skill for Claude Code was edited.')
      },
    },
    wikiChat: 'claude-code',
  })
  // Act
  const refusal = await project.runCommand(GENERATE_COMMAND).then(
    () => 'started',
    (error: unknown) => thrownMessage(error),
  )
  await waitUntil(
    async () => !(await exists(project.markerPath)),
    'the removal of the marker',
    6_000,
  )
  // Assert
  assert.equal(refusal, 'The Codebook skill for Claude Code was edited.')
  assert.deepEqual(project.chatRequests, [])
})

/** Opens a VS Code window with the reader on a published Wiki whose sources changed, with the Claude Code extension set up for Codebook. */
const openPublishedWikiWithClaude = async (
  context: TestContext,
  options: Partial<Parameters<typeof openWikiUpdateWindow>[0]> = {},
) => {
  const projectDirectory = await mkdtemp(join(tmpdir(), 'codebook-claude-'))
  const projectRoot = await realpath(projectDirectory)
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  await publishGeneratedWiki(outputDirectory, projectRoot)
  const window = await openWikiUpdateWindow({
    claude: { version: '2.1.352' },
    editorModels: [{ id: 'auto', name: 'Auto' }],
    ...options,
    constants: { ...FAST, ...options.constants },
    projectRoot,
  })
  context.after(async () => {
    await window.close()
    await removeTestFolder(projectDirectory)
  })
  return {
    ...window,
    outputDirectory,
    markerPath: `${outputDirectory}.update-run.json`,
  }
}

// Value: protects=a learner whose confirmation named Claude Code: Update anyway keeps to that chat and never sends the request to Copilot Chat on its own; fails_when=the retry chooses the chat again, so a Claude Code extension that was turned off in between turns the draft into a request that Copilot Chat starts at once
test('Update anyway after a refusal that named Claude Code never goes to Copilot Chat, also when Claude Code was turned off in between', async (context) => {
  // Arrange
  let pressUpdateAnyway = (): void => {}
  const window = await openPublishedWikiWithClaude(context, {
    editorModels: [],
    chooseAction: (_message, actions) =>
      actions.includes('Update anyway')
        ? new Promise((resolve) => {
            pressUpdateAnyway = (): void => resolve('Update anyway')
          })
        : undefined,
  })
  await window.clickUpdate()
  await waitUntil(
    () => window.chatRequests.length === 1,
    'the draft in Claude Code',
    6_000,
  )
  await window.runCommand(CANCEL_COMMAND)
  await waitUntil(
    () => window.status().state === 'cancelled',
    'the stopped watch',
    6_000,
  )
  await window.clickUpdate()
  await waitUntil(
    () =>
      window.offeredActions.some(({ actions }) =>
        actions.includes('Update anyway'),
      ),
    'the offer to update anyway',
    6_000,
  )
  // Act
  window.turnClaudeCodeOff()
  pressUpdateAnyway()
  await waitUntil(
    () => window.errors.some((error) => error.includes('is turned off')),
    'the refusal',
    6_000,
  )
  // Assert
  assert.match(
    window.errors.at(-1) ?? '',
    /: Codebook sends LLM Wiki requests to Claude Code, but the Claude Code extension is not installed or is turned off in this window\. Install it, or set codebook\.wikiChat to copilot\./,
  )
  assert.deepEqual(
    window.chatRequests.map(({ name }) => name),
    [CLAUDE_COMMAND],
  )
})

// Value: protects=a learner who presses Generate anyway: the request goes to the chat the refused start had, whatever the settings say by then; fails_when=the retry reads codebook.wikiChat again and starts Copilot Chat at once
test('Generate anyway sends the request to the chat of the refused generation, not to one set since', async (context) => {
  // Arrange
  let pressGenerateAnyway = (): void => {}
  const project = await openVsCodeWithBothChats(context, {
    wikiChat: 'claude-code',
    chooseAction: (_message, actions) =>
      actions.includes('Generate anyway')
        ? new Promise((resolve) => {
            pressGenerateAnyway = (): void => resolve('Generate anyway')
          })
        : undefined,
  })
  await project.runCommand(GENERATE_COMMAND)
  await project.runCommand(CANCEL_COMMAND)
  await waitUntil(
    () => project.llmWiki.rows().some(({ id }) => id === 'reservation'),
    'the reservation row',
    6_000,
  )
  await project.runCommand(GENERATE_COMMAND)
  // Act
  project.setWikiChat('copilot')
  pressGenerateAnyway()
  await waitUntil(
    () => project.chatRequests.length === 2,
    'the second request',
    6_000,
  )
  // Assert
  assert.deepEqual(
    project.chatRequests.map(({ name }) => name),
    [CLAUDE_COMMAND, CLAUDE_COMMAND],
  )
})

// Value: protects=a learner whose Copilot chat may still publish after a retry in Claude Code failed: every window keeps waiting for Copilot Chat; fails_when=the marker or the view then name Claude Code, which never got a request, so the learner stops the wrong chat
test('a Claude Code retry that fails before its draft leaves the wait for the stopped Copilot chat as it was', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    claude: {
      version: '2.1.352',
      readySkill: async () => {
        throw new Error('The Codebook skill for Claude Code was edited.')
      },
    },
    wikiChat: 'copilot',
    chooseAction: (_message, actions) =>
      actions.includes('Generate anyway') ? 'Generate anyway' : undefined,
  })
  await project.runCommand(GENERATE_COMMAND)
  await project.runCommand(CANCEL_COMMAND)
  await waitUntil(
    () => project.llmWiki.rows().some(({ id }) => id === 'reservation'),
    'the reservation row',
    6_000,
  )
  const before = JSON.parse(await readFile(project.markerPath, 'utf8'))
  // Act
  project.setWikiChat('claude-code')
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.errors.some((error) => error.includes('was edited')),
    'the refusal of the skill',
    6_000,
  )
  await waitUntil(
    async () =>
      'watchEndedAtMs' in
      JSON.parse(await readFile(project.markerPath, 'utf8')),
    'the reservation written back',
    6_000,
  )
  await project.llmWiki.whenIdle()
  const after = JSON.parse(await readFile(project.markerPath, 'utf8'))
  // Assert
  assert.deepEqual(
    [before, after].map(({ host, editorHost }) => ({ host, editorHost })),
    [
      { host: 'vscode', editorHost: undefined },
      { host: 'vscode', editorHost: undefined },
    ],
  )
  assert.equal(after.watchEndedAtMs, before.watchEndedAtMs)
  assert.equal(
    project.llmWiki.rows().find(({ id }) => id === 'reservation')?.label,
    'Waiting for chat',
  )
  assert.deepEqual(
    project.chatRequests.map(({ name }) => name),
    ['workbench.action.chat.open'],
  )
})

// Value: protects=a Wiki that Claude Code still writes after its window crashed (it goes on after a reload): a second window starts no second run on the same folder; fails_when=the marker of the crashed window counts as nobody's at once, or holds the Wiki for longer than a generation lasts
test('a generation in Claude Code whose window crashed holds back other windows for the 55 minutes it may last, and no longer', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    wikiChat: 'claude-code',
  })
  await mkdir(dirname(project.markerPath), { recursive: true })
  const leaveCrashedRun = (minutesAgo: number): Promise<void> =>
    writeFile(
      project.markerPath,
      JSON.stringify({
        pid: ID_OF_NO_PROCESS,
        windowId: 'crashed-window',
        host: 'vscode',
        editorHost: 'claude',
        startedAtMs: Date.now() - minutesAgo * 60_000,
        runKind: 'generate',
      }),
    )
  // Act
  await leaveCrashedRun(54)
  await project.runCommand(GENERATE_COMMAND)
  const refusal = project.errors.at(-1) ?? ''
  const requestsWhileHeld = project.chatRequests.length
  await leaveCrashedRun(56)
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.match(
    refusal,
    /^Codebook did not start the LLM Wiki generation: Another editor window is generating this Wiki/,
  )
  assert.equal(requestsWhileHeld, 0)
  assert.equal(project.chatRequests.length, 1)
})

// Value: protects=a learner who presses Open Chat on the row of another window's stopped watch: the chat that row names opens, whatever chat this window used last; fails_when=Open Chat follows this window's latest run, so the learner looks for the session in the wrong chat and it goes on publishing
test('Open Chat shows the chat that the LLM Wiki view names, also when another window stopped watching it', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context)
  await mkdir(dirname(project.markerPath), { recursive: true })
  const openChatOfWatchStoppedElsewhere = async (
    editorHost: string | undefined,
    label: string,
  ): Promise<string | undefined> => {
    await writeFile(
      project.markerPath,
      JSON.stringify({
        pid: ID_OF_NO_PROCESS,
        windowId: 'another-window',
        host: 'vscode',
        editorHost,
        startedAtMs: Date.now() - 60_000,
        watchEndedAtMs: Date.now() - 30_000,
        runKind: 'generate',
      }),
    )
    await project.runCommand('codebook.refreshLlmWiki')
    await waitUntil(
      () => project.llmWiki.rows().some((row) => row.label === label),
      `the row ${label}`,
      6_000,
    )
    await project.runCommand(
      LLM_WIKI_ROW_ACTIONS['open-chat'].command,
      'reservation',
    )
    return project.executedCommands.at(-1)
  }
  // Act
  const forClaude = await openChatOfWatchStoppedElsewhere(
    'claude',
    'Waiting for Claude Code',
  )
  const forCopilot = await openChatOfWatchStoppedElsewhere(
    undefined,
    'Waiting for chat',
  )
  // Assert
  assert.deepEqual(
    { forClaude, forCopilot },
    {
      forClaude: 'claudeVSCodeSidebarSecondary.focus',
      forCopilot: 'workbench.action.chat.open',
    },
  )
})

// Value: protects=a question on the Wiki page of a learner without Copilot: it goes to Claude Code even when a model appears a moment later, with no question about a chat; fails_when=the models are listed twice, the editor asks which chat to use, and closing that question opens Copilot Chat anyway
test('a question on the Wiki page looks for editor models once and never asks which chat takes it', async (context) => {
  // Arrange
  let listings = 0
  const window = await openPublishedWikiWithClaude(context, {
    editorModels: async () => {
      listings += 1
      return listings === 1 ? [] : [{ id: 'auto', name: 'Auto' }]
    },
  })
  // Act
  await window.askReaderQuestion('Where is the total computed?')
  // Assert
  assert.deepEqual(
    {
      listings,
      questions: window.questions,
      chats: window.chatRequests.map(({ name }) => name),
    },
    { listings: 1, questions: [], chats: ['claude-vscode.sidebar.open'] },
  )
})

// Value: protects=a learner who closes the Wiki page right after asking: no chat takes over the editor for a question nobody waits for; fails_when=the last look before Copilot Chat opens misses that the page was closed
test('a question whose page was closed while Codebook looked for the chat opens no chat', async (context) => {
  // Arrange
  const page = new AbortController()
  let isQuestionPastItsModels = false
  const window = await openPublishedWikiWithClaude(context, {
    wikiChat: 'copilot',
    editorModels: async () => {
      isQuestionPastItsModels = true
      return []
    },
    onRealpath: (path, realRealpath) => {
      if (isQuestionPastItsModels) page.abort(new Error('The page was closed.'))
      return realRealpath(path)
    },
  })
  // Act
  const outcome = await window
    .askReaderQuestion('Where is the total computed?', page.signal)
    .then(
      () => 'opened',
      (error: unknown) => thrownMessage(error),
    )
  // Assert
  assert.equal(outcome, 'The page was closed.')
  assert.equal(
    window.executedCommands.includes('workbench.action.chat.open'),
    false,
  )
})

// Bug: a question goes on for fifteen seconds after its page went, and in that time it opened a chat of the editor.
for (const wikiChat of ['copilot', 'claude-code'] as const)
  test(`a question whose page went a moment ago opens no chat when ${wikiChat} would take it, though the question itself still runs`, async (context) => {
    // Arrange
    const window = await openPublishedWikiWithClaude(context, {
      wikiChat,
      editorModels: async () => [],
    })

    // Act
    const outcome = await window
      .askReaderQuestion(
        'Where is the total computed?',
        undefined,
        async () => false,
      )
      .then(
        () => 'opened',
        (error: unknown) => thrownMessage(error),
      )

    // Assert
    assert.equal(
      outcome,
      'The page of this question was closed, so no chat was opened for it. Ask again on the page.',
    )
    assert.deepEqual(window.chatRequests, [])
    assert.equal(
      window.executedCommands.includes('workbench.action.chat.open'),
      false,
    )
  })

// Bug: the look for the page of a question takes up to a second, and a folder opened in that time got the question of the repository before in its chat.
for (const { wikiChat, lastLook } of [
  { wikiChat: 'copilot', lastLook: 1 },
  // The page is looked for before the skill is readied, and again before the chat opens.
  { wikiChat: 'claude-code', lastLook: 2 },
] as const)
  test(`a question opens no chat when another folder is opened while Codebook looks for its page and ${wikiChat} would take it`, async (context) => {
    // Arrange
    const otherFolder = await mkdtemp(join(tmpdir(), 'codebook-other-'))
    context.after(() => removeTestFolder(otherFolder))
    const window = await openPublishedWikiWithClaude(context, {
      wikiChat,
      editorModels: async () => [],
    })
    let looks = 0

    // Act
    const outcome = await window
      .askReaderQuestion(
        'Where is the total computed?',
        undefined,
        async () => {
          looks += 1
          if (looks === lastLook) window.changeWorkspaceFolders(otherFolder)
          return true
        },
      )
      .then(
        () => 'opened',
        (error: unknown) => thrownMessage(error),
      )

    // Assert
    assert.equal(looks, lastLook)
    assert.equal(outcome, 'The opened repository changed. Reopen its Wiki.')
    assert.deepEqual(window.chatRequests, [])
    assert.equal(
      window.executedCommands.includes('workbench.action.chat.open'),
      false,
    )
  })

// Value: protects=a learner whose project asks for the chat in its workspace settings: the answer is kept there, and the choice for every other project stays; fails_when=the answer replaces the user setting, and the workspace asks again at the next press because its own value still wins
test('an answer to a workspace that asks for the chat is kept in that workspace, so it asks once and other projects keep their chat', async (context) => {
  // Arrange
  const project = await openVsCodeWithBothChats(context, {
    wikiChat: 'copilot',
    workspaceWikiChat: 'ask',
    answerWikiChatQuestion: 'Claude Code',
    declineConfirmation: true,
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.deepEqual(project.writtenSettings, ['workspace: wikiChat=claude-code'])
  assert.equal(project.questions.length, 1)
  assert.match(project.confirmationDetails[1] ?? '', /Claude Code/)
})

// Value: protects=a learner who has only the Claude Code extension and whose Codebook server never started: their first Wiki, its update and a question all reach Claude Code with the skill placed first; fails_when=the request is refused until Set Up AI Chat ran, goes to a Copilot Chat that cannot answer, or is placed without the skill it names
test('without a model and before any setup, a generation, an update and a question place the skill and go to Claude Code', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithClaude(context, {
    claude: { version: '2.1.352', isSkillInstalled: false },
    editorModels: [],
  })
  const project = await openVsCodeWithBothChats(context, {
    claude: { version: '2.1.352', isSkillInstalled: false },
    editorModels: [],
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await window.askReaderQuestion('Where is the total computed?')
  await window.clickUpdate()
  // Assert
  assert.deepEqual(
    { generation: project.skillCalls, page: window.skillCalls },
    {
      generation: ['ensure-claude'],
      page: ['ensure-claude', 'ensure-claude'],
    },
  )
  assert.deepEqual(
    [...project.chatRequests, ...window.chatRequests].map(({ name }) => name),
    [CLAUDE_COMMAND, CLAUDE_COMMAND, CLAUDE_COMMAND],
  )
})

/** Starts a generation for Claude Code whose skill step waits until {@link finishSkillStep} runs. */
const generateWithWaitingSkillStep = async (
  context: TestContext,
  constants = {},
) => {
  let finishSkillStep = (): void => {}
  const project = await openVsCodeWithBothChats(context, {
    wikiChat: 'claude-code',
    constants,
    claude: {
      version: '2.1.352',
      readySkill: () =>
        new Promise((resolve) => {
          finishSkillStep = resolve
        }),
    },
  })
  const generation = project
    .runCommand(GENERATE_COMMAND)
    .then(() => 'ended', thrownMessage)
  await waitUntil(
    () => project.skillCalls.includes('ensure-claude'),
    'the skill step',
    6_000,
  )
  return { project, generation, finishSkillStep: (): void => finishSkillStep() }
}

// Value: protects=a learner who removes the Claude Code setup while a generation still readies the skill: the step ends first, the skill goes, and no request that names it appears in Claude Code; fails_when=the draft is placed after the removal, or the skill is installed again behind the learner's back
test('the removal of the Claude Code setup ends a skill step that runs, then removes, and nothing is placed in Claude Code', async (context) => {
  // Arrange
  const { project, generation, finishSkillStep } =
    await generateWithWaitingSkillStep(context)
  // Act
  const removal = project.runCommand('codebook.removeManagedClaudeSetup')
  finishSkillStep()
  await removal
  // Assert
  assert.match(
    await generation,
    /^The LLM Wiki generation was cancelled at .+ while Codebook readied the Claude Code skill; no agent was started\./,
  )
  assert.deepEqual(project.skillCalls, ['ensure-claude', 'remove-claude'])
  assert.deepEqual(project.chatRequests, [])
})

// Value: protects=a learner whose removal meets a skill step that never answers: they hear what to do, and later Wiki requests are not refused for good; fails_when=the removal waits without an end behind the step, or removes the skill while the step can still write it again
test('the removal of the Claude Code setup leaves everything in place when a skill step does not end, and says how to go on', async (context) => {
  // Arrange
  const { project, generation, finishSkillStep } =
    await generateWithWaitingSkillStep(context, {
      WIKI_CURSOR_TERMINATION_GRACE_MS: 60,
    })
  // Act
  await project.runCommand('codebook.removeManagedClaudeSetup')
  // Assert
  assert.deepEqual(project.skillCalls, ['ensure-claude'])
  assert.equal(
    project.warnings.includes(
      'Codebook did not remove its Claude Code setup: a Claude Code skill step of this window is still running and could write the skill again. Reload the window (Developer: Reload Window) to end it, then run Codebook: Remove Managed Claude Code Setup again.',
    ),
    true,
  )
  finishSkillStep()
  await generation
})

// Value: protects=a learner who removes the Claude Code setup while the editor still lists its models for a question of the reader page: the removal holds; fails_when=the removals are counted only after that wait, so the question takes this one for an older removal and installs the skill again
test('a question that meets the removal of the Claude Code skill while the editor lists its models does not install the skill again', async (context) => {
  // Arrange
  let removeSetup = async (): Promise<void> => {}
  const window = await openPublishedWikiWithClaude(context, {
    wikiChat: 'claude-code',
    editorModels: async () => {
      await removeSetup()
      return []
    },
  })
  removeSetup = (): Promise<void> =>
    window.runCommand('codebook.removeManagedClaudeSetup')
  // Act
  const outcome = await window
    .askReaderQuestion('Where is the total computed?')
    .then(
      () => 'opened',
      (error: unknown) => thrownMessage(error),
    )
  // Assert
  assert.deepEqual(window.skillCalls, ['remove-claude'])
  assert.deepEqual(window.chatRequests, [])
  assert.match(outcome, /Codebook is removing the managed Claude Code skill/)
})

// Value: protects=a learner on Windows, where Codebook places no skill for Claude Code: their question goes to Copilot Chat, and a chosen Claude Code is refused with the way back; fails_when=the request is sent on to a skill step that can only fail after the confirmation
test('on Windows a question without a model goes to Copilot Chat, and a chosen Claude Code is refused with the setting to change', () => {
  // Arrange
  const choice = createWikiChatChoice({
    editor: {
      workspace: { getConfiguration: () => ({ get: () => 'ask' }) },
    } as unknown as Parameters<typeof createWikiChatChoice>[0]['editor'],
    platform: 'win32',
    readClaudeVersion: () => '2.1.352',
    isClaudeSkillInstalled: async () => false,
  })
  // Act
  const chat = choice.chooseWithoutModel()
  const refusal = choice.claudeRefusal()
  // Assert
  assert.equal(chat, 'copilot')
  assert.equal(
    refusal,
    'Codebook uses the Claude Code extension on macOS and Linux only in this version. Set codebook.wikiChat to copilot.',
  )
})
