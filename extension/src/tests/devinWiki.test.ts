import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import {
  COPY_WIKI_RECOVERY_REQUEST_COMMAND,
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_PANEL_FOCUS_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
  LLM_WIKI_DEVIN_RESERVATION_MESSAGE,
  LLM_WIKI_DEVIN_WATCHING_MESSAGE,
  LLM_WIKI_ROW_ACTIONS,
  WIKI_DEVIN_PANEL_BUSY_SENTENCE,
  WIKI_DEVIN_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
  WIKI_DEVIN_UPDATE_RECOVERY_REQUEST,
} from '../constants'
import { startDeepWikiReader } from '../deepWikiReader'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { classifyWikiUpdateEnd } from '../utils/classifyWikiUpdateEnd'
import { describeOtherWikiWindow } from '../utils/describeOtherWikiWindow'
import { describeWikiSkillStepEnd } from '../utils/describeWikiSkillStepEnd'
import { describeWikiUpdate } from '../utils/describeWikiUpdate'
import { findUnacknowledgedWikiLeftover } from '../utils/findUnacknowledgedWikiLeftover'
import { mayWikiChatStillPublish } from '../utils/mayWikiChatStillPublish'
import { readLiveWikiUpdateMarker } from '../utils/readLiveWikiUpdateMarker'
import { readLlmWikiViewState } from '../utils/readLlmWikiViewState'
import { wikiGenerateNotice } from '../utils/wikiGenerateNotice'
import { wikiMarkerHostOf } from '../utils/wikiMarkerHostOf'
import { wikiUpdateNotice } from '../utils/wikiUpdateNotice'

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
  WIKI_CHAT_SESSION_START_TIMEOUT_MS: 120,
  WIKI_CURSOR_TERMINATION_GRACE_MS: 60,
} as const

const DEVIN_EDITOR = {
  appName: 'Devin',
  uriScheme: 'devin',
} as const

const GENERATE_COMMAND = 'codebook.generateDeepWiki'
const UPDATE_COMMAND = 'codebook.updateDeepWiki'
const CANCEL_COMMAND = 'codebook.cancelWikiRun'
const REMOVE_DEVIN_COMMAND = 'codebook.removeManagedDevinSetup'

const openDevinProject = async (
  context: TestContext,
  options: Omit<
    NonNullable<Parameters<typeof openProjectWithoutWiki>[0]>,
    'constants' | 'editorEnv'
  > = {},
) => {
  const project = await openProjectWithoutWiki({
    ...options,
    constants: FAST,
    editorEnv: DEVIN_EDITOR,
  })
  context.after(() => project.close())
  await waitUntil(
    () => project.llmWiki.contextKeys['codebook.llmWiki.state'] !== 'loading',
    'the first read of the LLM Wiki state',
    6_000,
  )
  return project
}

