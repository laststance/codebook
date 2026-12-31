import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  ensureAntigravityWikiSkill,
  refreshAntigravity,
} from '../antigravitySetup'
import {
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_PANEL_FOCUS_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
  LLM_WIKI_ANTIGRAVITY_RESERVATION_MESSAGE,
  LLM_WIKI_ANTIGRAVITY_WATCHING_MESSAGE,
  LLM_WIKI_ROW_ACTIONS,
  WIKI_ANTIGRAVITY_PANEL_BUSY_SENTENCE,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { describeWikiUpdate } from '../utils/describeWikiUpdate'
import { wikiGenerateNotice } from '../utils/wikiGenerateNotice'

import {
  exists,
  openProjectWithoutWiki,
  publishGeneratedWiki,
} from './utils/openProjectWithoutWiki'
import { removeTestFolder } from './utils/removeTestFolder'
import { openWikiUpdateWindow } from './utils/wikiUpdateWindow'
import { writePublisherParts } from './utils/writePublisherParts'

const HOST_KEY = 'codebook.host'
const GENERATE_COMMAND = 'codebook.generateDeepWiki'
const UPDATE_COMMAND = 'codebook.updateDeepWiki'
const CANCEL_COMMAND = 'codebook.cancelWikiRun'
const REMOVE_ANTIGRAVITY_COMMAND = 'codebook.removeManagedAntigravitySetup'
const FAST = { LLM_WIKI_REFRESH_DEBOUNCE_MS: 40, LLM_WIKI_POLL_MS: 120 }

/** The application name and URI scheme each editor reports (VS Code reports its own, which is the harness's default). */
const EDITORS = {
  vscode: {},
  cursor: { appName: 'Cursor' },
  devin: { appName: 'Devin', uriScheme: 'devin' },
  antigravity: { appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' },
} as const

/** Opens a window of one editor on a project without a Wiki, and waits until the LLM Wiki view has read its state once. */
async function openEditorProject(
  context: TestContext,
  editor: keyof typeof EDITORS,
  extraOptions: Partial<Parameters<typeof openProjectWithoutWiki>[0]> = {},
) {
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: EDITORS[editor],
    ...extraOptions,
  })
  context.after(() => project.close())
  await waitUntil(
    () => project.llmWiki.contextKeys['codebook.llmWiki.state'] !== 'loading',
    'the first read of the LLM Wiki state',
    6_000,
  )
  return project
}

// Value: protects=the LLM Wiki welcome row each editor shows (`codebook.host` picks it): VS Code, Cursor, Devin Desktop and Antigravity each get their own row; fails_when=an Antigravity or Devin Desktop window keeps the VS Code value (its welcome then names Copilot Chat), or another editor's value changes; no_claim=the welcome text (the manifest test reads it); seam=the stubbed editor's context keys
test('the LLM Wiki view sets its host key to vscode, cursor, devin and antigravity for each supported editor', async (context) => {
  // Arrange
  const windows = {
    vscode: await openEditorProject(context, 'vscode'),
    cursor: await openEditorProject(context, 'cursor'),
    devin: await openEditorProject(context, 'devin'),
    antigravity: await openEditorProject(context, 'antigravity'),
  }

  // Act
  const keys = {
    vscode: windows.vscode.llmWiki.contextKeys[HOST_KEY],
    cursor: windows.cursor.llmWiki.contextKeys[HOST_KEY],
    devin: windows.devin.llmWiki.contextKeys[HOST_KEY],
    antigravity: windows.antigravity.llmWiki.contextKeys[HOST_KEY],
  }

  // Assert
  assert.deepEqual(keys, {
    vscode: 'vscode',
    cursor: 'cursor',
    devin: 'devin',
    antigravity: 'antigravity',
  })
})

