// Real-Chrome tests of the extension's button in the toolbar, over a page of the extension and over a page with its content script, and of a drag in a real popup.
// Runbook: pnpm --dir extension build && node --test --test-timeout=120000 extension/dist/tests/extensionToolbarRealChrome.test.js
import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { createChromeExtensionActionExecutor } from '../chromeExtensionActionExecutor'
import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import type {
  ExtensionToolbarButton,
  ResolvedExtensionClick,
} from '../chromeExtensionContracts'
import { ExtensionPauseSet } from '../chromeExtensionPauseSet'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import {
  readCdpString,
  readCdpTargets,
} from '../runtimeSupport/utils/cdpFieldReaders'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startContentScriptHostServer } from '../utils/startContentScriptHostServer'

import { dragOf, failureOf, openPause } from './utils/gestureHarness'
import { openOwnSurface } from './utils/openOwnSurface'
import { removeTestFolder } from './utils/removeTestFolder'
import { requireChrome } from './utils/requireChrome'

const TEST_TIMEOUT_MS = 110_000

/** The press of the button, as the chat declares it. */
const PRESS: ResolvedExtensionClick = {
  index: 1,
  title: 'Press the button',
  kind: 'toolbar',
  inputs: [],
}

/** Writes down each press with the address of the tab that it came with. */
const NOTING_WORKER = `chrome.action.onClicked.addListener(async (tab) => {
  const { presses = [] } = await chrome.storage.local.get('presses')
  await chrome.storage.local.set({ presses: [...presses, tab.url.split('/').at(-1)] })
})
`

/** Writes a made-up extension with a button and no popup. */
async function writeButtonExtension(
  context: TestContext,
  files: Record<string, string>,
  manifest: Record<string, unknown>,
): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-button-extension-')),
  )
  context.after(() => removeTestFolder(folder))
  const all: Record<string, string> = {
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Button',
      version: '1.0',
      permissions: ['tabs', 'storage'],
      action: {},
      background: { service_worker: 'worker.js' },
      ...manifest,
    }),
    'list.html': '<h1>List</h1><script src="list.js"></script>\n',
    'list.js': "document.title = 'List'\n",
    'worker.js': NOTING_WORKER,
    ...files,
  }
  for (const [name, text] of Object.entries(all))
    await writeFile(join(folder, name), text)
  return folder
}

