import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  exists,
  openProjectWithoutWiki,
  publishGeneratedWiki,
} from './utils/openProjectWithoutWiki'

const HOST_KEY = 'codebook.host'
const GENERATE_COMMAND = 'codebook.generateDeepWiki'
const UPDATE_COMMAND = 'codebook.updateDeepWiki'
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
) {
  const project = await openProjectWithoutWiki({
    constants: FAST,
    editorEnv: EDITORS[editor],
  })
  context.after(() => project.close())
  await waitUntil(
    () => project.llmWiki.contextKeys['codebook.llmWiki.state'] !== 'loading',
    'the first read of the LLM Wiki state',
    6_000,
  )
  return project
}

// Value: protects=the LLM Wiki welcome row each editor shows (`codebook.host` picks it): Antigravity gets its own row, and VS Code, Cursor and Devin Desktop keep the values their rows were chosen by; fails_when=an Antigravity window keeps the VS Code value (its welcome then names Copilot Chat), or another editor's value changes; no_claim=the welcome text (the manifest test reads it); seam=the stubbed editor's context keys
test('the LLM Wiki view sets its host key to antigravity in Antigravity and keeps vscode, cursor and vscode for VS Code, Cursor and Devin Desktop', async (context) => {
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
    devin: 'vscode',
    antigravity: 'antigravity',
  })
})

// Value: protects=a learner in Antigravity is never sent to Copilot Chat, which that editor does not have: Generate LLM Wiki from the Command Palette refuses at once and says how to ask the Agent panel; fails_when=the command asks for the confirmation, claims a marker, or hands a request to a Copilot Chat session; no_claim=what the Agent panel does with the request (a later cycle builds the hand-over); seam=the stubbed editor
test('Generate LLM Wiki in Antigravity refuses at once and tells the learner to ask the Agent panel, with no confirmation, no chat request and no marker', async (context) => {
  // Arrange
  const project = await openEditorProject(context, 'antigravity')

  // Act
  await project.runCommand(GENERATE_COMMAND)
  await waitUntil(() => project.errors.length > 0, 'the refusal', 6_000)

  // Assert
  assert.deepEqual(
    {
      errors: project.errors,
      confirmations: project.confirmations,
      chatRequests: project.chatRequests,
      markerLeft: await exists(project.markerPath),
    },
    {
      errors: [
        "Codebook did not start the LLM Wiki generation: Codebook does not hand the LLM Wiki to Antigravity's Agent panel yet. Open the Agent panel and ask it: /codebook Generate the LLM Wiki for this project",
      ],
      confirmations: [],
      chatRequests: [],
      markerLeft: false,
    },
  )
})

// Value: protects=the same for Update LLM Wiki (its row action, the reader's button and the Command Palette), which would otherwise run the Copilot hand-over; fails_when=the update claims a marker, hands a request to a chat, or says nothing the learner can act on; no_claim=the reader page's wording of the failed state (the update state tests read it); seam=the stubbed editor, a hand-written publication
test('Update LLM Wiki in Antigravity refuses at once, tells the learner to ask the Agent panel, and leaves the Wiki and the marker as they were', async (context) => {
  // Arrange
  const project = await openEditorProject(context, 'antigravity')
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)
  const manifestBefore = await readFile(
    `${project.outputDirectory}/codebook-wiki.json`,
    'utf8',
  )

  // Act
  await project.runCommand(UPDATE_COMMAND)
  await waitUntil(
    () => project.errors.length + project.warnings.length > 0,
    'the refusal',
    6_000,
  )

  // Assert
  assert.deepEqual(
    {
      shown: [...project.errors, ...project.warnings].map((sentence) =>
        sentence.replace(/at \d{1,2}:\d{2}(?:\s[AP]M)?/, 'at HH:MM'),
      ),
      chatRequests: project.chatRequests,
      markerLeft: await exists(project.markerPath),
      manifestKept:
        (await readFile(
          `${project.outputDirectory}/codebook-wiki.json`,
          'utf8',
        )) === manifestBefore,
    },
    {
      shown: [
        "Update failed at HH:MM: Codebook does not hand the LLM Wiki to Antigravity's Agent panel yet. Open the Agent panel and ask it: /codebook Update LLM Wiki for this project. The last usable site is kept.",
      ],
      chatRequests: [],
      markerLeft: false,
      manifestKept: true,
    },
  )
})