// Value: protects=end-to-end Generate LLM Wiki flow in Antigravity: prepares managed skill without MCP, shows truthful Antigravity confirmation naming Agent panel, executes startNewConversation -> addContext -> triggerSend, shows watching status in LLM Wiki view and status bar, detects publish, releases marker, and reports LLM Wiki generated; fails_when=any step names Copilot, skips skill prep, invokes commands out of order, leaves marker behind, or fails to notice published Wiki; why_new=Cycle 0181; seam=extension.ts with real marker/watch logic; no_claim=real Antigravity Jetski execution (native QA covers live generation)
test('Generate LLM Wiki in Antigravity prepares the skill, confirms with Agent-panel copy, hands off via Jetski commands, watches, and succeeds on publish', async (context) => {
  // Arrange
  const project = await openEditorProject(context, 'antigravity')

  // Act: start generation
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () =>
      project.executedCommands.includes(ANTIGRAVITY_TRIGGER_SEND_COMMAND) &&
      project.visibleStatusBarTexts().length > 0 &&
      project.llmWiki.message() === LLM_WIKI_ANTIGRAVITY_WATCHING_MESSAGE,
    'Antigravity generation hand-over, watch, and LLM Wiki view update',
    6_000,
  )
  const viewMessageWhileRunning = project.llmWiki.message()
  const runningRow = project.llmWiki
    .rows()
    .find((row) => row.label === 'Generating…')
  const markerWhileRunning = JSON.parse(
    await readFile(project.markerPath, 'utf8'),
  ) as { host: string; editorHost?: string; runKind?: string }

  // Act: simulate Agent panel publishing the new Wiki
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await waitUntil(
    () =>
      project.notices.some((notice) =>
        notice.startsWith('LLM Wiki generated in .codebook/wiki.'),
      ),
    'LLM Wiki generated notice',
    6_000,
  )
  await waitUntil(
    async () => !(await exists(project.markerPath)),
    'marker removal after publish',
    6_000,
  )

  // Assert
  assert.deepEqual(project.skillCalls, ['ensure-antigravity'])
  assert.equal(project.confirmations.length, 1)
  assert.match(
    project.confirmationDetails[0] ?? '',
    /Antigravity’s Agent panel/,
  )
  assert.doesNotMatch(project.confirmationDetails[0] ?? '', /Copilot/i)
  assert.deepEqual(
    project.executedCommands.filter((command) =>
      command.startsWith('antigravity.'),
    ),
    [
      ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
      ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      ANTIGRAVITY_TRIGGER_SEND_COMMAND,
    ],
  )
  assert.equal(project.chatRequests.length, 1)
  assert.match(
    project.chatRequests[0]?.query ?? '',
    /^\/codebook Generate the LLM Wiki for this opened repository/,
  )
  assert.equal(viewMessageWhileRunning, LLM_WIKI_ANTIGRAVITY_WATCHING_MESSAGE)
  assert.match(runningRow?.description ?? '', /^In Agent panel/)
  // Backward-compatible on-disk marker: host stays 'vscode' for older releases while editorHost identifies 'antigravity'.
  assert.equal(markerWhileRunning.host, 'vscode')
  assert.equal(markerWhileRunning.editorHost, 'antigravity')
  assert.equal(markerWhileRunning.runKind, 'generate')
  assert.equal(await exists(project.markerPath), false)
})

// Value: protects=browser 3A Update LLM Wiki flow in Antigravity (including external output directory confirmation with zero VS Code approval claim, wrong-root refusal, and statusSequence advancement); fails_when=Antigravity skips confirmation when commands are present, prints VS Code approval wording for external outputs, skips checkout ownership check, or fails to update; why_new=Cycle 0181; seam=extension.ts URI handler + reader status; no_claim=OS protocol launch
test('browser Update LLM Wiki link in Antigravity confirms with Agent-panel copy (and no VS Code approval note for external outputs), hands off, and rejects wrong-root links', async (context) => {
  // Arrange: external output folder outside the project root
  const externalParent = await mkdtemp(join(tmpdir(), 'codebook-ag-ext-'))
  const externalOutput = join(await realpath(externalParent), 'wiki')
  context.after(() => removeTestFolder(externalParent))
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: EDITORS.antigravity,
    outputSetting: externalOutput,
    realFreshnessCheck: true,
  })
  context.after(() => project.close())
  // Arrange a real source file on disk so the initial Wiki is stale and the refreshed publish matches current sources
  const updatedSourceText = 'export const value = 2\n'
  await mkdir(join(project.projectRoot, 'src'), { recursive: true })
  await writeFile(join(project.projectRoot, 'src/a.ts'), updatedSourceText)
  await publishGeneratedWiki(externalOutput, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')
  const sequenceBefore = project.statusSequence()

  // Act: wrong-root click is rejected before any modal or Agent-panel command
  await project.clickUpdate('/other-checkout')
  await waitUntil(() => project.errors.length === 1, 'wrong-root error', 6_000)

  // Act: matching-root click confirms with Antigravity wording and launches Agent-panel update
  await project.clickUpdate()
  await waitUntil(
    () => project.executedCommands.includes(ANTIGRAVITY_TRIGGER_SEND_COMMAND),
    'Antigravity update hand-over',
    6_000,
  )
  const runningStatus = project.status()
  const sequenceWhileRunning = project.statusSequence()

  // Publish a refreshed Wiki with a distinct revision and current source hash so publication identity advances and update succeeds cleanly
  await publishGeneratedWiki(
    externalOutput,
    project.projectRoot,
    project.projectRoot,
    '2936e41913729663cc99081e3224db89bb2d8e56',
    [
      {
        path: 'src/a.ts',
        sha256: createHash('sha256').update(updatedSourceText).digest('hex'),
      },
    ],
  )
  await waitUntil(
    () => project.status().state === 'succeeded',
    'update succeeded after refreshed publish',
    6_000,
  )
  await waitUntil(
    async () => !(await exists(`${externalOutput}.update-run.json`)),
    'marker removal after update',
    6_000,
  )
  const sequenceAfterSuccess = project.statusSequence()

  // Assert
  assert.deepEqual(project.errors, [
    'Codebook could not start the Wiki update: The Wiki update link belongs to another checkout.',
  ])
  assert.deepEqual(project.confirmations, [
    'Update this project’s LLM Wiki with the editor agent?',
  ])
  assert.match(
    project.confirmationDetails[0] ?? '',
    /Antigravity’s Agent panel/,
  )
  assert.ok(
    (project.confirmationDetails[0] ?? '').includes(
      `Output folder: ${externalOutput}.`,
    ),
  )
  assert.doesNotMatch(project.confirmationDetails[0] ?? '', /approve each step/)
  assert.equal(runningStatus.state, 'running')
  if (runningStatus.state === 'running') {
    assert.equal(runningStatus.host, 'antigravity')
    assert.equal(runningStatus.isOutputOutsideProject, undefined)
  }
  assert.ok(sequenceWhileRunning > sequenceBefore)
  assert.ok(sequenceAfterSuccess > sequenceWhileRunning)
  assert.equal(await exists(`${externalOutput}.update-run.json`), false)
})