/** Opens the surface of a made-up extension as a run does, with the run's executor over it. */
async function openSurface(
  context: TestContext,
  chromeExecutable: string,
  {
    files = {},
    manifest = {},
    declared = {},
  }: {
    files?: Record<string, string>
    manifest?: Record<string, unknown>
    declared?: Record<string, unknown>
  } = {},
) {
  const folder = await writeButtonExtension(context, files, manifest)
  const run = await resolveChromeExtensionRun({
    repositoryRoot: folder,
    configuration: chromeExtensionConfigSchema.parse({
      version: 1,
      adapter: 'chrome-mv3-unpacked',
      book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
      extensionRoot: '.',
      surface: { kind: 'page', path: 'list.html' },
      clicks: [{ title: 'Press the button', kind: 'toolbar' }],
      stops: [{ path: 'worker.js', line: 1, context: 'service-worker' }],
      observe: { kind: 'storage', key: 'presses' },
      ...declared,
    }),
  })
  const server =
    run.hostPage && (await startContentScriptHostServer(run.hostPage))
  context.after(() => server?.close())
  const surfaceUrl = server?.url ?? run.surfaceUrl
  assert.ok(surfaceUrl)
  const profileRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-button-profile-')),
  )
  context.after(() => removeTestFolder(profileRoot))
  const browser = await launchOwnedExtensionBrowser({
    chromeExecutable,
    profileRoot,
    owner: { hostname: 'button-test' },
    run: { ...run, surfaceUrl, needsWorkerHost: server !== undefined },
  })
  context.after(() => browser.close())
  const { cdp } = browser
  const surfaceSessionId = server
    ? await browser.attachSurface()
    : await openOwnSurface(browser)
  // The run hears of new pages because it watches the browser's targets.
  await cdp.request('Target.setDiscoverTargets', { discover: true })
  const notes: string[] = []
  const begun: number[] = []
  const executor = createChromeExtensionActionExecutor({
    cdp,
    surfaceSessionId,
    extensionId: browser.extensionId,
    ...(server && { surfaceOrigin: new URL(surfaceUrl).origin }),
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => undefined,
    roots: { storage: [] },
    settleMs: 10,
    toolbarButton: () =>
      browser.toolbarButton?.() ?? Promise.resolve(undefined),
    onValueNote: (note) => notes.push(note),
    onFirstEffect: (index) => begun.push(index),
  })
  context.after(() => executor.dispose())
  const askIn = async (
    sessionId: string,
    expression: string,
  ): Promise<unknown> => {
    const { result } = await cdp.request(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    )
    return typeof result === 'object' && result !== null
      ? Reflect.get(result, 'value')
      : undefined
  }
  /** Opens a page of the extension that stays behind the others; only where a test asks, since a popup may close beside it. */
  const openAskingPage = async (): Promise<string> => {
    const targetId = readCdpString(
      await cdp.request('Target.createTarget', {
        url: `chrome-extension://${browser.extensionId}/manifest.json`,
        background: true,
      }),
      'targetId',
    )
    const sessionId = readCdpString(
      await cdp.request('Target.attachToTarget', { targetId, flatten: true }),
      'sessionId',
    )
    await waitUntil(
      async () => (await askIn(sessionId, 'typeof chrome.action')) === 'object',
      'the extension to answer',
    )
    return sessionId
  }
  /** Sets a stop in the worker, which the run's own page keeps awake. */
  const stopInWorker = async (file: string, line: number) => {
    let worker: string | undefined
    await waitUntil(async () => {
      await browser.startWorker(performance.now() + 1_000)
      const { targetInfos } = await cdp.request('Target.getTargets', {})
      worker = readCdpTargets({ targetInfos }).find(
        ({ type, url }) =>
          type === 'service_worker' && url.includes(browser.extensionId),
      )?.targetId
      return worker !== undefined
    }, 'the worker to run')
    const sessionId = readCdpString(
      await cdp.request('Target.attachToTarget', {
        targetId: worker,
        flatten: true,
      }),
      'sessionId',
    )
    let isPaused = false
    context.after(
      cdp.on('Debugger.paused', (_params, pausedSessionId) => {
        isPaused ||= pausedSessionId === sessionId
      }),
    )
    await cdp.request('Debugger.enable', {}, sessionId)
    await cdp.request(
      'Debugger.setBreakpointByUrl',
      {
        lineNumber: line - 1,
        url: `chrome-extension://${browser.extensionId}/${file}`,
      },
      sessionId,
    )
    return {
      isPaused: () => isPaused,
      resume: () => cdp.request('Debugger.resume', {}, sessionId),
    }
  }
  /** Takes the pictures of the page as a run records them. */
  const watchPictures = async () => {
    let last = ''
    context.after(
      cdp.on('Page.screencastFrame', ({ data, sessionId }, ofSession) => {
        if (ofSession !== surfaceSessionId) return
        last = String(data)
        void cdp
          .request('Page.screencastFrameAck', { sessionId }, surfaceSessionId)
          .catch(() => undefined)
      }),
    )
    await cdp.request(
      'Page.startScreencast',
      { format: 'png', everyNthFrame: 1 },
      surfaceSessionId,
    )
    return {
      /** The color in the middle of the newest picture; the page itself reads the picture, which it cannot have drawn. */
      colorOfTheLast: () =>
        askIn(
          surfaceSessionId,
          `(async () => {
  const picture = await createImageBitmap(await (await fetch('data:image/png;base64,${last}')).blob())
  const canvas = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
  canvas.drawImage(picture, 0, 0)
  return canvas.getImageData(picture.width / 2, picture.height / 2, 1, 1).data.slice(0, 3).join(',')
})()`,
        ),
    }
  }
  let askingPage: Promise<string> | undefined
  const ask = async (expression: string): Promise<unknown> =>
    askIn(await (askingPage ??= openAskingPage()), expression)
  const presses = () =>
    ask("chrome.storage.local.get('presses').then((all) => all.presses ?? [])")
  return {
    browser,
    executor,
    notes,
    begun,
    ask,
    presses,
    askSurface: (expression: string) => askIn(surfaceSessionId, expression),
    stopInWorker,
    watchPictures,
    async press(): Promise<void> {
      await (
        await executor.run(PRESS)
      ).completed
    },
    /** Waits for the listener of the worker, which runs after the press was answered. */
    untilPressed: (count: number) =>
      waitUntil(
        async () => ((await presses()) as unknown[]).length >= count,
        `press ${count} to reach the worker`,
      ),
  }
}