// Value: protects=end-to-end Generate LLM Wiki flow in Devin Desktop: prepares managed Devin skill without touching mcp_config.json or MCP, shows truthful Devin Local confirmation naming press Enter and Devin plan, runs openNewConversation(false) -> sendTextToChat(query) with /devin:codebook, writes backward-compatible marker (host: vscode, editorHost: devin), shows Devin Local watching message and status bar, detects publish, releases marker, and reports LLM Wiki generated; fails_when=any step names Copilot, omits press Enter, touches MCP config, passes wrong command args, leaves marker behind, or fails to notice publish; why_new=Cycle 0182; seam=extension.ts with real marker/watch logic; no_claim=real Devin Local execution (native QA covers live generation)
test('Generate LLM Wiki in Devin Desktop prepares the Devin skill without MCP, confirms with Devin Local press-Enter copy, prefills via Devin commands, watches, and succeeds on publish', async (context) => {
  // Arrange
  const project = await openDevinProject(context, {
    devinSkill: {
      // Simulate fresh Devin Desktop with no installed skill yet so deployDevinSkill runs after verify fails
      verify: async () => {
        throw new Error('Devin Desktop skill is not installed.')
      },
    },
  })

  // Act: start generation
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () =>
      project.executedCommands.includes(DEVIN_SEND_TEXT_TO_CHAT_COMMAND) &&
      project.visibleStatusBarTexts().length > 0 &&
      project.llmWiki.message() === LLM_WIKI_DEVIN_WATCHING_MESSAGE,
    'Devin generation prefill, watch, and LLM Wiki view update',
    6_000,
  )
  const viewMessageWhileRunning = project.llmWiki.message()
  const runningRow = project.llmWiki
    .rows()
    .find((row) => row.label === 'Generating…')
  const markerWhileRunning = JSON.parse(
    await readFile(project.markerPath, 'utf8'),
  ) as { host: string; editorHost?: string; runKind?: string }

  // Act: simulate Devin Local publishing the new Wiki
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

  // Assert: skill prepared without any MCP config touch
  assert.ok(project.skillCalls.includes('verify-devin'))
  assert.ok(project.skillCalls.includes('deploy-devin'))
  assert.equal(project.skillCalls.includes('devin-mcp-write'), false)
  assert.equal(project.skillCalls.includes('devin-mcp-refresh'), false)
  assert.equal(project.confirmations.length, 1)
  assert.match(project.confirmationDetails[0] ?? '', /Devin Local/)
  assert.match(project.confirmationDetails[0] ?? '', /Press Enter/)
  assert.doesNotMatch(project.confirmationDetails[0] ?? '', /Copilot/i)
  const devinCalls = project.executedCommandCalls.filter((call) =>
    call.name.startsWith('devin.'),
  )
  assert.deepEqual(
    devinCalls.map((call) => call.name),
    [DEVIN_NEW_CONVERSATION_COMMAND, DEVIN_SEND_TEXT_TO_CHAT_COMMAND],
  )
  assert.equal(devinCalls[0]?.argument, false)
  assert.equal(project.chatRequests.length, 1)
  assert.match(
    project.chatRequests[0]?.query ?? '',
    /^\/devin:codebook Generate the LLM Wiki for this opened repository/,
  )
  assert.equal(viewMessageWhileRunning, LLM_WIKI_DEVIN_WATCHING_MESSAGE)
  assert.match(runningRow?.description ?? '', /^Ready in Devin Local/)
  // Backward-compatible on-disk marker: host stays 'vscode' for older releases while editorHost identifies 'devin'.
  assert.equal(markerWhileRunning.host, 'vscode')
  assert.equal(markerWhileRunning.editorHost, 'devin')
  assert.equal(markerWhileRunning.runKind, 'generate')
  assert.equal(await exists(project.markerPath), false)
})

// Value: protects=browser 3A Update LLM Wiki flow in Devin Desktop (including external output confirmation with no VS Code approval wording, wrong-root refusal, already-current refusal without prefill, and statusSequence advancement); fails_when=Devin skips confirmation, prints VS Code approval wording, sends /codebook instead of /devin:codebook, prefills on already-current, or fails to succeed on publish; why_new=Cycle 0182; seam=extension.ts URI handler + reader status; no_claim=OS protocol launch
test('browser Update LLM Wiki link in Devin Desktop confirms with Devin Local copy, prefills /devin:codebook, succeeds on publish, rejects wrong-root links, and refuses already-current without prefilling', async (context) => {
  // Arrange: external output folder outside the project root
  const externalParent = await mkdtemp(join(tmpdir(), 'codebook-devin-ext-'))
  const externalOutput = join(await realpath(externalParent), 'wiki')
  context.after(() => removeTestFolder(externalParent))
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: DEVIN_EDITOR,
    outputSetting: externalOutput,
    realFreshnessCheck: true,
  })
  context.after(() => project.close())
  const updatedSourceText = 'export const invoiceTotal = 42\n'
  await mkdir(join(project.projectRoot, 'src'), { recursive: true })
  await writeFile(join(project.projectRoot, 'src/a.ts'), updatedSourceText)
  await publishGeneratedWiki(externalOutput, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')
  const sequenceBefore = project.statusSequence()

  // Act: wrong-root click is rejected before modal or Devin Local commands
  await project.clickUpdate('/other-checkout')
  await waitUntil(() => project.errors.length === 1, 'wrong-root error', 6_000)

  // Act: matching-root click confirms with Devin Local copy and prefills Devin Local
  await project.clickUpdate()
  await waitUntil(
    () => project.executedCommands.includes(DEVIN_SEND_TEXT_TO_CHAT_COMMAND),
    'Devin update prefill',
    6_000,
  )
  const runningStatus = project.status()
  const sequenceWhileRunning = project.statusSequence()

  // Publish refreshed Wiki matching current source so update succeeds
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

  // Act: clicking Update again when already current refuses cleanly without invoking sendTextToChat again
  const sendCountBeforeCurrent = project.chatRequests.length
  await project.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () => project.status().state === 'already-current',
    'already-current status',
    6_000,
  )

  // Assert
  assert.deepEqual(project.errors, [
    'Codebook could not start the Wiki update: The Wiki update link belongs to another checkout.',
  ])
  assert.deepEqual(project.confirmations, [
    'Update this project’s LLM Wiki with the editor agent?',
  ])
  assert.match(project.confirmationDetails[0] ?? '', /Devin Local/)
  assert.match(project.confirmationDetails[0] ?? '', /Press Enter/)
  assert.ok(
    (project.confirmationDetails[0] ?? '').includes(
      `Output folder: ${externalOutput}.`,
    ),
  )
  assert.doesNotMatch(project.confirmationDetails[0] ?? '', /approve each step/)
  assert.equal(runningStatus.state, 'running')
  if (runningStatus.state === 'running') {
    assert.equal(runningStatus.host, 'devin')
    assert.equal(runningStatus.isOutputOutsideProject, undefined)
  }
  assert.match(
    project.chatRequests[0]?.query ?? '',
    /^\/devin:codebook Update LLM Wiki for this opened repository\./,
  )
  assert.ok(sequenceWhileRunning > sequenceBefore)
  assert.ok(sequenceAfterSuccess > sequenceWhileRunning)
  assert.equal(project.chatRequests.length, sendCountBeforeCurrent)
})