// Value: protects=truthful degradation when an Antigravity build omits any required Jetski command: Generate, Command Palette Update, and browser /update link all refuse cleanly before modal confirmation, leave no marker, and name the missing command and manual prompt; fails_when=confirmation opens or marker is claimed despite missing Jetski commands; why_new=Cycle 0181; seam=extension.ts; no_claim=future Antigravity builds
test('missing Jetski commands in Antigravity refuse Generate, Command Palette Update, and browser /update before confirmation without claiming a marker', async (context) => {
  // Arrange
  const project = await openEditorProject(context, 'antigravity', {
    missingEditorCommands: [ANTIGRAVITY_TRIGGER_SEND_COMMAND],
  })

  // Act: Generate refuses before modal confirmation
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(() => project.errors.length === 1, 'generate refusal', 6_000)

  // Arrange published Wiki, then test both Command Palette Update and browser /update
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')
  const seqBeforeUpdate = project.statusSequence()
  await project.clickUpdate()
  await waitUntil(
    () => project.errors.length === 2,
    'browser update refusal',
    6_000,
  )
  const seqAfterBrowserRefusal = project.statusSequence()
  await project.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () => project.errors.length === 3,
    'command update refusal',
    6_000,
  )

  // Assert
  assert.deepEqual(project.confirmations, [])
  assert.deepEqual(project.chatRequests, [])
  assert.equal(await exists(project.markerPath), false)
  assert.match(
    project.errors[0] ?? '',
    /does not expose the Agent panel commands Codebook needs \(antigravity\.triggerSend\)\. Open the Agent panel and ask it: \/codebook Generate the LLM Wiki for this project/,
  )
  assert.match(
    project.errors[1] ?? '',
    /does not expose the Agent panel commands Codebook needs \(antigravity\.triggerSend\)\. Open the Agent panel and ask it: \/codebook Update LLM Wiki for this project/,
  )
  assert.ok(seqAfterBrowserRefusal > seqBeforeUpdate)
  assert.equal(project.status().state, 'failed')
})

