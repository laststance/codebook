import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  utimes,
  writeFile,
} from 'node:fs/promises'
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
  'Codebook copied the request for Codex. If you have not sent it yet, press Copy Request Again, paste it into a new chat there and press Enter. Stop watching ends Codebook’s watch, not Codex.'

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

/** Prepares a new site beside a published Wiki, as the publisher does for a chat that works on the request. */
const prepareCandidate = async (outputDirectory: string): Promise<void> => {
  const folder = `${outputDirectory}.stage-3f6c`
  const receiptPath = join(folder, 'codebook-publication.json')
  const manifest = await readFile(join(outputDirectory, 'codebook-wiki.json'))
  await mkdir(folder)
  await writeFile(
    receiptPath,
    JSON.stringify({
      schemaVersion: 1,
      kind: 'candidate',
      output: outputDirectory,
      baseline: {
        manifestSha256: createHash('sha256').update(manifest).digest('hex'),
      },
    }),
  )
  // The clock of the file system can lag behind the run's start by a tick.
  const oneSecondLater = new Date(Date.now() + 1_000)
  await utimes(receiptPath, oneSecondLater, oneSecondLater)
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
    /^Codebook copied your question, which replaced what was on the clipboard, and opened Codex in VS Code\. Paste it into a new chat there \((⌘V|Ctrl\+V)\) and press Enter; if something else is on the clipboard by then, ask here again first\. The answer appears in that chat, not on this page\.$/,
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

// Value: protects=a learner whose Codex extension fails its command, or whose clipboard refuses the text: they read what happened, their clipboard is as it was, and the next press starts at once; fails_when=the text is copied after a command that failed, or a request that nobody can send holds the next start back for 20 minutes; no_claim=a side bar that could not be opened, which the extension only logs
test('a command of Codex that fails and a clipboard that takes no text end the run, and the next start is free', async (context) => {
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

// Value: protects=a learner whose request left the clipboard before they pasted it, here through a question of the same page: each way to press again brings the same request back and says so, and none asks, opens another chat or starts a second run; fails_when=a press answers only that an update runs, copies another text, or the page's button asks for a confirmation
test('while a request for Codex waits to be pasted, the page’s button, the command and the view copy it again', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    editorModels: [],
    wikiChat: 'codex',
  })
  await window.clickUpdate()
  await waitUntil(
    () => window.llmWiki.message() === WATCHING,
    'the watch of Codex',
    6_000,
  )
  await window.askReaderQuestion('Where is the total computed?')
  const row = window.llmWiki.rows().find(({ id }) => id === 'run')
  const noticesBefore = window.notices.length
  // Act
  await window.clickUpdate()
  await window.runUpdateCommand()
  await window.runCommand(LLM_WIKI_ROW_ACTIONS['copy-request'].command)
  const status = window.status()
  // Assert
  const request = window.clipboard[0] ?? ''
  assert.match(
    request,
    /^\$codebook Update LLM Wiki for this opened repository\./,
  )
  assert.match(window.clipboard[1] ?? '', /^\$codebook Answer this repository/)
  assert.deepEqual(window.clipboard.slice(2), [request, request, request])
  assert.match(row?.contextValue ?? '', /\[copy-request\]/)
  const notices = window.notices.slice(noticesBefore)
  assert.equal(notices.length, 3)
  for (const notice of notices)
    assert.match(
      notice,
      /^Codebook copied the update request again, which replaced what was on the clipboard\. If you have not sent it yet, paste it into a new Codex chat \((⌘V|Ctrl\+V)\) and press Enter to start it\.$/,
    )
  // The run's own chat and the question's: a press opens none.
  assert.deepEqual(codexCommandsOf(window), [
    'chatgpt.newChat',
    'chatgpt.newChat',
  ])
  assert.equal(window.confirmations.length, 1)
  assert.equal(
    status.state === 'running' && status.requestCopiedAt !== undefined,
    true,
  )
})

