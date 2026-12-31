import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CODEX_VIEW_FOCUS_COMMAND, LLM_WIKI_ROW_ACTIONS } from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { WikiFreshness } from '../utils/inspectDeepWikiFreshness'
import { thrownMessage } from '../utils/thrownMessage'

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
const REMOVE_COMMAND = 'codebook.removeManagedCodexSetup'
/** The view's message while the learner's paste is waited for. */
const WATCHING =
  'Codebook copied the request for Codex — paste it into a new chat there and press Enter if you have not sent it yet. Stop watching ends Codebook’s watch, not Codex.'

/** Opens a VS Code window on a project without a Wiki, with the Codex extension set up for Codebook beside Copilot Chat. */
const openVsCodeWithCodex = async (
  context: TestContext,
  options: NonNullable<Parameters<typeof openProjectWithoutWiki>[0]> = {},
) => {
  const project = await openProjectWithoutWiki({
    codex: {},
    editorModels: [{ id: 'auto', name: 'Auto' }],
    ...options,
    constants: { ...FAST, ...options.constants },
  })
  context.after(() => project.close())
  return project
}

/** Opens a VS Code window with the reader on a published Wiki whose sources changed, with the Codex extension set up for Codebook. */
const openPublishedWikiWithCodex = async (
  context: TestContext,
  options: Partial<Parameters<typeof openWikiUpdateWindow>[0]> = {},
) => {
  const projectDirectory = await mkdtemp(join(tmpdir(), 'codebook-codex-'))
  const projectRoot = await realpath(projectDirectory)
  const outputDirectory = join(projectRoot, '.codebook', 'wiki')
  await publishGeneratedWiki(outputDirectory, projectRoot)
  const window = await openWikiUpdateWindow({
    codex: {},
    ...options,
    constants: { ...FAST, ...options.constants },
    projectRoot,
  })
  context.after(async () => {
    await window.close()
    await removeTestFolder(projectDirectory)
  })
  return { ...window, projectRoot, outputDirectory }
}

/** The commands of the Codex extension that a window ran, in order. */
const codexCommandsOf = (window: { executedCommands: string[] }): string[] =>
  window.executedCommands.filter((command) => command.startsWith('chatgpt.'))