const FRONT_TAB = 'chrome.tabs.query({ active: true }).then(([{ id }]) =>'

// Value: protects=a question about a button without a popup is answered by one run: the worker's onClicked gets the run's own tab, once for each press; fails_when=another tab is given, a press comes twice, or none arrives; no_claim=the debugger's stop in the listener
test(
  'real Chrome: a press of the button reaches onClicked with the page of the run',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome)

    // Act
    await run.press()
    await run.untilPressed(1)
    await run.press()
    await run.untilPressed(2)

    // Assert
    assert.deepEqual(await run.presses(), ['list.html', 'list.html'])
    assert.deepEqual(run.begun, [1, 1])
    assert.deepEqual(run.notes, [])
  },
)

// Value: protects=a button that works on the page of a site, through a content script, is pressed over that page; fails_when=the press goes to a page of the extension or to none; no_claim=sites that are not of this computer
test(
  'real Chrome: a press of the button over a page with a content script reaches onClicked with that page',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome, {
      files: { 'content.js': "document.body.dataset.script = 'here'\n" },
      manifest: {
        content_scripts: [
          { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
        ],
      },
      declared: {
        surface: { kind: 'content-script' },
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      },
    })

    // Act
    await run.press()
    await run.untilPressed(1)

    // Assert
    assert.deepEqual(await run.presses(), ['index.html'])
    assert.deepEqual(run.notes, [])
  },
)

// Value: protects=the usual small extension, a button that changes the page in front and neither a popup nor a page nor a content script, is explained in one run: its press lets it into the page, a stop stands in onClicked before the page changes, and the picture shows the change; fails_when=the run does not open, the press grants nothing, or the picture shows another page; seam=a debugger of the test's own at the worker; no_claim=the editor's debugger (tools/drive, extension-toolbar-only)
test(
  'real Chrome: an extension that has only a button changes the page that it is pressed over',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome, {
      manifest: { permissions: ['activeTab', 'scripting'] },
      files: {
        'worker.js': `chrome.action.onClicked.addListener(async (tab) => {
  const target = { tabId: tab.id }
  await chrome.scripting.insertCSS({ target, css: 'body { background: rgb(0, 128, 0); min-height: 100vh }' })
  await chrome.scripting.executeScript({ target, files: ['mark.js'] })
})
`,
        'mark.js': "document.body.dataset.mark = 'here'\n",
      },
      declared: {
        surface: { kind: 'content-script' },
        observe: { kind: 'text', selector: 'body' },
      },
    })
    const worker = await run.stopInWorker('worker.js', 2)
    const pictures = await run.watchPictures()

    // Act
    await run.press()
    await waitUntil(() => worker.isPaused(), 'the stop in onClicked')
    const markAtTheStop = await run.askSurface('document.body.dataset.mark')
    await worker.resume()
    await waitUntil(
      async () =>
        (await run.askSurface('document.body.dataset.mark')) === 'here',
      'the script that the worker brings into the page',
    )
    await waitUntil(
      async () => (await pictures.colorOfTheLast()) === '0,128,0',
      'a picture of the changed page',
    )

    // Assert
    assert.equal(markAtTheStop, undefined)
    assert.deepEqual(run.notes, [])
  },
)