// Value: protects=Stop/Reload reservation semantics in Antigravity: stopping or closing the window AFTER triggerSend preserves the bounded disk reservation (with host: 'vscode' and editorHost: 'antigravity') across closeWindow() even when workspaceState saved cleanly, and another window reports Antigravity's Agent panel (not VS Code chat) as the leftover owner; aborting BEFORE triggerSend releases the marker cleanly with no reservation; fails_when=dropWikiReservation deletes the Antigravity reservation on close, or pre-send cancel leaves a reservation; why_new=Cycle 0181 plan review amendments 1 & 3; seam=two real extension windows sharing one Wiki directory; no_claim=real OS process reload
test('closing an Antigravity window after triggerSend preserves its backward-compatible disk reservation for other windows, whereas cancelling before triggerSend removes the marker', async (context) => {
  // Part A: aborting BEFORE triggerSend releases the marker cleanly
  let releaseBeforeSend: (() => void) | undefined
  const blockedAddContext = new Promise<void>((resolve) => {
    releaseBeforeSend = resolve
  })
  const projectBeforeSend = await openEditorProject(context, 'antigravity', {
    editorCommand: async (name) => {
      if (name === ANTIGRAVITY_ADD_CONTEXT_COMMAND) await blockedAddContext
    },
  })
  const startPromise = projectBeforeSend.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () =>
      projectBeforeSend.executedCommands.includes(
        ANTIGRAVITY_ADD_CONTEXT_COMMAND,
      ),
    'addContext reached',
    6_000,
  )
  await projectBeforeSend.runCommand(CANCEL_COMMAND)
  releaseBeforeSend?.()
  await startPromise
  await waitUntil(
    async () => !(await exists(projectBeforeSend.markerPath)),
    'marker removed on pre-send cancel',
    6_000,
  )
  assert.equal(await exists(projectBeforeSend.markerPath), false)

  // Part B: closing AFTER triggerSend keeps bounded reservation on disk even after closeWindow()
  const projectAfterSend = await openEditorProject(context, 'antigravity')
  await publishGeneratedWiki(
    projectAfterSend.outputDirectory,
    projectAfterSend.projectRoot,
  )
  await projectAfterSend.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () =>
      projectAfterSend.executedCommands.includes(
        ANTIGRAVITY_TRIGGER_SEND_COMMAND,
      ) && projectAfterSend.visibleStatusBarTexts().length > 0,
    'Antigravity watch started',
    6_000,
  )
  await projectAfterSend.closeWindow()
  assert.equal(await exists(projectAfterSend.markerPath), true)
  const reservationOnDisk = JSON.parse(
    await readFile(projectAfterSend.markerPath, 'utf8'),
  ) as { host: string; editorHost?: string; watchEndedAtMs?: number }
  assert.equal(reservationOnDisk.host, 'vscode')
  assert.equal(reservationOnDisk.editorHost, 'antigravity')
  assert.equal(typeof reservationOnDisk.watchEndedAtMs, 'number')

  // Second Antigravity window opened on the same project sees the reservation row and Antigravity wording
  const secondWindow = await openWikiUpdateWindow({
    projectRoot: projectAfterSend.projectRoot,
    constants: FAST,
    editorEnv: EDITORS.antigravity,
    openReader: false,
  })
  context.after(() => secondWindow.close())
  await waitUntil(
    () =>
      secondWindow.llmWiki
        .rows()
        .some((row) => row.label === 'Waiting for Agent panel'),
    'Waiting for Agent panel row in second window',
    6_000,
  )
  assert.equal(
    secondWindow.llmWiki.message(),
    LLM_WIKI_ANTIGRAVITY_RESERVATION_MESSAGE,
  )
  await secondWindow.runUpdateCommand()
  await waitUntil(
    () => secondWindow.errors.length > 0,
    'leftover refusal in second window',
    6_000,
  )
  assert.match(
    secondWindow.errors[0] ?? '',
    /Antigravity’s Agent panel another editor window asked at/,
  )
})

// Value: protects=Antigravity Browser Q&A hand-over (prefill without auto-send, never calling workbench.action.chat.open or triggerSend), shared window-local Agent-panel guard preventing concurrent interleaving with Generate/Update hand-over, and Open Chat inline action focusing antigravity.panel.focus; fails_when=Browser Q&A invokes triggerSend or workbench.action.chat.open, interleaves with an active panel hand-over, or Open Chat runs workbench.action.chat.open; why_new=Cycle 0181 plan review amendments 2 & 4; seam=extension.ts reader Q&A callback + LLM Wiki commands; no_claim=real Chrome fetch
test('Antigravity Browser Q&A prefills a fresh Agent-panel conversation without sending, serializes against concurrent hand-overs, and Open Chat focuses Antigravity Agent panel', async (context) => {
  // Arrange
  let holdNewConversation: (() => void) | undefined
  let shouldHold = false
  const project = await openEditorProject(context, 'antigravity', {
    editorCommand: async (name) => {
      if (name === ANTIGRAVITY_NEW_CONVERSATION_COMMAND && shouldHold)
        await new Promise<void>((resolve) => {
          holdNewConversation = resolve
        })
    },
  })
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')

  // Act 1: Browser Q&A prefills without triggerSend
  const answer = await project.askReaderQuestion('How are bookings validated?')
  assert.deepEqual(answer, {
    handoff:
      'Your question is ready in Antigravity’s Agent panel. Press Enter there. The answer appears in that chat, not on this page.',
  })
  assert.deepEqual(
    project.executedCommands.filter((command) =>
      command.startsWith('antigravity.'),
    ),
    [ANTIGRAVITY_NEW_CONVERSATION_COMMAND, ANTIGRAVITY_ADD_CONTEXT_COMMAND],
  )
  assert.match(
    project.chatRequests[0]?.query ?? '',
    /How are bookings validated\?/,
  )

  // Act 2: Shared panel guard refuses concurrent Browser Q&A while Update hand-over holds the Agent panel
  shouldHold = true
  const updatePromise = project.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () => holdNewConversation !== undefined,
    'Update hand-over holding Agent panel',
    6_000,
  )
  await assert.rejects(() => project.askReaderQuestion('Concurrent question'), {
    message: WIKI_ANTIGRAVITY_PANEL_BUSY_SENTENCE,
  })
  shouldHold = false
  holdNewConversation?.()
  await updatePromise
  await project.runCommand(CANCEL_COMMAND)

  // Act 3: Open Chat inline action focuses Antigravity's Agent panel (not workbench.action.chat.open)
  await project.runCommand(LLM_WIKI_ROW_ACTIONS['open-chat'].command)
  assert.ok(project.executedCommands.includes(ANTIGRAVITY_PANEL_FOCUS_COMMAND))
  assert.equal(
    project.executedCommands.includes('workbench.action.chat.open'),
    false,
  )
})