// Value: protects=a learner who presses again while Codex works on the request: no second copy that could start a second run beside it; fails_when=the request is copied although Codex already prepares the site, or the row still offers the copy
test('once Codex prepares the site, a press says that the update goes on and copies nothing', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    wikiChat: 'codex',
  })
  await window.clickUpdate()
  await waitUntil(
    () => window.llmWiki.message() === WATCHING,
    'the watch of Codex',
    6_000,
  )
  await prepareCandidate(window.outputDirectory)
  await waitUntil(
    () =>
      window.llmWiki.message() ===
      'Codex is preparing the LLM Wiki. Stop watching ends Codebook’s watch, not Codex.',
    'the sign that Codex works',
    6_000,
  )
  const row = window.llmWiki.rows().find(({ id }) => id === 'run')
  // Act
  await window.runUpdateCommand()
  await window.runCommand(LLM_WIKI_ROW_ACTIONS['copy-request'].command)
  // Assert
  assert.equal(window.clipboard.length, 1)
  assert.doesNotMatch(row?.contextValue ?? '', /copy-request/)
  assert.deepEqual(window.notices.slice(-2), [
    'Codebook is already updating this project’s LLM Wiki. Its progress is in the browser reader and in the status bar here.',
    'Codebook is already updating this project’s LLM Wiki. Its progress is in the browser reader and in the status bar here.',
  ])
})

// Value: protects=a learner who presses Copy Request Again on a row that is older than the run's end; fails_when=the press starts a run, copies a request that nobody watches, or says nothing
test('Copy Request Again without a run says that none is going on', async (context) => {
  // Arrange
  const project = await openVsCodeWithCodex(context, { wikiChat: 'codex' })
  // Act
  await project.runCommand(LLM_WIKI_ROW_ACTIONS['copy-request'].command)
  // Assert
  assert.deepEqual(project.notices, [
    'No LLM Wiki run is going on in this window.',
  ])
  assert.deepEqual(project.clipboard, [])
})

// Value: protects=a learner whose clipboard answers late: they are told that the request may still arrive and replace what they copied since, nothing else is copied for Codex meanwhile, and since they can still paste it the next start is held back; fails_when=the sentence says that Codex has no request to run, the guard is free while the copy is on its way, or the next start begins beside a request that can still be sent
test('a copy that does not answer in time may still arrive, and Codebook says so and waits for it', async (context) => {
  // Arrange
  let answerClipboard = (): void => {}
  const project = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    constants: { WIKI_CHAT_SESSION_START_TIMEOUT_MS: 50 },
    codex: {
      clipboardAnswers: () =>
        new Promise((resolve) => {
          answerClipboard = resolve
        }),
    },
    // The learner goes on although Codebook waits for the first request.
    chooseAction: (_message, actions) =>
      actions.find((action) => action === 'Generate anyway'),
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  const isHeldBack = await exists(project.markerPath)
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.errors.length === 3,
    'the start that was pressed anyway',
    6_000,
  )
  const clipboardMeanwhile = [...project.clipboard]
  answerClipboard()
  await waitUntil(() => project.clipboard.length === 1, 'the late copy', 6_000)
  // Assert
  assert.match(
    project.errors[0] ?? '',
    /: The clipboard did not answer within .+ seconds?, so the generate request may still arrive there and replace what you copied since\. If it does, you can paste it into a new Codex chat; if not, press Generate LLM Wiki again, then Generate anyway if Codebook still waits for Codex\.$/,
  )
  assert.equal(isHeldBack, true)
  assert.match(project.errors[1] ?? '', /Codex this window asked at/)
  assert.match(
    project.errors[2] ?? '',
    /An earlier Codebook request to Codex has not finished responding\. Check Codex and reload this window/,
  )
  assert.deepEqual(clipboardMeanwhile, [])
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
    /Codex this window asked at .* If you have not sent the request in Codex, or have stopped it there, then choose Generate anyway in the editor’s notification: that makes a new request\.$/,
  )
})

// Value: protects=a learner who stopped the watch of a request for Codex and then chose Claude Code: what the refusal says of Generate anyway is what happens; fails_when=the sentence promises a copy because the stopped run was in Codex, while the press puts a draft into Claude Code and copies nothing
test('after a change from Codex to Claude Code, the refusal promises a new request and Claude Code gets it', async (context) => {
  // Arrange
  const project = await openVsCodeWithCodex(context, {
    claude: { version: '2.1.352' },
    wikiChat: 'codex',
    chooseAction: (_message, actions) =>
      actions.find((action) => action === 'Generate anyway'),
  })
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.llmWiki.message() === WATCHING,
    'the watch of Codex',
    6_000,
  )
  await project.runCommand(CANCEL_COMMAND)
  await waitUntil(
    () => project.llmWiki.rows().some(({ id }) => id === 'reservation'),
    'the reservation row',
    6_000,
  )
  project.setWikiChat('claude-code')
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => project.chatRequests.length === 1,
    'the draft in Claude Code',
    6_000,
  )
  // Assert
  assert.match(
    project.errors[0] ?? '',
    / If you have not sent the request in Codex, or have stopped it there, then choose Generate anyway in the editor’s notification: that makes a new request\.$/,
  )
  assert.equal(project.chatRequests[0]?.name, 'claude-vscode.sidebar.open')
  assert.equal(project.clipboard.length, 1)
})