for (const { name, script, reason, sentence, action = {} } of [
  {
    name: 'that opens the popup of the manifest',
    script: 'Promise.resolve()',
    reason: 'opens-popup',
    sentence:
      'the button opens a popup here, and a press does not tell the extension.',
    action: { default_popup: 'list.html' },
  },
  {
    name: 'that the extension switched off',
    script: 'chrome.action.disable()',
    reason: 'button-disabled',
    sentence:
      'the extension has switched its button off for this page (chrome.action.disable), so a press reaches nothing.',
  },
  {
    name: 'that the extension switched off for this page alone',
    script: `${FRONT_TAB} chrome.action.disable(id))`,
    reason: 'button-disabled',
    sentence:
      'the extension has switched its button off for this page (chrome.action.disable), so a press reaches nothing.',
  },
  {
    name: 'for which the extension has set a popup meanwhile',
    script: `${FRONT_TAB} chrome.action.setPopup({ tabId: id, popup: 'list.html' }))`,
    reason: 'opens-popup',
    sentence:
      'the button opens a popup here, and a press does not tell the extension.',
  },
  {
    name: 'that opens the side panel',
    script:
      'chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })',
    reason: 'opens-side-panel',
    sentence:
      'the button opens the side panel here (openPanelOnActionClick), and a press does not tell the extension.',
  },
]) {
  // Value: protects=Chrome answers such a press as any other, so the learner would read of a press that the extension never heard: it is refused, and the run goes on; fails_when=the button is pressed, or the refusal ends the run; no_claim=why the extension does so
  test(
    `real Chrome: a button ${name} is not pressed`,
    { timeout: TEST_TIMEOUT_MS },
    async (context) => {
      const chrome = await requireChrome(context)
      if (!chrome) return
      // Arrange
      const run = await openSurface(context, chrome, {
        manifest: {
          action,
          permissions: ['tabs', 'storage', 'sidePanel'],
          side_panel: { default_path: 'list.html' },
        },
      })
      await run.ask(`${script}.then(() => true)`)

      // Act
      const failure = await failureOf(run.press())

      // Assert
      assert.equal(failure.code, 'INPUT_NOT_ACCEPTED')
      assert.equal(
        failure.message,
        `Operation 1 (Press the button) was not sent: ${sentence}`,
      )
      assert.equal(failure.details?.reason, reason)
      assert.match(
        failure.describe().recovery,
        reason === 'opens-popup'
          ? /^Nothing was pressed and the run is still ready\. For a question about that popup start one new run with surface \{ kind: "popup" \}/
          : /^Nothing was pressed and the run is still ready\. Seed the state in which the button tells the extension of a press \(seed\)/,
      )
      assert.deepEqual(run.begun, [])
      assert.deepEqual(await run.presses(), [])
    },
  )
}

// Value: protects=an extension that takes the popup of its manifest away as it starts, as one does once it is set up, hears of the press; fails_when=the press is refused for what the manifest says; no_claim=when an extension takes it away
test(
  'real Chrome: the button is pressed once the extension has taken the popup of its manifest away',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome, {
      manifest: { action: { default_popup: 'list.html' } },
      files: {
        'worker.js': `chrome.action.setPopup({ popup: '' })\n${NOTING_WORKER}`,
      },
    })
    await waitUntil(
      async () => (await run.ask('chrome.action.getPopup({})')) === '',
      'the extension to take its popup away',
    )

    // Act
    await run.press()
    await run.untilPressed(1)

    // Assert
    assert.deepEqual(await run.presses(), ['list.html'])
  },
)

// Value: protects=an extension that shows its button by rules, as Chrome's own guide has it, is not refused for a button that Chrome calls disabled: it is pressed, and the learner reads that nobody could look; fails_when=the press is refused, or told as sure; no_claim=a page on which the rules do not hold
test(
  'real Chrome: a button that the extension switches on by rules is pressed, with a word on what is not known',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome, {
      files: {
        'content.js': "document.body.dataset.script = 'here'\n",
        'worker.js': `${NOTING_WORKER}
chrome.runtime.onInstalled.addListener(() => {
  chrome.action.disable()
  chrome.declarativeContent.onPageChanged.addRules([{
    conditions: [new chrome.declarativeContent.PageStateMatcher({ pageUrl: { hostEquals: '127.0.0.1' } })],
    actions: [new chrome.declarativeContent.ShowAction()],
  }])
})
`,
      },
      manifest: {
        permissions: ['tabs', 'storage', 'declarativeContent'],
        content_scripts: [
          { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
        ],
      },
      declared: {
        surface: { kind: 'content-script' },
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      },
    })

    // Act
    await run.press()
    await run.untilPressed(1)

    // Assert
    assert.deepEqual(await run.presses(), ['index.html'])
    assert.deepEqual(run.notes, [
      'Operation 1 (Press the button): the extension switches its button on by rules (chrome.declarativeContent), which Codebook cannot read, so the press may have reached nothing.',
    ])
  },
)