// Value: protects=Antigravity panel guard stays held after Stop until an already-issued Jetski executeCommand settles so a later Browser Q&A request cannot interleave with the still-pending command; fails_when=clearing isAntigravityPanelHandOffBusy on abort lets Browser Q&A run while addContext is still pending; why_new=Cycle 0181 OCR Reviewer 1 finding; seam=extension.ts panel guard; no_claim=Jetski internals
test('cancelling an Antigravity hand-over keeps the panel guard busy until the in-flight Jetski command settles', async (context) => {
  // Arrange
  let releasePendingCommand: (() => void) | undefined
  let shouldBlockAddContext = true
  const project = await openEditorProject(context, 'antigravity', {
    editorCommand: async (name) => {
      if (name === ANTIGRAVITY_ADD_CONTEXT_COMMAND && shouldBlockAddContext)
        await new Promise<void>((resolve) => {
          releasePendingCommand = resolve
        })
    },
  })
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')

  // Act: start Update so addContext is pending, then cancel while addContext is still unsettled
  const updatePromise = project.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () => releasePendingCommand !== undefined,
    'addContext pending',
    6_000,
  )
  await project.runCommand(CANCEL_COMMAND)
  await updatePromise

  // Assert: Stop returned promptly, yet Browser Q&A is still refused while addContext remains unsettled
  await assert.rejects(
    () => project.askReaderQuestion('Question while addContext pending'),
    {
      message: WIKI_ANTIGRAVITY_PANEL_BUSY_SENTENCE,
    },
  )

  // Act: once the pending command settles, Browser Q&A succeeds cleanly
  shouldBlockAddContext = false
  releasePendingCommand?.()
  await new Promise((resolve) => setImmediate(resolve))
  const answer = await project.askReaderQuestion('Question after settle')
  assert.deepEqual(answer, {
    handoff:
      'Your question is ready in Antigravity’s Agent panel. Press Enter there. The answer appears in that chat, not on this page.',
  })
})

// Value: protects=cross-host reservation truthfulness in the LLM Wiki view: when VS Code opens a project whose stopped-watch reservation belongs to Antigravity, the banner and row identify Antigravity's Agent panel and omit the same-editor Open Chat action; fails_when=VS Code shows a VS Code chat banner or offers Open Chat for an Antigravity reservation; why_new=Cycle 0181 OCR Reviewer 4 finding; seam=two extension windows (Antigravity -> VS Code) sharing one Wiki directory; no_claim=real editor UI
test('a VS Code window opening a project reserved by Antigravity displays the Antigravity reservation banner and omits Open Chat', async (context) => {
  // Arrange: Antigravity starts an update and closes, leaving its disk reservation
  const agProject = await openEditorProject(context, 'antigravity')
  await publishGeneratedWiki(agProject.outputDirectory, agProject.projectRoot)
  await agProject.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () =>
      agProject.executedCommands.includes(ANTIGRAVITY_TRIGGER_SEND_COMMAND) &&
      agProject.visibleStatusBarTexts().length > 0,
    'Antigravity watch started',
    6_000,
  )
  await agProject.closeWindow()

  // Act: open VS Code window on the same project
  const vscodeWindow = await openWikiUpdateWindow({
    projectRoot: agProject.projectRoot,
    constants: FAST,
    editorEnv: EDITORS.vscode,
    openReader: false,
  })
  context.after(() => vscodeWindow.close())
  await waitUntil(
    () =>
      vscodeWindow.llmWiki
        .rows()
        .some((row) => row.label === 'Waiting for Agent panel'),
    'Waiting for Agent panel row in VS Code',
    6_000,
  )
  const reservationRow = vscodeWindow.llmWiki
    .rows()
    .find((row) => row.label === 'Waiting for Agent panel')

  // Assert
  assert.equal(
    vscodeWindow.llmWiki.message(),
    LLM_WIKI_ANTIGRAVITY_RESERVATION_MESSAGE,
  )
  assert.equal(reservationRow?.contextValue, '')
  assert.match(reservationRow?.tooltip ?? '', /Open Antigravity’s Agent panel/)
})