// Value: protects=truthful degradation when a Devin Desktop build omits openNewConversation or sendTextToChat: Generate, Command Palette Update, and browser /update all refuse cleanly before modal confirmation, leave no marker, and name the missing command and /devin:codebook prompt; fails_when=confirmation opens or marker is claimed despite missing Devin commands; why_new=Cycle 0182; seam=extension.ts; no_claim=future Devin Desktop builds
test('missing Devin Local commands refuse Generate, Command Palette Update, and browser /update before confirmation without claiming a marker', async (context) => {
  // Arrange
  const project = await openDevinProject(context, {
    missingEditorCommands: [DEVIN_SEND_TEXT_TO_CHAT_COMMAND],
  })

  // Act: Generate refuses before modal confirmation
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(() => project.errors.length === 1, 'generate refusal', 6_000)

  // Arrange published Wiki, then test browser /update and Command Palette Update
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
    /does not expose the Devin Local commands Codebook needs \(devin\.sendTextToChat\)\. Open Devin Local and ask it: \/devin:codebook Generate the LLM Wiki for this project/,
  )
  assert.match(
    project.errors[1] ?? '',
    /does not expose the Devin Local commands Codebook needs \(devin\.sendTextToChat\)\. Open Devin Local and ask it: \/devin:codebook Update LLM Wiki for this project/,
  )
  assert.ok(seqAfterBrowserRefusal > seqBeforeUpdate)
  assert.equal(project.status().state, 'failed')
})

