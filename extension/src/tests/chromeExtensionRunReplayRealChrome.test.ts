// Real-Chrome tests of a whole run of a made-up extension, from the start of its browser to what its saved replay says. The browser, the executor, the recorder and the store are the product's; the editor's debugger is a fake one, so nothing pauses.
// Runbook: pnpm --dir extension build && node --test --test-timeout=120000 extension/dist/tests/chromeExtensionRunReplayRealChrome.test.js
import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { createChromeExtensionActionExecutor } from '../chromeExtensionActionExecutor'
import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { ChromeExtensionHistoryRecorder } from '../chromeExtensionHistoryRecorder'
import { EXTENSION_OBSERVE_SETTLE_MS } from '../constants'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { adaptExtensionReplay } from '../utils/adaptExtensionReplay'
import { describeExtensionEventRow } from '../utils/describeExtensionReplay'

import {
  EXTENSION_WORKSPACE_KEY,
  extensionHistoryHeader,
  openExtensionStore,
} from './utils/chromeExtensionHistoryFixture'
import { createRunHarness } from './utils/chromeExtensionRunHarness'
import { removeTestFolder } from './utils/removeTestFolder'
import { requireChrome } from './utils/requireChrome'

const TEST_TIMEOUT_MS = 110_000
/** Generous bound for the start of a real history while other tests load the machine. */
const HISTORY_START_BOUND_MS = 60_000

/** Makes an empty folder that goes with the test. */
async function testFolder(context: TestContext, name: string): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), `codebook-${name}-`)),
  )
  context.after(() => removeTestFolder(folder))
  return folder
}

/** Writes a made-up extension whose popup holds the given controls and runs the given script. */
async function writePopup(
  context: TestContext,
  controls: string,
  script: string,
): Promise<string> {
  const folder = await testFolder(context, 'replay-extension')
  const files = {
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Tea list',
      version: '1.0',
      permissions: ['storage'],
      action: { default_popup: 'popup.html' },
    }),
    'popup.html': `<!doctype html>${controls}<script src="popup.js"></script>\n`,
    'popup.js': script,
  }
  for (const [name, text] of Object.entries(files))
    await writeFile(join(folder, name), text)
  return folder
}

/**
 * Performs the one click of a made-up popup in a real Chrome and saves the run.
 * @returns The answer of the click, how the run ended and the events of the saved replay as the learner reads them, without their times; `undefined` for a skipped test.
 */
async function replayOfClick(
  context: TestContext,
  popup: { controls: string; script: string },
  click: Record<string, unknown>,
) {
  const chromeExecutable = await requireChrome(context)
  if (chromeExecutable === undefined) return undefined
  const folder = await writePopup(context, popup.controls, popup.script)
  const profileRoot = await testFolder(context, 'replay-profile')
  const { store } = await openExtensionStore(context)
  const kept: { recorder?: ChromeExtensionHistoryRecorder } = {}
  const harness = createRunHarness({
    resolved: await resolveChromeExtensionRun({
      repositoryRoot: folder,
      configuration: chromeExtensionConfigSchema.parse({
        version: 1,
        adapter: 'chrome-mv3-unpacked',
        book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
        extensionRoot: '.',
        surface: { kind: 'popup' },
        clicks: [click],
        stops: [{ path: 'popup.js', line: 1, context: 'page' }],
        observe: { kind: 'storage', key: 'saved' },
        acknowledgedPermissions: [],
      }),
    }),
    createExecutor: createChromeExtensionActionExecutor,
    launchBrowser: (options) =>
      launchOwnedExtensionBrowser({
        ...options,
        chromeExecutable,
        profileRoot,
      }),
    beginHistory: async (identity) => {
      const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY, identity)
      const begun = await ChromeExtensionHistoryRecorder.begin({
        start: () => store.start(header),
        describeCause: String,
        summarize: (studyId) => store.summarize(studyId),
        startBoundMs: HISTORY_START_BOUND_MS,
      })
      if ('recorder' in begun) kept.recorder = begun.recorder
      return kept.recorder
    },
    timings: {
      settleMs: EXTENSION_OBSERVE_SETTLE_MS,
      readTimeoutMs: 5_000,
      runMs: 100_000,
      setupMs: 60_000,
    },
  })
  const { run } = harness
  context.after(() => run.stop())
  await run.prepare()
  const answer = await run.click().catch((error: unknown) => error)
  await waitUntil(
    () => ['completed', 'failed'].includes(run.view().phase),
    'the run to end',
  )
  const { runFailure, observed } = run.view()
  const { recorder } = kept
  assert.ok(recorder)
  await recorder.seal({ failureCode: runFailure?.code, observed }, 5_000)
  const { studyId } = recorder.writer.header
  const { model } = adaptExtensionReplay(await store.read(studyId))
  return {
    answer,
    failureCode: runFailure?.code,
    rows: model.events
      .filter(({ type }) => type !== 'frame')
      .map((event) => {
        const { heading, body } = describeExtensionEventRow(event, model)
        return `${heading.replace(/ · [\d.]+ s$/, '')}: ${body}`
      }),
  }
}

// Value: protects=the replay of a popup that saves and closes itself, which most popups with a Save button do, says that the press went through and what was stored; fails_when=the press reads "did not finish", or the result reads as not observed; no_claim=the editor's debugger, the picture
test(
  'the replay of a popup that saves and closes itself says that the click was done and what it stored',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    // Act
    const replay = await replayOfClick(
      context,
      {
        controls: '<button id="save">Save</button>',
        script: `document.querySelector('#save').addEventListener('click', async () => {
  await chrome.storage.local.set({ saved: 'Tea' })
  window.close()
})
`,
      },
      { title: 'Save', selector: '#save' },
    )
    if (!replay) return

    // Assert
    assert.ok(typeof replay.answer === 'object' && replay.answer !== null)
    assert.equal(Reflect.get(replay.answer, 'outcome'), 'settled')
    assert.equal(replay.failureCode, 'SURFACE_LOST')
    assert.deepEqual(replay.rows, [
      'Operation 1 · Save: Click',
      `Result · changed: Observed before: nothing (the element or the stored key was missing)
Observed after: "Tea"
The value changed.`,
    ])
  },
)

// Value: protects=a password that the chat repeats in the title of its click is in no saved replay, while a name that its field shows is; fails_when=the page's own fields are not told apart before the first input; no_claim=a page that makes a plain field a password one as it gets the focus
test(
  'the replay of a sign-in names the user and hides the password that the title repeats',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    // Act
    const replay = await replayOfClick(
      context,
      {
        controls:
          '<input id="user"><input id="pw" type="password"><button id="go">Sign in</button>',
        script: `document.querySelector('#go').addEventListener('click', () => {
  chrome.storage.local.set({ saved: document.querySelector('#user').value })
})
`,
      },
      {
        title: 'Sign in as anna with river lantern',
        selector: '#go',
        inputs: [
          { selector: '#user', text: 'anna' },
          { selector: '#pw', text: 'river lantern' },
        ],
      },
    )
    if (!replay) return

    // Assert
    assert.deepEqual(replay.rows, [
      'Operation 1 · Sign in as anna with [masked]: Click',
      `Result · changed: Observed before: nothing (the element or the stored key was missing)
Observed after: "anna"
The value changed.`,
    ])
  },
)