for (const { name, newWindow, visibleBefore } of [
  { name: 'in the same window', newWindow: false, visibleBefore: 'hidden' },
  { name: 'in a window of its own', newWindow: true, visibleBefore: 'visible' },
]) {
  // Value: protects=a second page with the same address, in front of the run's or in another window, does not take the press: the run's own page gets it, and stands in front; fails_when=the press goes to the other page, or the run gives up; no_claim=windows of other kinds
  test(
    `real Chrome: the button is pressed over the run's own page beside another one of the same address ${name}`,
    { timeout: TEST_TIMEOUT_MS },
    async (context) => {
      const chrome = await requireChrome(context)
      if (!chrome) return
      // Arrange: the worker tells the id of the tab that it got.
      const run = await openSurface(context, chrome, {
        files: {
          'worker.js':
            'chrome.action.onClicked.addListener((tab) => chrome.storage.local.set({ presses: [tab.id] }))\n',
        },
      })
      await run.browser.cdp.request('Target.createTarget', {
        url: run.browser.surfaceAddress,
        newWindow,
      })
      const ownTabId = await run.askSurface(
        'chrome.tabs.getCurrent().then(({ id }) => id)',
      )
      const stateBefore = await run.askSurface('document.visibilityState')

      // Act
      await run.press()
      await run.untilPressed(1)

      // Assert
      assert.equal(stateBefore, visibleBefore)
      assert.deepEqual(await run.presses(), [ownTabId])
      assert.equal(await run.askSurface('document.visibilityState'), 'visible')
    },
  )
}

// Value: protects=a button that opens a page of the extension's own is not told as if the run followed it: the learner reads which page opened; fails_when=no sentence names it, or a page of Codebook's own is named; no_claim=what the page shows
test(
  'real Chrome: a page that the button opens is named and not followed',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome, {
      files: {
        'worker.js':
          "chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: 'settings.html?from=button' }))\n",
        'settings.html': '<h1>Settings</h1>\n',
      },
    })

    // Act
    await run.press()
    await waitUntil(() => run.notes.length > 0, 'the sentence of the new page')

    // Assert
    assert.deepEqual(run.notes, [
      'Operation 1 (Press the button): after the press another page opened: settings.html of the extension. This run stays with its own page and does not follow that one.',
    ])
  },
)

// Value: protects=what is dragged in the extension's own popup reaches its target there: the popup stays open and its page gets the drop; fails_when=the popup closes under the drag, or its drag events go to another page; no_claim=a popup that closes itself
test(
  'real Chrome: a drag in the popup of an extension ends on its target',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const run = await openSurface(context, chrome, {
      // Without a worker: its start is no part of a drag, and a busy machine can hold it up.
      manifest: {
        action: { default_popup: 'shelf.html' },
        background: undefined,
      },
      files: {
        'shelf.html': `<style>div { width: 200px; height: 40px }</style>
<div id="tea" draggable="true">Tea</div><div id="bread">Bread</div><script src="shelf.js"></script>\n`,
        'shelf.js': `const tea = document.querySelector('#tea'), bread = document.querySelector('#bread')
tea.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/plain', 'a cup'))
bread.addEventListener('dragover', (event) => event.preventDefault())
bread.addEventListener('drop', (event) => { bread.textContent = 'Bread with ' + event.dataTransfer.getData('text/plain') })
`,
      },
      declared: {
        surface: { kind: 'popup' },
        clicks: [
          { title: 'Move Tea', kind: 'drag', selector: '#tea', to: '#bread' },
        ],
        stops: [{ path: 'shelf.js', line: 1, context: 'page' }],
      },
    })

    // Act
    await (
      await run.executor.run(dragOf('#tea', '#bread'))
    ).completed

    // Assert
    assert.equal(await run.askSurface('bread.textContent'), 'Bread with a cup')
    assert.deepEqual(run.notes, [])
  },
)

/** The run's executor over a button that the test makes. */
const executorWith = (
  button: ExtensionToolbarButton | undefined,
  pauseState = new ExtensionPauseSet(),
) =>
  createChromeExtensionActionExecutor({
    cdp: {
      request: async () => ({}),
      on: () => () => undefined,
      onClose: () => () => undefined,
      close: () => undefined,
    },
    surfaceSessionId: 'surface-session',
    extensionId: 'abcdefghijklmnopabcdefghijklmnop',
    pauseState,
    assertActionCurrent: () => {},
    record: () => undefined,
    roots: { storage: [] },
    settleMs: 10,
    toolbarButton: async () => button,
  })