// Value: protects=Stop/Reload reservation semantics and backward-compatible marker encoding in Devin Desktop (Amendments 1 & 5): aborting BEFORE sendTextToChat releases the marker cleanly; stopping or closing AFTER sendTextToChat preserves the bounded disk reservation (host: vscode, editorHost: devin) across closeWindow(), and a second window displays Waiting for Devin Local / Devin Desktop / Devin Local (never VS Code); legacy 0181 markers without editorHost and unknown future editorHost values parse safely without crashing; fails_when=pre-send cancel leaves a reservation, post-send close deletes reservation, or second window falls back to VS Code wording; why_new=Cycle 0182 plan review amendments 1 & 5; seam=two real extension windows + readLiveWikiUpdateMarker; no_claim=real OS process reload
test('closing a Devin Desktop window after sendTextToChat preserves its backward-compatible disk reservation and Devin Local wording, whereas cancelling before sendTextToChat releases the marker', async (context) => {
  // Part A: aborting BEFORE sendTextToChat (while openNewConversation is pending) releases the marker cleanly
  let releaseBeforePrefill: (() => void) | undefined
  const blockedOpenConversation = new Promise<void>((resolve) => {
    releaseBeforePrefill = resolve
  })
  const projectBeforePrefill = await openDevinProject(context, {
    editorCommand: async (name) => {
      if (name === DEVIN_NEW_CONVERSATION_COMMAND) await blockedOpenConversation
    },
  })
  const startPromise = projectBeforePrefill.runCommand(GENERATE_COMMAND)
  await waitUntil(
    () =>
      projectBeforePrefill.executedCommands.includes(
        DEVIN_NEW_CONVERSATION_COMMAND,
      ),
    'openNewConversation reached',
    6_000,
  )
  await projectBeforePrefill.runCommand(CANCEL_COMMAND)
  releaseBeforePrefill?.()
  await startPromise
  await waitUntil(
    async () => !(await exists(projectBeforePrefill.markerPath)),
    'marker removed on pre-prefill cancel',
    6_000,
  )
  assert.equal(await exists(projectBeforePrefill.markerPath), false)
  assert.equal(projectBeforePrefill.chatRequests.length, 0)
  assert.ok(
    projectBeforePrefill.notices.some((notice) =>
      notice.includes('before placing a request in Devin Local'),
    ),
  )

  // Part B: closing AFTER sendTextToChat preserves bounded reservation on disk across closeWindow()
  const projectAfterPrefill = await openDevinProject(context)
  await publishGeneratedWiki(
    projectAfterPrefill.outputDirectory,
    projectAfterPrefill.projectRoot,
  )
  await projectAfterPrefill.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () =>
      projectAfterPrefill.executedCommands.includes(
        DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
      ) && projectAfterPrefill.visibleStatusBarTexts().length > 0,
    'Devin watch started',
    6_000,
  )
  await projectAfterPrefill.closeWindow()
  assert.equal(await exists(projectAfterPrefill.markerPath), true)
  const reservationOnDisk = JSON.parse(
    await readFile(projectAfterPrefill.markerPath, 'utf8'),
  ) as { host: string; editorHost?: string; watchEndedAtMs?: number }
  assert.equal(reservationOnDisk.host, 'vscode')
  assert.equal(reservationOnDisk.editorHost, 'devin')
  assert.equal(typeof reservationOnDisk.watchEndedAtMs, 'number')

  // Second Devin window opened on the same project reads Waiting for Devin Local and LLM_WIKI_DEVIN_RESERVATION_MESSAGE
  const secondWindow = await openWikiUpdateWindow({
    projectRoot: projectAfterPrefill.projectRoot,
    constants: FAST,
    editorEnv: DEVIN_EDITOR,
    openReader: false,
  })
  context.after(() => secondWindow.close())
  await waitUntil(
    () =>
      secondWindow.llmWiki
        .rows()
        .some((row) => row.label === 'Waiting for Devin Local'),
    'Waiting for Devin Local row in second window',
    6_000,
  )
  const reservationRow = secondWindow.llmWiki
    .rows()
    .find((row) => row.label === 'Waiting for Devin Local')
  assert.equal(
    secondWindow.llmWiki.message(),
    LLM_WIKI_DEVIN_RESERVATION_MESSAGE,
  )
  assert.match(reservationRow?.tooltip ?? '', /Devin Desktop/)
  assert.match(reservationRow?.tooltip ?? '', /Open Chat focuses Devin Local/)
  assert.doesNotMatch(reservationRow?.tooltip ?? '', /VS Code/)

  // Verify Open Chat inline action focuses Devin Local via windsurf.cascadePanel.focus, and Copy Recovery Request copies /devin:codebook
  await secondWindow.runCommand(LLM_WIKI_ROW_ACTIONS['open-chat'].command)
  await secondWindow.runCommand(COPY_WIKI_RECOVERY_REQUEST_COMMAND)
  assert.ok(secondWindow.executedCommands.includes(DEVIN_PANEL_FOCUS_COMMAND))
  assert.equal(
    secondWindow.executedCommands.includes('workbench.action.chat.open'),
    false,
  )
  assert.deepEqual(secondWindow.clipboard, [WIKI_DEVIN_UPDATE_RECOVERY_REQUEST])

  // Part C: backward-compatible marker parsing for legacy 0181 markers (no editorHost) and unknown future editorHost values
  const markerDir = await mkdtemp(join(tmpdir(), 'codebook-devin-marker-'))
  context.after(() => removeTestFolder(markerDir))
  const legacyOutput = join(markerDir, 'legacy')
  const futureOutput = join(markerDir, 'future')
  const nowMs = Date.now()
  await writeFile(
    `${legacyOutput}.update-run.json`,
    JSON.stringify({
      pid: process.pid,
      windowId: 'other-window',
      host: 'vscode',
      startedAtMs: nowMs - 1_000,
      watchEndedAtMs: nowMs - 500,
    }),
  )
  await writeFile(
    `${futureOutput}.update-run.json`,
    JSON.stringify({
      pid: process.pid,
      windowId: 'other-window',
      host: 'vscode',
      editorHost: 'future-editor',
      startedAtMs: nowMs - 1_000,
      watchEndedAtMs: nowMs - 500,
    }),
  )
  const legacyLook = await readLiveWikiUpdateMarker(legacyOutput, 'own', {
    nowMs,
  })
  const futureLook = await readLiveWikiUpdateMarker(futureOutput, 'own', {
    nowMs,
  })
  assert.equal(legacyLook.kind, 'live')
  assert.equal(futureLook.kind, 'live')
  if (legacyLook.kind === 'live') {
    assert.equal(legacyLook.heldBy.editorHost, undefined)
    assert.equal(wikiMarkerHostOf(legacyLook.heldBy), 'vscode')
  }
  if (futureLook.kind === 'live') {
    assert.equal(futureLook.heldBy.editorHost, undefined)
    assert.equal(wikiMarkerHostOf(futureLook.heldBy), 'vscode')
  }
})