// Value: protects=a learner who removed the Codex setup while a request still waited to be pasted: nothing is copied that names a skill which is gone, they read why, and the way back that they read works; fails_when=Copy Request Again looks for no removal and hands out a request that Codex cannot run, or its sentence leads to the same refusal
test('Copy Request Again after the removal of the Codex setup copies nothing and names a way back that works', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    wikiChat: 'codex',
    chooseAction: (_message, actions) =>
      actions.find((action) => action === 'Update anyway'),
  })
  await window.clickUpdate()
  await waitUntil(
    () => window.llmWiki.message() === WATCHING,
    'the watch of Codex',
    6_000,
  )
  await window.runCommand(REMOVE_COMMAND)
  // Act
  await window.runCommand(LLM_WIKI_ROW_ACTIONS['copy-request'].command)
  const copiedAfterRemoval = window.clipboard.slice(1)
  const refusals = [...window.errors]
  const whileRefused = window.status().state
  // Act: do what the sentence says
  await window.runCommand(CANCEL_COMMAND)
  await waitUntil(
    () => window.status().state === 'cancelled',
    'the stopped watch',
    6_000,
  )
  await window.runUpdateCommand()
  await waitUntil(
    () => window.clipboard.length === 2,
    'the new request on the clipboard',
    6_000,
  )
  // Assert
  assert.deepEqual(copiedAfterRemoval, [])
  assert.deepEqual(refusals, [
    'Codebook did not copy the update request again: it needs the Codex skill, whose removal you started in this window. Press Stop watching in the editor’s status bar, then Update LLM Wiki, and Update anyway if Codebook still waits for Codex: that places the skill again and makes a new request.',
  ])
  assert.equal(whileRefused, 'running')
  assert.deepEqual(window.skillCalls, [
    'ensure-codex',
    'remove-codex',
    'ensure-codex',
  ])
  assert.match(window.clipboard[1] ?? '', /^\$codebook Update LLM Wiki/)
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

// Value: protects=a learner who removes the Codex setup while Codex opens for a run: nothing is copied that names a skill which is going away; fails_when=a Codex run does not look for a removal once more right before the copy
test('a removal of the Codex setup that begins while Codex opens ends the run before the copy', async (context) => {
  // Arrange
  let removal: Promise<void> | undefined
  const project = await openVsCodeWithCodex(context, {
    wikiChat: 'codex',
    editorCommand: (name) => {
      if (name === 'chatgpt.newChat')
        removal = project.runCommand(REMOVE_COMMAND)
      return undefined
    },
  })
  // Act
  await project.runCommand(GENERATE_COMMAND)
  await removal
  // Assert
  assert.deepEqual(project.clipboard, [])
  assert.match(
    project.errors[0] ?? '',
    /Codebook is removing the managed Codex skill in this window\. Try again when the removal has finished\.$/,
  )
  assert.deepEqual(project.skillCalls, ['ensure-codex', 'remove-codex'])
})