// Value: protects=criterion "Wiki" of Issue 559: a learner who chooses Codex gets the request on the clipboard, a new Codex chat and the words that say so before and after, and the Wiki that Codex then publishes is reported; fails_when=the request names /codebook, the clipboard is replaced without a word before the confirmation, the learner is told to press Enter on a draft that does not exist, or the marker of an older Codebook no longer sees the run
test('Generate LLM Wiki copies the request for Codex, opens a new chat, says to paste it, and reports the Wiki that Codex publishes', async (context) => {
  // Arrange
  const project = await openVsCodeWithCodex(context, {
    answerWikiChatQuestion: 'Codex',
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.llmWiki.message() === WATCHING,
    'the watch of Codex',
    6_000,
  )
  const row = project.llmWiki.rows().find(({ id }) => id === 'run')
  const statusBar = project.visibleStatusBarTexts().length
  const marker = JSON.parse(await readFile(project.markerPath, 'utf8'))
  project.setFreshness(CURRENT)
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await waitUntil(
    () => project.notices.includes('LLM Wiki generated in .codebook/wiki.'),
    'the generated Wiki',
    6_000,
  )
  // Assert
  assert.deepEqual(project.questions, ['Which chat writes the LLM Wiki?'])
  assert.deepEqual(project.writtenSettings, ['user: wikiChat=codex'])
  assert.match(
    project.confirmationDetails[0] ?? '',
    /Codebook copies the generate request for this project to the clipboard, which replaces what is there, and opens Codex\. Paste it into a new chat there \((⌘V|Ctrl\+V)\) and press Enter to start it; your other Codex chats stay in the history\. Keep Codex open in case it asks you to approve a command; it uses the account you signed in to Codex with\./,
  )
  assert.deepEqual(project.skillCalls, ['ensure-codex'])
  assert.equal(project.clipboard.length, 1)
  assert.match(
    project.clipboard[0] ?? '',
    /^\$codebook Generate the LLM Wiki for this opened repository/,
  )
  assert.deepEqual(codexCommandsOf(project), ['chatgpt.newChat'])
  assert.deepEqual(project.chatRequests, [])
  assert.match(
    project.notices[0] ?? '',
    /^Codebook copied the generate request, which replaced what was on the clipboard, and opened Codex\. Paste it into a new chat there \((⌘V|Ctrl\+V)\) and press Enter to start it\.$/,
  )
  assert.equal(row?.description, 'Copied for Codex · 0 min')
  assert.equal(statusBar, 1)
  // An earlier Codebook knows only `vscode` and `cursor`, and still honors the run.
  assert.deepEqual(
    { host: marker.host, editorHost: marker.editorHost },
    { host: 'vscode', editorHost: 'codex' },
  )
})

// Value: protects=the reader page's Update LLM Wiki for a learner who chose Codex earlier; fails_when=the page's button goes to another chat, or asks again
test('Update LLM Wiki on the reader page goes to Codex when codebook.wikiChat names it', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    editorModels: [{ id: 'auto', name: 'Auto' }],
    wikiChat: 'codex',
  })
  // Act
  await window.clickUpdate()
  await waitUntil(
    () => window.clipboard.length === 1,
    'the request on the clipboard',
    6_000,
  )
  const whileWaiting = window.status()
  window.setFreshness(CURRENT)
  await publishGeneratedWiki(
    window.outputDirectory,
    window.projectRoot,
    window.projectRoot,
    '2936e41913729663cc99081e3224db89bb2d8e56',
  )
  await waitUntil(
    () => window.status().state === 'succeeded',
    'the update that Codex published',
    6_000,
  )
  // Assert
  assert.deepEqual(window.questions, [])
  assert.match(
    window.confirmationDetails[0] ?? '',
    /Codebook copies the update request for this project to the clipboard, which replaces what is there, and opens Codex\./,
  )
  assert.match(
    window.clipboard[0] ?? '',
    /^\$codebook Update LLM Wiki for this opened repository\./,
  )
  assert.equal(
    whileWaiting.state === 'running' ? whileWaiting.host : undefined,
    'codex',
  )
})

// Value: protects=a question on the Wiki page of a learner who has only Codex: it waits on the clipboard with the skill's own call, the skill is placed first, and the page claims no answer; fails_when=the page says that a draft waits, or hides that the clipboard was replaced
test('a question on the Wiki page of a window without a model is copied for Codex, and the page says how to ask it', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    codex: { isSkillInstalled: false },
    editorModels: [],
  })
  // Act
  const answer = await window.askReaderQuestion('Where is the total computed?')
  // Assert
  assert.match(
    (answer as { handoff: string }).handoff,
    /^Codebook copied your question, which replaced what was on the clipboard, and opened Codex\. Paste it into a new chat there \((⌘V|Ctrl\+V)\) and press Enter\. The answer appears in that chat, not on this page\.$/,
  )
  assert.match(
    window.clipboard[0] ?? '',
    /^\$codebook Answer this repository question .* Question: "Where is the total computed\?"$/,
  )
  assert.deepEqual(window.skillCalls, ['ensure-codex'])
  assert.deepEqual(window.questions, [])
})

// Value: protects=a learner with Claude Code and Codex who asks on the Wiki page before choosing one: nothing happens behind the browser, and the page names the setting; fails_when=one chat is taken by chance, the clipboard is replaced, or a question opens in the editor that nobody looks at
test('a question that two chats could take is refused on the page with the setting to choose one', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    claude: { version: '2.1.352' },
    editorModels: [],
  })
  // Act
  const outcome = await window
    .askReaderQuestion('Where is the total computed?')
    .then(() => 'handed over', thrownMessage)
  // Assert
  assert.equal(
    outcome,
    'Codebook can send your question to Claude Code or to Codex, and none is chosen. Choose one in the editor’s setting codebook.wikiChat, then ask again.',
  )
  assert.deepEqual(window.clipboard, [])
  assert.deepEqual(window.chatRequests, [])
  assert.deepEqual(window.questions, [])
})