// Value: protects=remote Antigravity windows never pretend local skill setup succeeded; fails_when=ensureAntigravityWikiSkill resolves silently when remoteName is set; why_new=Cycle 0181 OCR Reviewer 1 finding; seam=ensureAntigravityWikiSkill; no_claim=SSH/WSL remote filesystem
test('ensureAntigravityWikiSkill refuses remote Antigravity windows instead of pretending the local skill was verified', async () => {
  // Act & Assert
  await assert.rejects(
    () =>
      ensureAntigravityWikiSkill({
        extensionPath: '/nonexistent-ext',
        storageRoot: '/nonexistent-storage',
        remoteName: 'ssh-remote',
        isAborted: () => false,
      }),
    /supports local windows only/,
  )
})

// Value: protects=Remove Antigravity Setup coordinates with an in-flight Antigravity Wiki skill step so the skill step stops before removal deletes the managed skill; fails_when=Remove Antigravity Setup ignores wikiSkillStepStop or fails to abort an in-flight Antigravity Wiki skill step; why_new=Cycle 0181; seam=extension.ts skill step coordination; no_claim=real ~/.gemini filesystem
test('Remove Antigravity Setup aborts an in-flight Antigravity Wiki skill step before removing the skill', async (context) => {
  // Arrange
  let wasAborted = false
  let releaseSkillStep: (() => void) | undefined
  const project = await openEditorProject(context, 'antigravity', {
    antigravitySkill: {
      ensure: async ({ isAborted }) => {
        await new Promise<void>((resolve) => {
          releaseSkillStep = resolve
        })
        wasAborted = isAborted()
      },
    },
  })

  // Act: start Generate so it blocks inside prepareManagedWikiSkill, then run Remove Antigravity Setup
  const generatePromise = project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () => releaseSkillStep !== undefined,
    'Antigravity skill step started',
    6_000,
  )
  const removePromise = project.runCommand(REMOVE_ANTIGRAVITY_COMMAND)
  // Release the underlying ensure promise right after removal requests abort
  await waitUntil(
    () => project.skillStepsStartedCount() > 0,
    'step active',
    6_000,
  )
  releaseSkillStep?.()
  await Promise.allSettled([generatePromise, removePromise])

  // Assert
  assert.equal(wasAborted, true)
  assert.ok(project.skillCalls.includes('remove-antigravity'))
  assert.equal(await exists(project.markerPath), false)
})

// Value: protects=workspace trust enforcement for Antigravity `/update` URI clicks; fails_when=requireWorkspace is skipped so an untrusted Antigravity workspace bypasses the trust boundary; why_new=Cycle 0175 OCR review (untrusted workspace /update coverage); seam=the stubbed editor URI handler; no_claim=OS protocol dispatch
test('clicking the browser Update LLM Wiki link in an untrusted Antigravity workspace refuses at the workspace trust boundary', async (context) => {
  // Arrange
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: EDITORS.antigravity,
    trusted: false,
  })
  context.after(() => project.close())
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)

  // Act
  await project.clickUpdate()
  await waitUntil(
    () => project.errors.length > 0,
    'the untrusted workspace refusal',
    6_000,
  )

  // Assert
  assert.deepEqual(
    {
      errors: project.errors,
      warnings: project.warnings,
      confirmations: project.confirmations,
      chatRequests: project.chatRequests,
      markerLeft: await exists(project.markerPath),
    },
    {
      errors: [
        'Codebook could not start the Wiki update: Trust this workspace before starting the agent server.',
      ],
      warnings: [],
      confirmations: [],
      chatRequests: [],
      markerLeft: false,
    },
  )
})