// Value: protects=a learner reads for as long as they like at a stop in visibilitychange, which the page hears as it is brought before another tab: the button is pressed once the run goes on; fails_when=Codebook's own question, which a stopped page does not answer, ends the action while the stop is open; seam=a button of the test's own whose page stops as it comes forward; no_claim=that Chrome does not answer at a stop (seen in the review of Cycle 0214)
test('a stop in what the page does as it comes to the front holds the press back', async () => {
  // Arrange
  const pauses = new ExtensionPauseSet()
  const did: string[] = []
  const button: ExtensionToolbarButton = {
    isInFront: async () => {
      if (!did.includes('brought forward')) return false
      if (did.includes('stopped')) return true
      // The stop is reached while the question is on its way, and the page answers nothing there.
      did.push('stopped')
      openPause(pauses, 'surface-session')
      throw new Error('Runtime.evaluate: timed out')
    },
    bringForward: async () => void did.push('brought forward'),
    readState: async () => ({
      isEnabled: true,
      mayBeOnByRules: false,
      popup: '',
      opensPanel: false,
    }),
    press: async () => void did.push('pressed'),
  }

  // Act
  const receipt = await executorWith(button, pauses).run(PRESS)
  const didAtTheStop = [...did]
  pauses.close('surface-session')
  await receipt.completed

  // Assert
  assert.equal(receipt.outcome, 'paused')
  assert.deepEqual(didAtTheStop, ['brought forward', 'stopped'])
  assert.deepEqual(did, ['brought forward', 'stopped', 'pressed'])
})

// Value: protects=a button that the extension switches off behind a stop is not pressed on an answer from before it; fails_when=the state that was read while the run stopped counts, so the press reaches nobody and reads as done; seam=a button of the test's own; no_claim=how an extension comes to that
test('a state of the button that was read across a stop is read again', async () => {
  // Arrange
  const pauses = new ExtensionPauseSet()
  const did: string[] = []
  const button: ExtensionToolbarButton = {
    isInFront: async () => true,
    bringForward: async () => undefined,
    readState: async () => {
      did.push('read')
      const isFirst = did.length === 1
      if (isFirst) {
        openPause(pauses, 'worker-session')
        // The learner reads for a moment; the code behind the stop switches the button off.
        setTimeout(() => pauses.close('worker-session'), 20)
      }
      return {
        isEnabled: isFirst,
        mayBeOnByRules: false,
        popup: '',
        opensPanel: false,
      }
    },
    press: async () => void did.push('pressed'),
  }

  // Act
  const receipt = await executorWith(button, pauses)
    .run(PRESS)
    .then(
      (answer) => failureOf(answer.completed),
      (error: unknown) => error as Awaited<ReturnType<typeof failureOf>>,
    )

  // Assert
  assert.equal(receipt.details?.reason, 'button-disabled')
  assert.deepEqual(did, ['read', 'read'])
})

// Value: protects=a page that never comes to the front costs the learner two seconds, not one limit for each look; fails_when=only the waits between the looks count, so slow answers add up to minutes; seam=a button of the test's own that answers after 700 ms; no_claim=what Chrome needs for an answer
test('all looks for the page in front together keep to one limit', async () => {
  // Arrange
  let looks = 0
  const button: ExtensionToolbarButton = {
    isInFront: async () => {
      looks += 1
      if (looks > 1) await new Promise((resolve) => setTimeout(resolve, 700))
      return false
    },
    bringForward: async () => undefined,
    readState: async () => undefined,
    press: async () => undefined,
  }

  // Act
  const failure = await failureOf(executorWith(button).run(PRESS))

  // Assert
  assert.equal(failure.details?.reason, 'tab-not-found')
  assert.ok(looks <= 5, `${looks} looks`)
})

// Value: protects=the button's own answer when it cannot be found or asked: the run goes on without a press, and the chat is told to try again, since no seed changes that; fails_when=the press is sent blindly, or the recovery sends the chat to the seed; no_claim=how that comes about
test('a button whose tab is not found, or whose extension does not answer, is not pressed', async () => {
  // Arrange
  const pressed: string[] = []
  const silent: ExtensionToolbarButton = {
    isInFront: async () => true,
    bringForward: async () => undefined,
    readState: async () => undefined,
    press: async () => void pressed.push('press'),
  }

  // Act
  const withoutTab = await failureOf(executorWith(undefined).run(PRESS))
  const withoutAnswer = await failureOf(executorWith(silent).run(PRESS))

  // Assert
  assert.equal(withoutTab.details?.reason, 'tab-not-found')
  assert.equal(withoutAnswer.details?.reason, 'state-not-read')
  for (const failure of [withoutTab, withoutAnswer])
    assert.equal(
      failure.describe().recovery,
      'Nothing was pressed and the run is still ready. Try the action once more with a new key. If that is refused too, stop this run and start one new run. Side effects: none. See codebook://help/chrome-extension#gestures.',
    )
  assert.deepEqual(pressed, [])
})