// Value: protects=a learner whose Codex does not open a chat, or whose clipboard refuses the text: they read what happened, their clipboard is as it was, and the next press starts at once; fails_when=the text is copied for a chat that never opened, or a request that nobody can send holds the next start back for 20 minutes
test('a Codex that opens no chat and a clipboard that takes no text end the run, and the next start is free', async (context) => {
  // Arrange
  const withoutChat = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    editorCommand: (name) => {
      if (name === 'chatgpt.newChat') throw new Error('The view is gone')
      return undefined
    },
  })
  const withoutClipboard = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    codex: { clipboardFails: 'No clipboard' },
  })
  // Act
  await withoutChat.runCommand(GENERATE_COMMAND)
  await withoutClipboard.runCommand(GENERATE_COMMAND)
  // Assert
  assert.match(
    withoutChat.errors[0] ?? '',
    /Codex could not open a chat \(The view is gone\), so nothing was placed in Codex\. Check Codex, then press Generate LLM Wiki again\.$/,
  )
  assert.deepEqual(withoutChat.clipboard, [])
  assert.match(
    withoutClipboard.errors[0] ?? '',
    /Codebook could not copy the generate request \(No clipboard\), so Codex has no request to run\. Press Generate LLM Wiki again\.$/,
  )
  assert.deepEqual(
    [
      await exists(withoutChat.markerPath),
      await exists(withoutClipboard.markerPath),
    ],
    [false, false],
  )
})

// Value: protects=a learner with a Codex extension that cannot open a new chat by command: its side bar opens, the request is copied, and the words stay true; fails_when=the run is refused although the learner could paste, or nothing is said when the extension offers no command at all
test('without a command for a new chat Codex’s side bar opens, and without any command of Codex the run is refused', async (context) => {
  // Arrange
  const older = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    missingEditorCommands: ['chatgpt.newChat'],
  })
  const starting = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    missingEditorCommands: ['chatgpt.newChat', 'chatgpt.openSidebar'],
  })
  // Act
  await older.runCommand(GENERATE_COMMAND)
  await starting.runCommand(GENERATE_COMMAND)
  // Assert
  assert.deepEqual(codexCommandsOf(older), ['chatgpt.openSidebar'])
  assert.equal(older.clipboard.length, 1)
  assert.match(
    starting.errors[0] ?? '',
    /The Codex extension of this window does not offer its command chatgpt\.newChat yet, so nothing was copied for Codex\. Open Codex once, then try again\.$/,
  )
  assert.deepEqual(starting.clipboard, [])
})

// Value: protects=a learner who stops the watch while the request is still on the clipboard: a late paste can publish, so the next press is held back and Open Chat shows Codex; fails_when=the row names the VS Code chat, Open Chat opens it, or no reservation stays
test('after Stop watching, the LLM Wiki view waits for Codex and Open Chat shows Codex', async (context) => {
  // Arrange
  const project = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    missingEditorCommands: [CODEX_VIEW_FOCUS_COMMAND],
  })
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.llmWiki.message() === WATCHING,
    'the watch of Codex',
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
  const opened = project.executedCommands.at(-1)
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.equal(row?.label, 'Waiting for Codex')
  assert.match(
    row?.tooltip ?? '',
    /in VS Code\. Open Chat focuses Codex; stop the chat there if you do not want it to publish\./,
  )
  assert.equal(opened, 'chatgpt.sidebarSecondaryView.focus')
  assert.equal(
    project.notices.includes(
      'Codebook could not open Codex automatically. Open it from its icon to look for the LLM Wiki request.',
    ),
    true,
  )
  assert.match(
    project.errors[0] ?? '',
    /Codex this window asked at .* then choose Generate anyway in the editor’s notification\./,
  )
})

// Value: protects=a learner who removes the Codex setup while a generation still readies the skill: the step ends first, the skill goes, and the clipboard stays as it was; fails_when=the request is copied after the removal, or the skill is installed again behind the learner's back
test('the removal of the Codex setup ends a skill step that runs, then removes, and nothing is copied', async (context) => {
  // Arrange
  let finishSkillStep = (): void => {}
  const project = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    codex: {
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
    () => project.skillCalls.includes('ensure-codex'),
    'the skill step',
    6_000,
  )
  // Act
  const removal = project.runCommand(REMOVE_COMMAND)
  finishSkillStep()
  await removal
  // Assert
  assert.match(
    await generation,
    /^The LLM Wiki generation was cancelled at .+ while Codebook readied the Codex skill; no agent was started\./,
  )
  assert.deepEqual(project.skillCalls, ['ensure-codex', 'remove-codex'])
  assert.deepEqual(project.clipboard, [])
})