// Value: protects=Amendment 1 deferred sendTextToChat panel-guard hold and Amendment 4 first-use Browser Q&A skill prep + question prefill: while a previously invoked sendTextToChat promise has not yet settled after Stop, the Devin Local guard stays busy and rejects concurrent Browser Q&A with WIKI_DEVIN_PANEL_BUSY_SENTENCE; once settled, first-use Browser Q&A prepares ~/.config/devin/skills/codebook/SKILL.md, prefills /devin:codebook preserving literal /codebook inside the question, and surfaces skill conflicts cleanly without opening a conversation; fails_when=panel guard releases early before sendTextToChat settles, Q&A skips skill prep, Q&A rewrites /codebook inside user question, or conflict still opens Devin Local; why_new=Cycle 0182 plan review amendments 1, 4 & 6; seam=extension.ts reader question callback + panel guard; no_claim=real Devin Local composer UI
test('deferred sendTextToChat keeps the Devin Local guard busy after Stop until settled, and first-use Browser Q&A prepares the Devin skill and prefills /devin:codebook without rewriting literal /codebook', async (context) => {
  // Arrange
  let releaseDeferredSend: (() => void) | undefined
  let shouldHoldSend = true
  const project = await openDevinProject(context, {
    editorCommand: (name) => {
      if (name === DEVIN_SEND_TEXT_TO_CHAT_COMMAND && shouldHoldSend)
        return new Promise<void>((resolve) => {
          releaseDeferredSend = resolve
        })
      return undefined
    },
  })
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  await project.runCommand('codebook.openDeepWiki')

  // Act: start Update so sendTextToChat hangs, then Stop watching before sendTextToChat settles
  const updatePromise = project.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () => releaseDeferredSend !== undefined,
    'sendTextToChat invoked and pending',
    6_000,
  )
  await project.runCommand(CANCEL_COMMAND)
  await updatePromise

  // Because sendTextToChat was invoked before Stop, the reservation stays on disk AND the panel guard remains held until sendTextToChat settles
  assert.equal(await exists(project.markerPath), true)
  await assert.rejects(
    () => project.askReaderQuestion('How does /codebook work here?'),
    {
      message: WIKI_DEVIN_PANEL_BUSY_SENTENCE,
    },
  )

  // Release the hung sendTextToChat promise; now first-use Browser Q&A prepares the Devin skill and prefills Devin Local cleanly
  shouldHoldSend = false
  releaseDeferredSend?.()
  await new Promise((resolve) => setImmediate(resolve))
  const skillCallsBeforeQa = project.skillCalls.length
  const qaResult = await project.askReaderQuestion(
    'How does /codebook route requests?',
  )

  // Assert
  assert.deepEqual(qaResult, {
    handoff:
      'Devin Desktop exposes no model to the Wiki reader. Your question is ready in Devin Local. Send it there for a source-cited answer.',
  })
  assert.ok(
    project.skillCalls.slice(skillCallsBeforeQa).includes('verify-devin'),
  )
  const qaQuery = project.chatRequests[project.chatRequests.length - 1]?.query
  assert.match(
    qaQuery ?? '',
    /^\/devin:codebook Answer this repository question/,
  )
  assert.ok(
    (qaQuery ?? '').includes('Question: "How does /codebook route requests?"'),
  )

  // First-use Browser Q&A skill conflict fails cleanly without opening Devin Local
  const conflictProject = await openDevinProject(context, {
    devinSkill: {
      verify: async () => {
        throw new Error('skill missing')
      },
      deploy: async () => {
        throw new Error(
          'Devin Desktop skill already exists and was edited by hand.',
        )
      },
    },
  })
  await publishGeneratedWiki(
    conflictProject.outputDirectory,
    conflictProject.projectRoot,
  )
  await conflictProject.runCommand('codebook.openDeepWiki')
  await assert.rejects(
    () => conflictProject.askReaderQuestion('Where is auth handled?'),
    {
      message: 'Devin Desktop skill already exists and was edited by hand.',
    },
  )
  assert.equal(
    conflictProject.executedCommands.includes(DEVIN_NEW_CONVERSATION_COMMAND),
    false,
  )
  assert.equal(
    conflictProject.executedCommands.includes(DEVIN_SEND_TEXT_TO_CHAT_COMMAND),
    false,
  )
})