// Value: protects=Devin Desktop's `/update` URI confirmation flow against over-broad host guards; fails_when=handleWikiUpdateUri skips Devin Desktop's confirmation modal; why_new=Cycle 0175 OCR review (Devin Desktop /update regression); seam=the stubbed editor URI handler; no_claim=Devin Local chat execution
test('clicking the browser Update LLM Wiki link in Devin Desktop still asks for confirmation', async (context) => {
  // Arrange
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: EDITORS.devin,
    declineConfirmation: true,
  })
  context.after(() => project.close())
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)

  // Act
  await project.clickUpdate()

  // Assert
  assert.deepEqual(
    {
      confirmations: project.confirmations,
      errors: project.errors,
      warnings: project.warnings,
      chatRequests: project.chatRequests,
    },
    {
      confirmations: ['Update this project’s LLM Wiki with the editor agent?'],
      errors: [],
      warnings: [],
      chatRequests: [],
    },
  )
})

// Value: protects=aborted queued ensureAntigravityWikiSkill never mutates or creates the shared skill file after reporting stopped; fails_when=verifyManagedAntigravitySkill runs despite isAborted() returning true; why_new=Cycle 0181 Pass 1 Codex review finding; seam=ensureAntigravityWikiSkill; no_claim=real OS locking
test('ensureAntigravityWikiSkill skips verification and deployment when already aborted before lock acquisition', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-ag-skill-abort-'))
  context.after(() => removeTestFolder(root))
  const extensionPath = join(root, 'ext')
  const storageRoot = join(root, 'storage')
  const homeRoot = join(root, 'home')

  // Act & Assert
  await assert.rejects(
    () =>
      ensureAntigravityWikiSkill({
        extensionPath,
        storageRoot,
        homeRoot,
        isAborted: () => true,
      }),
    /aborted/,
  )
  assert.equal(
    await exists(join(homeRoot, '.gemini', 'config', 'skills', 'codebook')),
    false,
  )
  assert.equal(await exists(storageRoot), false)
})

// Value: protects=Windows Wiki-only Antigravity skill refresh on extension upgrade without breaking empty Windows storage; fails_when=refreshAntigravity skips an installed skill on win32; why_new=Cycle 0181 Pass 1 Codex review finding; seam=refreshAntigravity + ensureAntigravityWikiSkill; no_claim=Windows runtime MCP bridge
test('refreshAntigravity refreshes a Wiki-only Antigravity skill on Windows after extension upgrade', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-ag-win-refresh-'))
  context.after(() => removeTestFolder(root))
  const extensionV1 = join(root, 'ext-v1')
  const extensionV2 = join(root, 'ext-v2')
  const storageRoot = join(root, 'storage')
  const homeRoot = join(root, 'home')
  const bundledSkillDirectory = join(
    __dirname,
    '..',
    '..',
    'skills',
    'codebook',
  )
  const { cp, mkdir } = await import('node:fs/promises')
  await mkdir(homeRoot, { recursive: true })
  await mkdir(storageRoot, { recursive: true })
  for (const dir of [extensionV1, extensionV2]) {
    await cp(bundledSkillDirectory, join(dir, 'skills', 'codebook'), {
      recursive: true,
    })
    await writePublisherParts(dir)
  }
  await ensureAntigravityWikiSkill({
    extensionPath: extensionV1,
    storageRoot,
    homeRoot,
    isAborted: () => false,
  })

  // Act
  const outcome = await refreshAntigravity({
    extensionPath: extensionV2,
    storageRoot,
    homeRoot,
    platform: 'win32',
    resolveNode: async () => '/unused',
  })

  // Assert
  assert.equal(outcome, 'refreshed')
  const refreshedText = await readFile(
    join(homeRoot, '.gemini', 'config', 'skills', 'codebook', 'SKILL.md'),
    'utf8',
  )
  assert.ok(refreshedText.includes('ext-v2'))
  assert.equal(refreshedText.includes('ext-v1'), false)
})

// Value: protects=pre-send cancellation wording in browser reader and editor generate notice so a run stopped before triggerSend never falsely tells the learner to stop an agent in the Agent panel; fails_when=wasRequestNeverSent is ignored by describeWikiUpdate or wikiGenerateNotice; why_new=Cycle 0181 Pass 1 Codex & Specialist review finding; seam=describeWikiUpdate + wikiGenerateNotice; no_claim=DOM layout
test('pre-send cancellation notices say nothing was sent to Antigravity Agent panel instead of advising to stop an agent', () => {
  // Arrange
  const cancelledUpdate = {
    state: 'cancelled' as const,
    host: 'antigravity' as const,
    finishedAt: '2026-12-16T14:00:00.000Z',
    site: 'kept' as const,
    wasRequestNeverSent: true as const,
    outputDirectory: '/repo/.codebook/wiki',
    outputLabel: '.codebook/wiki',
  }
  const cancelledGenerate = {
    ...cancelledUpdate,
    runKind: 'generate' as const,
  }

  // Act
  const readerDescription = describeWikiUpdate(cancelledUpdate, {
    formatTime: () => '02:00 PM',
    pathLimit: 5,
    reasonLimitChars: 240,
    msPerMinute: 60_000,
    requests: {
      generate: '/codebook Generate LLM Wiki',
      recover: '/codebook Recover LLM Wiki',
    },
    outsideOutputApprovalsNote: '',
    refusedStepAdvice: '',
    freshnessLabelPlace: 'above',
  })
  const editorNotice = wikiGenerateNotice(cancelledGenerate, () => '02:00 PM')

  // Assert
  assert.ok(readerDescription)
  assert.equal(readerDescription.lead, 'Stopped before sending')
  assert.equal(
    readerDescription.rest,
    ' at 02:00 PM. No request was sent to Antigravity’s Agent panel. The last usable site is kept.',
  )
  assert.ok(editorNotice)
  assert.equal(
    editorNotice.message,
    'LLM Wiki generation stopped at 02:00 PM before sending to Antigravity’s Agent panel; nothing was published.',
  )
  assert.deepEqual(editorNotice.actions, [])
})