// Value: protects=a learner who removes the Codex setup while the editor still lists its models for a question of the Wiki page: the removal holds; fails_when=the removals of the Codex setup are not counted, so the question installs the skill again and copies a request that names it
test('a question that meets the removal of the Codex setup while the editor lists its models does not install the skill again', async (context) => {
  // Arrange
  let removeSetup = async (): Promise<void> => {}
  const window = await openPublishedWikiWithCodex(context, {
    wikiChat: 'codex',
    editorModels: async () => {
      await removeSetup()
      return []
    },
  })
  removeSetup = (): Promise<void> => window.runCommand(REMOVE_COMMAND)
  // Act
  const outcome = await window
    .askReaderQuestion('Where is the total computed?')
    .then(() => 'handed over', thrownMessage)
  // Assert
  assert.deepEqual(window.skillCalls, ['remove-codex'])
  assert.deepEqual(window.clipboard, [])
  assert.match(outcome, /Codebook is removing the managed Codex skill/)
})

// Value: protects=a learner who chose Codex and turned it off: nothing goes to another chat by itself, and both ways out are named; fails_when=the request falls through to Copilot Chat
test('with Codex chosen but turned off, Generate LLM Wiki starts nothing and names both ways out', async (context) => {
  // Arrange
  const project = await openVsCodeWithCodex(context, { wikiChat: 'codex' })
  project.turnCodexOff()
  // Act
  await project.runCommand(GENERATE_COMMAND)
  // Assert
  assert.deepEqual(project.errors, [
    'Codebook did not start the LLM Wiki generation: Codebook sends LLM Wiki requests to Codex, but the Codex extension is not installed or is turned off in this window. Install it, or set codebook.wikiChat to copilot.',
  ])
  assert.deepEqual(project.chatRequests, [])
  assert.deepEqual(project.clipboard, [])
})

// Value: protects=a Codex learner who copies the recovery request from the LLM Wiki view: Codex knows its first word; fails_when=the view hands out /codebook, which Codex answers with "No commands"
test('Copy Recovery Request copies the request as the chat of the learner calls it', async (context) => {
  // Arrange
  const chosen = await openVsCodeWithCodex(context, { wikiChat: 'codex' })
  const onlyCodex = await openVsCodeWithCodex(context, { editorModels: [] })
  const copilot = await openVsCodeWithCodex(context, { wikiChat: 'copilot' })
  // Act
  for (const window of [chosen, onlyCodex, copilot])
    await window.runCommand('codebook.copyWikiRecoveryRequest')
  // Assert
  assert.deepEqual(
    [chosen, onlyCodex, copilot].map(({ clipboard }) => clipboard),
    [
      ['$codebook Recover the unfinished LLM Wiki publish for this project'],
      ['$codebook Recover the unfinished LLM Wiki publish for this project'],
      ['/codebook Recover the unfinished LLM Wiki publish for this project'],
    ],
  )
})

// Value: protects=a Copilot Chat run in a window that is also set up for Codex: VS Code's chat reads ~/.agents/skills by default and may open that copy of the skill, which counts as the chat's first sign; fails_when=only Claude Code's copy is known, so Codebook says after 30 seconds that the chat did not start although it works
test('Copilot Chat that opens the skill placed for Codex counts as started', async (context) => {
  // Arrange
  const placedForCodex = '/home/me/.agents/skills/codebook/SKILL.md'
  const project = await openVsCodeWithCodex(context, {
    wikiChat: 'copilot',
    // The chat's reply never comes, so only a sign can start the watch.
    chatReply: () => new Promise(() => {}),
    readManagedSkillDocumentPaths: async (skillHost) =>
      skillHost === 'codex' ? [placedForCodex] : [],
  })
  // Act
  const generation = project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.chatRequests.length === 1,
    'the request in Copilot Chat',
    6_000,
  )
  project.openDocument(placedForCodex)
  await generation
  // Assert
  assert.equal(project.visibleStatusBarTexts().length, 1)
  assert.deepEqual(project.errors, [])
})