// Value: protects=Amendment 3 dedicated Wiki-only Devin skill refresh on activation when no full MCP setup is saved: refreshes via verifyManagedDevinSkill when an owned skill receipt exists (without reading/writing mcp_config.json or starting MCP), never installs a removed/missing skill, skips remote windows, and logs edited-skill failures without crashing activation; fails_when=activation skips Wiki-only refresh, installs when receipt is absent, touches MCP config, or runs in remote windows; why_new=Cycle 0182 plan review amendment 3; seam=extension.ts activation + wikiUpdateWindow devinSkill stub; no_claim=real ~/.config/devin filesystem
test('Devin Desktop activation refreshes an installed Wiki-only skill without touching MCP, skips missing/remote skills, and logs edited-skill errors cleanly', async (context) => {
  // Case 1: installed Wiki-only skill refreshes on load without MCP config touch or deploy
  const installedWindow = await openDevinProject(context, {
    devinSkill: {
      hasInstalled: async () => true,
    },
  })
  await waitUntil(
    () => installedWindow.skillCalls.includes('verify-devin'),
    'Wiki-only Devin skill verified at activation',
    6_000,
  )
  assert.equal(installedWindow.skillCalls.includes('deploy-devin'), false)
  assert.equal(installedWindow.skillCalls.includes('devin-mcp-write'), false)
  assert.equal(installedWindow.skillCalls.includes('devin-mcp-refresh'), false)

  // Case 2: absent/removed skill receipt neither verifies nor deploys
  const removedWindow = await openDevinProject(context, {
    devinSkill: {
      hasInstalled: async () => false,
    },
  })
  await waitUntil(
    () => removedWindow.skillCalls.includes('has-installed-devin'),
    'receipt checked at activation',
    6_000,
  )
  assert.equal(removedWindow.skillCalls.includes('verify-devin'), false)
  assert.equal(removedWindow.skillCalls.includes('deploy-devin'), false)

  // Case 3: remote Devin Desktop window refuses cleanly before even checking the receipt
  const remoteWindow = await openDevinProject(context, {
    remoteName: 'ssh-remote',
    devinSkill: {
      hasInstalled: async () => true,
    },
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(remoteWindow.skillCalls.includes('has-installed-devin'), false)
  assert.equal(remoteWindow.skillCalls.includes('verify-devin'), false)

  // Case 4: manually edited skill writes one Output line without crashing activation
  const editedWindow = await openDevinProject(context, {
    devinSkill: {
      hasInstalled: async () => true,
      verify: async () => {
        throw new Error('Devin Desktop skill was edited after setup.')
      },
    },
  })
  await waitUntil(
    () =>
      editedWindow.outputLines.some((line) =>
        line.includes(
          'Codebook did not refresh its Devin Desktop skill: Devin Desktop skill was edited after setup.',
        ),
      ),
    'edited Devin skill logged to Output',
    6_000,
  )
  assert.equal(editedWindow.skillCalls.includes('deploy-devin'), false)
})

// Value: protects=Remove Devin Desktop Setup coordination with an in-flight Devin Wiki skill step so the skill step stops before removal deletes the managed skill, and leaves setup untouched if the skill step hangs past grace; fails_when=Remove Devin Desktop Setup ignores wikiSkillStepStop or removes while a skill step is still running; why_new=Cycle 0182; seam=extension.ts skill step coordination; no_claim=real ~/.config/devin filesystem
test('Remove Devin Desktop Setup aborts an in-flight Devin Wiki skill step before removing, and refuses cleanly if the step hangs past grace', async (context) => {
  // Part A: skill step settles promptly -> removal proceeds
  let releaseSkillStep: (() => void) | undefined
  const project = await openDevinProject(context, {
    devinSkill: {
      verify: () =>
        new Promise<void>((resolve) => {
          releaseSkillStep = resolve
        }),
    },
  })
  const generateResult = project
    .runCommand(GENERATE_COMMAND)
    .catch((error: unknown) => error)
  await waitUntil(
    () => releaseSkillStep !== undefined,
    'Devin skill step started',
    6_000,
  )
  const removePromise = project.runCommand(REMOVE_DEVIN_COMMAND)
  releaseSkillStep?.()
  const [generateError] = await Promise.all([generateResult, removePromise])
  assert.ok(generateError instanceof Error)
  assert.match(
    generateError.message,
    /The LLM Wiki generation was cancelled at .+ while Codebook readied the Devin Desktop skill; no agent was started\./,
  )
  assert.ok(project.skillCalls.includes('remove-devin'))
  assert.equal(await exists(project.markerPath), false)

  // Part B: skill step hangs past grace -> removal warns and removes nothing
  let releaseHungStep: (() => void) | undefined
  const hungProject = await openDevinProject(context, {
    devinSkill: {
      verify: () =>
        new Promise<void>((resolve) => {
          releaseHungStep = resolve
        }),
    },
  })
  const hungGenerate = hungProject
    .runCommand(GENERATE_COMMAND)
    .catch((error: unknown) => error)
  await waitUntil(
    () => releaseHungStep !== undefined,
    'hung Devin skill step started',
    6_000,
  )
  await hungProject.runCommand(REMOVE_DEVIN_COMMAND)
  assert.ok(
    hungProject.warnings.includes(
      WIKI_DEVIN_SKILL_REMOVAL_STEP_RUNNING_SENTENCE,
    ),
  )
  assert.equal(hungProject.skillCalls.includes('remove-devin'), false)
  releaseHungStep?.()
  const hungGenerateError = await hungGenerate
  assert.ok(hungGenerateError instanceof Error)
  assert.match(
    hungGenerateError.message,
    /The LLM Wiki generation was cancelled at .+ while Codebook readied the Devin Desktop skill; no agent was started\./,
  )
})

// Value: protects=all Devin Desktop wording surfaces (describeWikiUpdate, wikiUpdateNotice, wikiGenerateNotice, classifyWikiUpdateEnd, describeOtherWikiWindow, findUnacknowledgedWikiLeftover, describeWikiSkillStepEnd, readLlmWikiViewState, mayWikiChatStillPublish, and deepWikiReader's codebook-qa.js recoveryRequest); fails_when=any Devin Desktop surface leaks "VS Code", "Copilot", or plain "/codebook Recover" instead of Devin Local / Devin Desktop / /devin:codebook; why_new=Cycle 0182; seam=pure helpers + real deepWikiReader HTTP server; no_claim=browser rendering
test('Devin Desktop status, notice, leftover, view, and browser reader wording consistently name Devin Local, Devin Desktop, and /devin:codebook', async (context) => {
  // Arrange
  const wording = {
    formatTime: () => '21:10',
    pathLimit: 3,
    reasonLimitChars: 200,
    msPerMinute: 60_000,
    recoveryRequest: WIKI_DEVIN_UPDATE_RECOVERY_REQUEST,
    outsideOutputApprovalsNote: 'outside-note',
    refusedStepAdvice: 'refused-advice',
    freshnessLabelPlace: 'above',
  }
  const output = {
    outputDirectory: '/repo/.codebook/wiki',
    outputLabel: '.codebook/wiki',
  }

  // Act & Assert: describeWikiUpdate for running, pre-send cancel, post-send cancel, timeout, conflict
  const running = describeWikiUpdate(
    {
      state: 'running',
      host: 'devin',
      startedAt: '2026-12-17T12:10:00.000Z',
      timeoutMs: 900_000,
      candidateStaged: false,
      ...output,
    },
    wording,
  )
  assert.equal(running?.lead, 'Updating LLM Wiki…')
  assert.match(
    running?.rest ?? '',
    /Ready in Devin Local.*press Enter in Devin Local to start it/,
  )

  const stoppedPreSend = describeWikiUpdate(
    {
      state: 'cancelled',
      host: 'devin',
      finishedAt: '2026-12-17T12:10:00.000Z',
      site: 'kept',
      wasRequestNeverSent: true,
      ...output,
    },
    wording,
  )
  assert.equal(stoppedPreSend?.lead, 'Stopped before sending')
  assert.match(stoppedPreSend?.rest ?? '', /Nothing was placed in Devin Local/)

  const stoppedPostSend = describeWikiUpdate(
    {
      state: 'cancelled',
      host: 'devin',
      finishedAt: '2026-12-17T12:10:00.000Z',
      site: 'kept',
      ...output,
    },
    wording,
  )
  assert.equal(stoppedPostSend?.lead, 'Stopped watching')
  assert.match(
    stoppedPostSend?.rest ?? '',
    /Devin Local may still publish if the request is running or if you press Enter on that draft later/,
  )

  const timedOut = describeWikiUpdate(
    {
      state: 'timed-out',
      host: 'devin',
      finishedAt: '2026-12-17T12:10:00.000Z',
      timeoutMs: 900_000,
      site: 'kept',
      ...output,
    },
    wording,
  )
  assert.equal(timedOut?.lead, 'No new site appeared')
  assert.match(timedOut?.rest ?? '', /Check Devin Local: press Enter/)

  const conflictMissingPage = wikiUpdateNotice(
    {
      state: 'conflict',
      host: 'devin',
      finishedAt: '2026-12-17T12:10:00.000Z',
      paths: ['index.html'],
      cause: 'missing-page',
      site: 'kept',
      ...output,
    },
    () => '21:10',
  )
  assert.match(
    conflictMissingPage?.message ?? '',
    /\/devin:codebook Generate the LLM Wiki for this project/,
  )

  const conflictRecovery = wikiUpdateNotice(
    {
      state: 'conflict',
      host: 'devin',
      finishedAt: '2026-12-17T12:10:00.000Z',
      paths: ['codebook-wiki.json'],
      cause: 'edited-manifest',
      site: 'kept',
      ...output,
    },
    () => '21:10',
  )
  assert.match(
    conflictRecovery?.message ?? '',
    /\/devin:codebook Recover the unfinished LLM Wiki publish for this project/,
  )

  // wikiGenerateNotice
  const genCancelled = wikiGenerateNotice(
    {
      state: 'cancelled',
      runKind: 'generate',
      host: 'devin',
      finishedAt: '2026-12-17T12:10:00.000Z',
      site: 'kept',
      ...output,
    },
    () => '21:10',
  )
  assert.match(
    genCancelled?.message ?? '',
    /Devin Local may still publish if the request is running or sent later/,
  )

  // classifyWikiUpdateEnd
  const unexplainedUpdate = classifyWikiUpdateEnd({
    host: 'devin',
    cancelled: false,
    timedOut: false,
    tokenAtStart: 'a@1',
    tokenAtEnd: 'a@1',
    publicationAtStart: 'a@7',
    publicationAtEnd: 'a@7',
    published: undefined,
    uncoveredAtStart: [],
    blockingPaths: [],
    failure: undefined,
  })
  assert.equal(unexplainedUpdate.state, 'failed')
  if (unexplainedUpdate.state === 'failed')
    assert.match(unexplainedUpdate.reason, /^Devin Local finished/)

  // Other window, leftover, skill step, mayWikiChatStillPublish, cross-editor reservation view
  assert.match(
    describeOtherWikiWindow({
      pid: 42,
      windowId: 'w2',
      host: 'vscode',
      editorHost: 'devin',
      startedAtMs: 1_790_000_000_000,
    }),
    /Devin Desktop/,
  )
  const leftover = await findUnacknowledgedWikiLeftover(
    '/repo/.codebook/wiki',
    {
      nowMs: 1_790_000_010_000,
      watchTimeoutMs: 900_000,
      otherWindow: {
        pid: 42,
        windowId: 'w2',
        host: 'vscode',
        editorHost: 'devin',
        startedAtMs: 1_790_000_000_000,
        watchEndedAtMs: 1_790_000_005_000,
      },
      lastRun: undefined,
      acknowledged: [],
      listCandidates: async () => [],
    },
  )
  assert.match(leftover?.reason ?? '', /^Devin Local another editor window/)
  assert.match(leftover?.reason ?? '', /If that session was stopped/)
  assert.match(
    describeWikiSkillStepEnd('stopped', 'generate', 30_000, '21:10', 'devin'),
    /Devin Desktop skill/,
  )
  assert.equal(mayWikiChatStillPublish('devin', 'cancelled', true, false), true)

  const crossHostView = readLlmWikiViewState(
    {
      kind: 'ready',
      host: 'vscode',
      projectRoot: '/repo',
      repositoryName: 'repo',
      outputLabel: '.codebook/wiki',
      outputDirectory: '/repo/.codebook/wiki',
      nowMs: 1_790_000_010_000,
      reservation: {
        kind: 'update',
        host: 'devin',
        startedAtMs: 1_790_000_000_000,
        retryAtMs: 1_790_000_900_000,
      },
    },
    { formatTime: () => '21:10', formatDate: () => 'Dec 17' },
  )
  assert.equal(crossHostView.message, LLM_WIKI_DEVIN_RESERVATION_MESSAGE)
  assert.equal(crossHostView.rows[0]?.label, 'Waiting for Devin Local')
  assert.deepEqual(crossHostView.rows[0]?.actions, [])
  assert.match(
    crossHostView.rows[0]?.tooltip ?? '',
    /Open Devin Local in Devin Desktop/,
  )

  // deepWikiReader codebook-qa.js served for 'devin' carries /devin:codebook recoveryRequest
  const repoDir = await mkdtemp(join(tmpdir(), 'codebook-devin-reader-'))
  context.after(() => removeTestFolder(repoDir))
  const canonicalRepo = await realpath(repoDir)
  const wikiOut = join(canonicalRepo, '.codebook', 'wiki')
  await publishGeneratedWiki(wikiOut, canonicalRepo)
  const reader = await startDeepWikiReader(
    wikiOut,
    canonicalRepo,
    async () => ({ handoff: 'ok' }),
    'devin',
  )
  context.after(() => reader.close())
  const scriptUrl = new URL('codebook-qa.js', reader.url)
  const response = await fetch(scriptUrl)
  const scriptText = await response.text()
  assert.equal(response.status, 200)
  assert.ok(scriptText.includes(WIKI_DEVIN_UPDATE_RECOVERY_REQUEST))
})