// Value: protects=stalled Antigravity getCommands(true) at Generate and Update entry points releasing wikiStart cleanly on timeout so a later attempt succeeds; fails_when=preflight awaits unbounded getCommands and locks out subsequent starts; why_new=Cycle 0181 Pass 1 unanimous P1/P2 finding; seam=openProjectWithoutWiki + registered Antigravity commands; no_claim=real Jetski command latency
test('stalled Antigravity command discovery at Generate entry times out cleanly and lets a subsequent attempt succeed', async (context) => {
  // Arrange
  let shouldStall = true
  const project = await openEditorProject(context, 'antigravity', {
    constants: { ...FAST, WIKI_CHAT_SESSION_START_TIMEOUT_MS: 60 },
    getCommands: () =>
      shouldStall
        ? new Promise(() => {})
        : Promise.resolve([
            ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
            ANTIGRAVITY_ADD_CONTEXT_COMMAND,
            ANTIGRAVITY_TRIGGER_SEND_COMMAND,
          ]),
  })

  // Act: first Generate stalls during preflight command lookup and times out cleanly
  await project.runCommand(GENERATE_COMMAND)
  const firstErrors = [...project.errors]

  // Act: command registry recovers and second Generate hands off cleanly
  shouldStall = false
  await project.runCommand(GENERATE_COMMAND)

  // Assert
  assert.deepEqual(firstErrors, [
    'Codebook did not start the LLM Wiki generation: Antigravity’s Agent panel did not list editor commands within 0.06 seconds, so no request was sent. Check the Agent panel, then press Generate LLM Wiki again.',
  ])
  assert.equal(project.chatRequests.length, 1)
})

// Value: protects=browser /update confirmation output-folder drift check so changing codebook.wikiOutputDirectory while the modal is open refuses cleanly instead of updating an unconfirmed folder; fails_when=updateDeepWiki proceeds to the changed output folder without fresh confirmation; why_new=Cycle 0181 Pass 1 Red Team P1 finding; seam=handleWikiUpdateUri + updateDeepWiki; no_claim=OS protocol dispatch
test('browser Update LLM Wiki refuses cleanly when the configured Wiki output folder changes while the confirmation modal is open', async (context) => {
  // Arrange
  const outsideFolder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-ag-drift-out-')),
  )
  context.after(() => removeTestFolder(outsideFolder))
  let projectRef: Awaited<ReturnType<typeof openProjectWithoutWiki>> | undefined
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: EDITORS.antigravity,
    answerConfirmation: () => {
      // Simulate the learner changing codebook.wikiOutputDirectory while the confirmation modal is open.
      projectRef?.setOutputSetting(outsideFolder)
      return 'Update LLM Wiki'
    },
  })
  projectRef = project
  context.after(() => project.close())
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')
  const sequenceBefore = project.statusSequence()

  // Act
  await project.clickUpdate()

  // Assert: refusal is recorded against the confirmed output folder so the browser tab serving it receives the failure
  assert.equal(project.chatRequests.length, 0)
  assert.equal(project.errors.length, 1)
  assert.ok(
    project.errors[0]?.includes(
      'The Wiki output folder changed while you confirmed the update.',
    ),
  )
  const readerStatus = project.status()
  assert.equal(readerStatus.state, 'failed')
  if (readerStatus.state === 'failed') {
    assert.equal(readerStatus.outputDirectory, project.outputDirectory)
    assert.ok(
      readerStatus.reason.includes(
        'The Wiki output folder changed while you confirmed the update.',
      ),
    )
  }
  assert.ok(project.statusSequence() > sequenceBefore)
})