// Value: protects=a learner in Antigravity clicking the browser Update LLM Wiki link (`antigravity-ide://laststance.codebook/update?root=...`) from seeing a misleading Copilot Chat confirmation modal before being refused, while still rejecting links from another checkout; fails_when=the URI handler asks for modal confirmation before antigravityWikiRefusal runs, or skips the project-root check; why_new=Cycle 0175 plan review (Codex finding on handleUri /update path); seam=the stubbed editor URI handler; no_claim=the OS protocol prompt (native QA covers browser-to-Antigravity dispatch)
test('clicking the browser Update LLM Wiki link in Antigravity refuses at once without showing a confirmation modal, while a wrong-root link still fails as another checkout', async (context) => {
  // Arrange
  const project = await openEditorProject(context, 'antigravity')
  await publishGeneratedWiki(project.outputDirectory, project.projectRoot)

  // Act: matching-root click routes directly to the truthful Agent-panel refusal with zero modal confirmation
  await project.clickUpdate()
  await waitUntil(
    () => project.errors.length + project.warnings.length > 0,
    'the browser update refusal',
    6_000,
  )
  const matchingShown = [...project.errors, ...project.warnings].map(
    (sentence) => sentence.replace(/at \d{1,2}:\d{2}(?:\s[AP]M)?/, 'at HH:MM'),
  )
  const confirmationsAfterMatching = [...project.confirmations]

  // Act: wrong-root click still refuses as another checkout with zero confirmation
  const errorsBeforeWrongRoot = project.errors.length
  await project.clickUpdate('/other-checkout')
  await waitUntil(
    () => project.errors.length > errorsBeforeWrongRoot,
    'the wrong-root refusal',
    6_000,
  )

  // Assert
  assert.deepEqual(
    {
      matchingShown,
      confirmationsAfterMatching,
      wrongRootErrors: project.errors.slice(errorsBeforeWrongRoot),
      confirmationsAfterWrongRoot: project.confirmations,
      chatRequests: project.chatRequests,
      markerLeft: await exists(project.markerPath),
    },
    {
      matchingShown: [
        "Update failed at HH:MM: Codebook does not hand the LLM Wiki to Antigravity's Agent panel yet. Open the Agent panel and ask it: /codebook Update LLM Wiki for this project. The last usable site is kept.",
      ],
      confirmationsAfterMatching: [],
      wrongRootErrors: [
        'Codebook could not start the Wiki update: The Wiki update link belongs to another checkout.',
      ],
      confirmationsAfterWrongRoot: [],
      chatRequests: [],
      markerLeft: false,
    },
  )
})

// Value: protects=workspace trust enforcement for Antigravity `/update` URI clicks; fails_when=antigravityWikiRefusal runs before requireWorkspace so an untrusted Antigravity workspace skips the trust boundary; why_new=Cycle 0175 OCR review (untrusted workspace /update coverage); seam=the stubbed editor URI handler; no_claim=OS protocol dispatch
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

// Value: protects=Devin Desktop's `/update` URI confirmation flow against over-broad host guards when Antigravity skips confirmation; fails_when=handleWikiUpdateUri branches on non-VSCode/Cursor hosts instead of antigravityWikiRefusal so Devin Desktop skips its confirmation modal; why_new=Cycle 0175 OCR review (Devin Desktop /update regression); seam=the stubbed editor URI handler; no_claim=Devin Local chat execution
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