// Value: protects=a learner with Claude Code and Codex in one window: a request that still goes to Claude Code holds back nothing for Codex, and two for Codex at once are told in Codex's name; fails_when=Codex shares the guard of Claude Code, so a question for Codex is refused with "Claude Code is receiving another Codebook request"
test('a request for Codex waits for no other chat, and a second one for Codex is refused in the name of Codex', async (context) => {
  // Arrange
  const openings: Record<string, () => void> = {}
  const window = await openPublishedWikiWithCodex(context, {
    claude: { version: '2.1.352' },
    editorModels: [],
    wikiChat: 'claude-code',
    constants: { WIKI_CHAT_SESSION_START_TIMEOUT_MS: 5_000 },
    editorCommand: (name) =>
      name === 'claude-vscode.sidebar.open' || name === 'chatgpt.newChat'
        ? new Promise<void>((resolve) => {
            openings[name] = resolve
          })
        : undefined,
  })
  const ask = (): Promise<string> =>
    window
      .askReaderQuestion('Where is the total computed?')
      .then(() => 'handed over', thrownMessage)
  const inClaude = ask()
  await waitUntil(
    () => openings['claude-vscode.sidebar.open'] !== undefined,
    'Claude Code that opens',
    6_000,
  )
  window.setWikiChat('codex')
  // Act
  const inCodex = ask()
  await waitUntil(
    () => openings['chatgpt.newChat'] !== undefined,
    'Codex that opens',
    6_000,
  )
  const second = await ask()
  openings['chatgpt.newChat']?.()
  const first = await inCodex
  openings['claude-vscode.sidebar.open']?.()
  // Assert
  assert.equal(
    second,
    'Codex is receiving another Codebook request right now. Wait a moment and try again.',
  )
  assert.equal(first, 'handed over')
  assert.equal(await inClaude, 'handed over')
  assert.equal(window.clipboard.length, 1)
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

// Value: protects=a Codex learner who copies the recovery request from the LLM Wiki view: Codex knows its first word; fails_when=the view hands out /codebook, which Codex answers with "No commands", or sends a learner with $codebook to "the editor chat"
test('Copy Recovery Request copies the request as the chat of the learner calls it, and names that chat', async (context) => {
  // Arrange
  const chosen = await openVsCodeWithCodex(context, { wikiChat: 'codex' })
  const onlyCodex = await openVsCodeWithCodex(context, { editorModels: [] })
  const besideClaude = await openVsCodeWithCodex(context, {
    claude: { version: '2.1.352' },
    editorModels: [],
  })
  const copilot = await openVsCodeWithCodex(context, { wikiChat: 'copilot' })
  const windows = [chosen, onlyCodex, besideClaude, copilot]
  // Act
  for (const window of windows)
    await window.runCommand('codebook.copyWikiRecoveryRequest')
  // Assert
  const forCodex = [
    '$codebook Recover the unfinished LLM Wiki publish for this project',
    'Copied the recovery request. Paste it into Codex.',
  ]
  assert.deepEqual(
    windows.map(({ clipboard, notices }) => [...clipboard, ...notices]),
    [
      forCodex,
      forCodex,
      forCodex,
      [
        '/codebook Recover the unfinished LLM Wiki publish for this project',
        'Copied the recovery request. Paste it into the editor chat.',
      ],
    ],
  )
})

// Value: protects=the next step of a Codex learner whose Wiki cannot be read, in the LLM Wiki view: the sentence sends them to Codex with a request that Codex knows; fails_when=the window hands the view its own chat instead of the one that Wiki requests go to, so the row quotes /codebook
test('the LLM Wiki view quotes the request of the chosen chat and names that chat', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    wikiChat: 'codex',
  })
  await writeFile(
    join(window.outputDirectory, 'codebook-wiki.json'),
    'not a manifest',
  )
  // Act
  await window.runCommand('codebook.refreshLlmWiki')
  await waitUntil(
    () => window.llmWiki.rows().some(({ id }) => id === 'attention'),
    'the row of the manifest',
    6_000,
  )
  await window.runCommand('codebook.showLlmWikiAttention', 'attention')
  // Assert
  assert.match(
    window.warnings[0] ?? '',
    /Codebook cannot read the Wiki’s manifest \(codebook-wiki\.json\)\. Ask Codex "\$codebook Recover the unfinished LLM Wiki publish for this project", then press Update LLM Wiki again\.$/,
  )
})

// Value: protects=a learner with several long questions behind them who asks one more for Codex: the text stays short enough that Codex reads $codebook instead of taking it for a file; fails_when=the window hands Codex's limit to nobody
test('a question for Codex with long earlier questions is copied below the size that Codex turns into a file', async (context) => {
  // Arrange
  const window = await openPublishedWikiWithCodex(context, {
    editorModels: [],
  })
  const earlier = Array.from({ length: 4 }, (_, index) =>
    `${index} `.repeat(900),
  )
  // Act
  await window.askReaderQuestion('And why?', undefined, undefined, earlier)
  // Assert
  const copied = window.clipboard[0] ?? ''
  assert.equal(copied.length < 5_000, true)
  assert.match(copied, /oldest first: \["2 2 .*"3 3 .*Question: "And why\?"$/)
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
