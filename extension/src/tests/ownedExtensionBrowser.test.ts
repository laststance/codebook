import assert from 'node:assert/strict'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  stat,
  symlink,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { CONTENT_SCRIPT_BUILTIN_HOST_PATH } from '../constants'
import { StudyError } from '../errors'
import { FlatCdpCommandError } from '../runtimeSupport/flatCdpConnection'
import {
  launchOwnedExtensionBrowser,
  type OwnedBrowserLaunchOptions,
} from '../runtimeSupport/ownedExtensionBrowser'
import { readCdpWorkerVersions } from '../runtimeSupport/utils/cdpFieldReaders'
import { readDevToolsActivePort } from '../runtimeSupport/utils/readDevToolsActivePort'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { extensionSeedCalls } from '../utils/extensionSeedCalls'

import {
  fakeOwnedChrome,
  virtualClock,
  type FakeOwnedChromeBehaviour,
  type WorkerVersionReportOrder,
} from './utils/fakeOwnedChrome'
import { removeTestFolder } from './utils/removeTestFolder'

const EXTENSION_ID = 'mkghdbdjipfifkeldbamjjplpapkmfdn'
/** The id of another extension, whose worker the install wait must not wait for. */
const OTHER_EXTENSION_ID = 'aaaabbbbccccddddeeeeffffgggghhhh'
const EXTENSION_ROOT = '/Users/learner/private/project/extension'
/** The page at which a popup or an extension page waits until the debugger knows the stops. */
const WAITING_URL = `chrome-extension://${EXTENSION_ID}/manifest.json`

/** Makes a profile root of the test's own and removes it afterwards. */
async function profileRoot(context: TestContext): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-owned-launch-')),
  )
  context.after(() => removeTestFolder(root))
  return root
}

/** Builds the launch options of a popup run with a seed. */
function launchOptions(
  root: string,
  overrides: Partial<OwnedBrowserLaunchOptions['run']> = {},
  signal?: AbortSignal,
): OwnedBrowserLaunchOptions {
  return {
    chromeExecutable: '/chrome/bin/chrome',
    profileRoot: root,
    owner: { hostname: 'workstation' },
    ...(signal !== undefined && { signal }),
    run: {
      root: EXTENSION_ROOT,
      extensionId: EXTENSION_ID,
      surface: { kind: 'popup', path: 'popup.html' },
      surfaceUrl: `chrome-extension://${EXTENSION_ID}/popup.html`,
      workerPath: 'worker.js',
      seed: extensionSeedCalls({
        bookmarks: [
          {
            title: 'Reading',
            children: [{ title: 'Docs', url: 'https://docs.example/' }],
          },
        ],
        storage: { viewMode: 'popup' },
      }),
      ...overrides,
    },
  }
}

/** A healthy fake Chrome that answers the id the launch expects. */
function healthy(
  overrides: Partial<FakeOwnedChromeBehaviour> = {},
): FakeOwnedChromeBehaviour {
  return { loadedId: EXTENSION_ID, popupOpens: true, ...overrides }
}

/** Runs a launch that must fail and returns its error. */
async function failureOf(
  options: OwnedBrowserLaunchOptions,
  chrome: ReturnType<typeof fakeOwnedChrome>,
): Promise<StudyError> {
  try {
    await launchOwnedExtensionBrowser(options, chrome.dependencies)
  } catch (error) {
    assert.ok(error instanceof StudyError, String(error))
    return error
  }
  throw new Error('the launch was expected to fail')
}

// Value: protects=the order of the launch (install, idle, stop, seed, surface after the worker is idle, stop again before the debugger attaches); fails_when=a step moves, for example the worker is stopped before it is idle (its install handler loses the defaults it was writing), the seed comes before the stop (a late default of the extension then wins) or the last stop is dropped (a running worker deadlocks the surface at the attach); no_claim=real Chrome (own integration test)
test('launch lets the installed worker end its work, stops it, seeds, opens the popup once the worker is idle again and stops the worker before the attach', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  const methods = chrome.commands
    .map(({ method }) => method)
    .filter(
      (method) =>
        !['Target.getTargets', 'Runtime.getHeapUsage'].includes(method),
    )
  assert.deepEqual(methods, [
    'Browser.getVersion',
    'Target.attachToTarget',
    'Extensions.loadUnpacked',
    'ServiceWorker.enable',
    // The installed worker is watched until it is idle.
    'Target.attachToTarget',
    'Network.enable',
    'Target.detachFromTarget',
    'ServiceWorker.stopAllWorkers',
    // The seed's calls, in a page of the extension's own once it is there.
    'Target.createTarget',
    'Target.attachToTarget',
    'Runtime.evaluate',
    'Runtime.evaluate',
    'Target.closeTarget',
    'ServiceWorker.stopAllWorkers',
    // The started worker is watched until it is idle, then the popup opens.
    'ServiceWorker.startWorker',
    'Target.attachToTarget',
    'Network.enable',
    'Target.detachFromTarget',
    // In that worker, so that no tab of Codebook's opens beside it: which popup the action opens, and the waiting page in its place.
    'Target.attachToTarget',
    'Runtime.evaluate',
    'Target.detachFromTarget',
    'Target.activateTarget',
    'Extensions.triggerAction',
    // In the open popup, once its page is there: its own page set back for the next press, and the waiting page emptied.
    'Target.attachToTarget',
    'Runtime.evaluate',
    'Runtime.evaluate',
    'Runtime.evaluate',
    'Target.detachFromTarget',
    'ServiceWorker.stopAllWorkers',
  ])
  assert.deepEqual(chrome.seedCalls, [
    { method: 'chrome.bookmarks.create', arguments: [{ title: 'Reading' }] },
    {
      method: 'chrome.bookmarks.create',
      arguments: [
        { title: 'Docs', url: 'https://docs.example/', parentId: 'id-1' },
      ],
    },
    { method: 'chrome.storage.local.set', arguments: [{ viewMode: 'popup' }] },
  ])
  assert.equal(browser.surfaceTargetId, 'popup-1')
  assert.equal(browser.controlSessionId, 'session-page-1')
  assert.deepEqual(await browser.close(), {
    profileLeft: false,
    exitConfirmed: true,
  })
})

// Value: protects=TZ1 (no flag that opens the debugger's extension surface or loads the extension at start); fails_when=the spawn gains --enable-unsafe-extension-debugging, --load-extension or --disable-extensions-except, or loses the owned profile or the random port; no_claim=Chrome honouring the switches
test('launch starts Chrome with its own profile and a random port, and never with an extension switch', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  assert.equal(chrome.spawned[0]?.executable, '/chrome/bin/chrome')
  assert.deepEqual(chrome.spawned[0]?.args, [
    '--remote-debugging-port=0',
    '--headless=new',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    `--user-data-dir=${browser.profile}`,
    'about:blank',
  ])
  await browser.close()
})

// Value: protects=the profile folder is known to the sweep of abandoned ones, and a close removes everything; fails_when=a marker is missing or the folder stays after close; no_claim=a crashed editor
test('launch writes both owner markers into the profile, and close removes the folder', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  const owner = JSON.parse(
    await readFile(join(browser.profile, 'codebook-owner.json'), 'utf8'),
  )
  await stat(join(browser.profile, 'codebook-owned-browser'))
  await browser.close()
  // Assert
  assert.equal(owner.pid, process.pid)
  assert.equal(owner.hostname, 'workstation')
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=SR28 and the EXTENSION_ID_MISMATCH contract; fails_when=another id is accepted or the message leaks the private part of the root; no_claim=the id rule
test('launch fails with EXTENSION_ID_MISMATCH carrying both ids, the Chrome version and a root without its private part, and closes the browser', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ loadedId: 'a'.repeat(32) }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'EXTENSION_ID_MISMATCH')
  assert.equal(
    error.causeDetail,
    `expected ${EXTENSION_ID}, returned ${'a'.repeat(32)}, root …/project/extension, Chrome Chrome/156.0.0.1`,
  )
  assert.equal(chrome.closed(), true)
  assert.deepEqual(chrome.signals.includes('SIGTERM'), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=ER4; fails_when=a rejection of loadUnpacked is reported as another code or shows the private part of the root; no_claim=the shapes of real rejections (real-Chrome test)
test('launch fails with EXTENSION_LOAD_FAILED carrying Chrome’s message without the private root, and removes the profile', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({
      loadRejection: 'Manifest file is missing: <root>/manifest.json',
    }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'EXTENSION_LOAD_FAILED')
  // The message is the fixed sentence; Chrome's text, with the root hidden, is the cause.
  assert.equal(error.message, 'Chrome did not load the extension.')
  assert.equal(
    error.causeDetail,
    'Manifest file is missing: <workspace>/manifest.json',
  )
  assert.deepEqual(await readdir(root), [])
})

for (const missingMethod of [
  'Extensions.loadUnpacked',
  'ServiceWorker.stopAllWorkers',
  'ServiceWorker.startWorker',
  'Extensions.triggerAction',
]) {
  // Value: protects=CR2; fails_when=a missing command is reported as a generic failure; no_claim=which Chrome lacks it
  test(`launch answers CHROME_COMMAND_UNAVAILABLE when Chrome has no ${missingMethod}`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(healthy({ missingMethod }))
    // Act
    const error = await failureOf(launchOptions(root), chrome)
    // Assert
    assert.equal(error.code, 'CHROME_COMMAND_UNAVAILABLE')
    assert.equal(
      error.message,
      'This Chrome (Chrome/156.0.0.1) does not offer the extension commands Codebook uses; set codebook.chromeExecutable to Google Chrome or Chrome for Testing 149 or later.',
    )
    assert.deepEqual(await readdir(root), [])
  })
}

// Value: protects=a seed call Chrome refuses ends the start and says which declared field it came from, with Chrome's own reason; fails_when=the refusal is swallowed, names another field or leaves the browser open; no_claim=which calls a real Chrome refuses
test('launch fails with SEED_NOT_APPLIED naming the declared call Chrome refused and its reason', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({
      chromeApi: {
        tabs: {
          create: async () => {
            throw new Error('No window with id: 7.')
          },
        },
      },
    }),
  )
  const seed = extensionSeedCalls({
    calls: [{ method: 'chrome.tabs.create', arguments: [{ windowId: 7 }] }],
  })
  // Act
  const error = await failureOf(launchOptions(root, { seed }), chrome)
  // Assert
  assert.equal(error.code, 'SEED_NOT_APPLIED')
  assert.equal(
    error.message,
    'The seed was not applied: Chrome refused seed.calls[0] (chrome.tabs.create): Error: No window with id: 7.',
  )
  assert.equal(chrome.closed(), true)
})

// Value: protects=a seed for an API the manifest does not permit says so; fails_when=the start goes on without the state or reports a script error; no_claim=which APIs a permission opens
test('launch fails with SEED_NOT_APPLIED when the page of the extension has no such API', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ chromeApi: { runtime: {} } }))
  const seed = extensionSeedCalls({
    calls: [
      {
        method: 'chrome.history.addUrl',
        arguments: [{ url: 'https://docs.example/' }],
      },
    ],
  })
  // Act
  const error = await failureOf(launchOptions(root, { seed }), chrome)
  // Assert
  assert.equal(error.code, 'SEED_NOT_APPLIED')
  assert.equal(
    error.message,
    "The seed was not applied: seed.calls[0] (chrome.history.addUrl) is not there in the extension's page. The manifest's permissions do not include its API, or this Chrome has no such function.",
  )
})

// Value: protects=the seed's calls run in the extension's own document, not in the empty one a new tab holds for a moment; fails_when=the first look decides, so a permitted API reads as missing on a slow machine; no_claim=how long a real tab holds it
test('launch makes the seed calls only once the page of the extension is there', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ emptyDocumentLooks: 3 }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  assert.equal(chrome.seedCalls.length, 3)
  await browser.close()
})

// Value: protects=a seed call that never answers ends the start at its bound instead of hanging it; fails_when=the bound is not sent with the command or the failure reads as a runtime failure; no_claim=a real API that never answers
test('launch fails with SEED_NOT_APPLIED when the seed calls do not end in time', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const clock = virtualClock()
  const chrome = fakeOwnedChrome(
    healthy({
      clock,
      neverAnswers: ({ method, params }) =>
        method === 'Runtime.evaluate' && params.awaitPromise === true,
    }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'SEED_NOT_APPLIED')
  assert.equal(error.message, 'The seed calls did not end within 10 s.')
})

// Value: protects=the popup opens after the worker's own work, however long it takes; fails_when=a fixed pause returns while the heap still changes, or the quiet period counts from an older change; no_claim=that a real worker's heap changes with its work (real-Chrome test)
test('launch waits for a worker that is still working before it opens the popup', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  // The heap changes until the sixth look; an empty seed leaves the two waits of the install and the popup.
  const chrome = fakeOwnedChrome(
    healthy({ workerHeap: [100, 110, 120, 130, 140, 150] }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, { seed: [] }),
    chrome.dependencies,
  )
  // Assert: the first look, 5 that saw a change, then 5 quiet ones 100 ms apart, before the first stop.
  const methods = chrome.commands.map(({ method }) => method)
  const looksBeforeStop = methods
    .slice(0, methods.indexOf('ServiceWorker.stopAllWorkers'))
    .filter((method) => method === 'Runtime.getHeapUsage').length
  assert.equal(looksBeforeStop, 11)
  await browser.close()
})

// Value: protects=a worker that never rests (a timer, a poll) holds the start for the longest wait only; fails_when=the wait has no end; no_claim=the wait's real duration
test('launch goes on after the longest wait when the worker never rests', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const clock = virtualClock()
  const chrome = fakeOwnedChrome(
    healthy({
      clock,
      workerHeap: Array.from({ length: 2_000 }, (_unused, index) => index),
    }),
  )
  const startedAtMs = clock.now()
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, { seed: [] }),
    chrome.dependencies,
  )
  // Assert: 5 s after the install and 5 s before the popup.
  assert.equal(browser.surfaceTargetId, 'popup-1')
  const elapsedMs = clock.now() - startedAtMs
  // gstack-timing-ok: the clock is the test's own and stands still between its steps
  assert.ok(elapsedMs >= 10_000 && elapsedMs < 11_000, `${elapsedMs} ms`)
  await browser.close()
})

// Value: protects=Chrome's own hidden page lists as about:blank for a moment while Chrome starts, and the action is then tried again; fails_when=one refusal of that kind ends the start; no_claim=how long a real Chrome lists it
test('launch opens the popup on the next look when the first blank tab shows in no window', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ windowlessTabs: 2 }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceTargetId, 'popup-1')
  await browser.close()
})

// Value: protects=the Chrome 157 popup dismissal: a popup opened while the seed's host page is still closing vanishes about 100 ms later; fails_when=the launch triggers the action before Chrome has dropped the closed host page from its target list; no_claim=real Chrome (chromeExtensionRealChrome.test.ts)
test('launch opens the popup only after the closed host page of the seed has left the target list', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ closingPageListedForLooks: 3 }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceTargetId, 'popup-1')
  await browser.close()
})

// Value: protects=a popup's own code runs once, under the debugger, at the address the extension gave it: the action opens a page without code, the popup's own address is set back for the next press, and the run goes there itself; fails_when=the action opens the popup's page at once (its first statements run before any stop is set), the popup is not set back, or a query or route behind `#` is lost; seam=the stand-in Chrome's action; no_claim=that a real popup stays the popup when its page changes (chromeExtensionRealChrome.test.ts)
test('launch opens the popup at a page without code and names the whole address it goes to once the stops are set', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ popupRoute: '#/home' }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceTargetId, 'popup-1')
  assert.equal(browser.waitingSurfaceUrl, WAITING_URL)
  assert.equal(
    browser.surfaceAddress,
    `chrome-extension://${EXTENSION_ID}/popup.html#/home`,
  )
  assert.deepEqual(chrome.popupsSet, [
    WAITING_URL,
    `chrome-extension://${EXTENSION_ID}/popup.html#/home`,
  ])
  await browser.close()
})

// Value: protects=a popup that asks which tab it is on names the declared page: the page is open and in front before the extension's action is pressed on its tab; fails_when=the popup opens over the empty tab, or before the page is there, or a page of Codebook's own opens beside the running worker, which would hear of it; seam=the stand-in Chrome's tabs; no_claim=what chrome.tabs.query answers a real popup (tools/drive, extension-tab)
test('launch opens the declared page first and presses the action on its tab', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const tabUrl = 'http://127.0.0.1:51234/article.html'
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      seed: [],
      tab: {
        hostPage: {
          kind: 'built-in',
          hostname: '127.0.0.1',
          pathname: '/article.html',
        },
        url: tabUrl,
      },
    }),
    chrome.dependencies,
  )
  // Assert
  const steps = chrome.commands
    .filter(({ method }) =>
      [
        'Target.createTarget',
        'Target.activateTarget',
        'Extensions.triggerAction',
      ].includes(method),
    )
    .map(({ method, params }) => [method, params.url ?? params.targetId])
  assert.deepEqual(steps, [
    ['Target.createTarget', tabUrl],
    ['Target.activateTarget', `created-1-${tabUrl}`],
    ['Extensions.triggerAction', `tab-of-created-1-${tabUrl}`],
  ])
  assert.equal(browser.surfaceTargetId, 'popup-1')
  await browser.close()
})

// Value: protects=a declared page that never loads ends the start with that reason; fails_when=the popup opens over a page that is not there, or the start hangs; seam=the stand-in Chrome; no_claim=why a page does not load
test('launch says so when the page behind the popup does not load', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ siteState: '', clock: virtualClock() }),
  )
  // Act
  const error = await failureOf(
    launchOptions(root, {
      seed: [],
      tab: {
        hostPage: {
          kind: 'built-in',
          hostname: '127.0.0.1',
          pathname: '/index.html',
        },
        url: 'http://127.0.0.1:51234/index.html',
      },
    }),
    chrome,
  )
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(
    error.message,
    'The page that the popup opens over did not load.',
  )
})

/** Launches a popup run over a declared page and tells on which tab the action was pressed. */
async function pressedOver(
  root: string,
  behaviour: Parameters<typeof healthy>[0],
) {
  const chrome = fakeOwnedChrome(healthy(behaviour))
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      seed: [],
      tab: {
        hostPage: {
          kind: 'built-in',
          hostname: '127.0.0.1',
          pathname: '/app.html',
        },
        url: 'http://127.0.0.1:51234/app.html',
      },
    }),
    chrome.dependencies,
  )
  await browser.close()
  return chrome.commands.find(
    ({ method }) => method === 'Extensions.triggerAction',
  )?.params.targetId
}

// Value: protects=a page with a router, or one that redirects, can stand behind the popup; fails_when=its tab is looked for at the address it was opened with, and the start ends with a popup that did not open; seam=the stand-in Chrome's tabs; no_claim=how a real page changes its address
test('the action is pressed on the tab of a page that changed its own address', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  // Act
  const targetId = await pressedOver(root, {
    siteMovesTo: 'http://127.0.0.1:51234/app.html#/home',
  })
  // Assert
  assert.equal(targetId, 'tab-of-created-1-http://127.0.0.1:51234/app.html')
})

// Value: protects=a page that keeps loading, by a picture or a frame that does not come, still stands behind the popup; fails_when=the start waits for all of it and ends; seam=the stand-in Chrome; no_claim=what such a page shows
test('the popup opens over a page that is still loading when the wait for it ends', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  // Act
  const targetId = await pressedOver(root, {
    siteState: 'interactive',
    clock: virtualClock(),
  })
  // Assert
  assert.equal(targetId, 'tab-of-created-1-http://127.0.0.1:51234/app.html')
})

// Value: protects=a run starts although Chrome closes the popup again right after it opened, as it does now and then while another browser starts beside it; fails_when=the first lost popup ends the start, or the next press opens the extension's own page before the debugger is there; seam=the stand-in Chrome; no_claim=how often a real Chrome does it (4 of 36 openings of Chrome 154 beside two others)
test('the action is pressed again when the popup closes by itself', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ vanishingPopups: 2 }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  await browser.close()
  // Assert
  assert.equal(browser.surfaceTargetId, 'popup-1')
  assert.equal(
    chrome.commands.filter(
      ({ method }) => method === 'Extensions.triggerAction',
    ).length,
    3,
  )
  assert.equal(
    chrome.popupsSet.at(-1),
    `chrome-extension://${EXTENSION_ID}/popup.html`,
  )
})

// Value: protects=a popup that Chrome closes each time ends the start with that reason; fails_when=the start presses without end; seam=the stand-in Chrome; no_claim=why it closes
test('launch gives up when the popup closes after every press', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ vanishingPopups: 9 }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'POPUP_NOT_OPENED')
})

// Value: protects=the tab that the chat's seed left in front stays there and has the popup over it, as when a learner presses the icon there; fails_when=the empty first tab is brought forward for the press, so the extension names another page than the prepared one; seam=the stand-in Chrome's tabs; no_claim=what a real Chrome lets the extension read then (chromeExtensionOpeningRealChrome.test.ts)
test('the action is pressed on the tab in front when no page was declared', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ tabInFront: 'https://site.example/' }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  await browser.close()
  // Assert
  assert.deepEqual(
    chrome.commands
      .filter(({ method }) =>
        ['Target.activateTarget', 'Extensions.triggerAction'].includes(method),
      )
      .map(({ method, params }) => [method, params.targetId]),
    [
      ['Target.activateTarget', 'page-in-front'],
      ['Extensions.triggerAction', 'tab-in-front'],
    ],
  )
})

// Value: protects=the tab in front stays there when another tab shows the same address: Chrome names no page of a tab, so Codebook brings none forward; fails_when=the first page of that address comes to the front, and the extension reads another tab than the prepared one; seam=the stand-in Chrome's tabs; no_claim=which of them a real Chrome lists first
test('no tab is brought forward when two of them show one address', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ tabInFront: 'about:blank' }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  await browser.close()
  // Assert
  assert.equal(
    chrome.commands.some(({ method }) => method === 'Target.activateTarget'),
    false,
  )
  assert.equal(browser.surfaceTargetId, 'popup-1')
})

for (const { twinTab, pressed, outcome } of [
  {
    twinTab: 'behind',
    pressed: ['tab-of-created-1-http://127.0.0.1:51234/article.html'],
    outcome: undefined,
  },
  {
    twinTab: 'in-front-at-first',
    pressed: ['tab-of-created-1-http://127.0.0.1:51234/article.html'],
    outcome: undefined,
  },
  { twinTab: 'in-front', pressed: [], outcome: 'POPUP_NOT_OPENED' },
] as const) {
  // Value: protects=the popup stands over the declared page's own tab, also when another tab shows the same address: Chrome does not say which tab a page is in; fails_when=the action is pressed on the first tab of that address, so the extension works on another tab than the prepared one; seam=the stand-in Chrome's tabs; no_claim=how a second tab comes to that address
  test(`with a tab of the same address ${twinTab} the action is pressed on ${pressed.length === 0 ? 'none' : 'the declared page’s'}`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(healthy({ twinTab }))
    const options = launchOptions(root, {
      seed: [],
      tab: {
        hostPage: {
          kind: 'built-in',
          hostname: '127.0.0.1',
          pathname: '/article.html',
        },
        url: 'http://127.0.0.1:51234/article.html',
      },
    })
    // Act
    const failure = await launchOwnedExtensionBrowser(
      options,
      chrome.dependencies,
    ).then(
      (browser) => browser.close().then(() => undefined),
      (error: { code?: string }) => error.code,
    )
    // Assert
    assert.equal(failure, outcome)
    assert.deepEqual(
      chrome.commands
        .filter(({ method }) => method === 'Extensions.triggerAction')
        .map(({ params }) => params.targetId),
      pressed,
    )
  })
}

// Value: protects=a page behind the popup runs on although its hold failed halfway: Chrome can have taken the command and answered too late; fails_when=the session that holds the page is forgotten, so the page stands still for the whole run; seam=the stand-in Chrome's answers; no_claim=a hold that works (chromeExtensionOpeningRealChrome.test.ts)
test('a page whose hold fails is let go at once', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const tabUrl = 'http://127.0.0.1:51234/article.html'
  const chrome = fakeOwnedChrome(
    healthy({
      rejectMethod: {
        method: 'Debugger.pause',
        error: new FlatCdpCommandError(
          'Debugger.pause',
          undefined,
          'timed out',
        ),
      },
    }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      seed: [],
      tab: {
        hostPage: {
          kind: 'built-in',
          hostname: '127.0.0.1',
          pathname: '/article.html',
        },
        url: tabUrl,
      },
    }),
    chrome.dependencies,
  )
  // Assert
  const pausedAt = chrome.commands.findIndex(
    ({ method }) => method === 'Debugger.pause',
  )
  const { sessionId } = chrome.commands[pausedAt]!
  assert.deepEqual(chrome.commands.slice(pausedAt + 1, pausedAt + 3), [
    { method: 'Debugger.resume', params: {}, sessionId },
    { method: 'Target.detachFromTarget', params: { sessionId } },
  ])
  await browser.close()
})

// Value: protects=a popup opens in whichever window the action is pressed, and the extension finds its popups as it had set them: also with a second window from the seed, and with a popup for one tab; fails_when=the waiting page is set for the tab of one window alone and the real popup opens in the other one, or a tab's own popup is lost or replaced by the common one; seam=the stand-in Chrome's action; no_claim=which window a real Chrome picks
test('launch opens the popup that the extension set for the tab it is pressed on, among the tabs of several windows', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const own = `chrome-extension://${EXTENSION_ID}/popup.html?tab=22`
  const common = `chrome-extension://${EXTENSION_ID}/other.html`
  const chrome = fakeOwnedChrome(
    healthy({ tabIds: [11, 22], popupAddress: common, tabPopups: { 22: own } }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surfaceUrl: `chrome-extension://${EXTENSION_ID}/popup.html?tab=22`,
    }),
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceAddress, own)
  assert.deepEqual(chrome.popupsSet, [
    WAITING_URL,
    `22 ${WAITING_URL}`,
    common,
    `22 ${own}`,
  ])
  await browser.close()
})

// Value: protects=a popup-only extension opens as well: it has no worker to ask, and its own page is closed again before the action is pressed; fails_when=the start needs a worker, or the page stands beside the popup; seam=the stand-in Chrome; no_claim=real Chrome
test('launch asks a page of the extension about its popup when the extension has no worker', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, { seed: [], workerPath: undefined }),
    chrome.dependencies,
  )
  // Assert
  assert.deepEqual(
    chrome.commands
      .map(({ method }) => method)
      .filter((method) =>
        [
          'Target.createTarget',
          'Target.closeTarget',
          'Extensions.triggerAction',
        ].includes(method),
      )
      .slice(0, 3),
    ['Target.createTarget', 'Target.closeTarget', 'Extensions.triggerAction'],
  )
  assert.equal(browser.surfaceTargetId, 'popup-1')
  await browser.close()
})

for (const { popupAddress, tabPopups, label, message } of [
  {
    popupAddress: '',
    tabPopups: { 11: `chrome-extension://${EXTENSION_ID}/reader.html` },
    label: 'another popup for the tab in front alone',
    message:
      'The extension opens reader.html here, and this run is about popup.html.',
  },
  {
    popupAddress: '',
    label: 'no popup',
    message: 'The extension has set no popup for its action here.',
  },
  {
    popupAddress: `chrome-extension://${EXTENSION_ID}/other.html`,
    label: 'another page than the declared one',
    message:
      'The extension opens other.html here, and this run is about popup.html.',
  },
]) {
  // Value: protects=a run never shows another popup than the one it was declared for; fails_when=the declared page is opened although the extension set its action otherwise, which no press of a learner would show; seam=the stand-in Chrome's action; no_claim=when an extension sets its popup
  test(`launch fails with POPUP_NOT_OPENED when the extension set ${label} for its action`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(healthy({ popupAddress, tabPopups }))
    // Act
    const error = await failureOf(launchOptions(root), chrome)
    // Assert
    assert.equal(error.code, 'POPUP_NOT_OPENED')
    assert.equal(error.message, message)
    assert.equal(
      chrome.commands.some(
        ({ method }) => method === 'Extensions.triggerAction',
      ),
      false,
    )
  })
}

// Value: protects=TZ4; fails_when=a popup that never opens does not end the launch with POPUP_NOT_OPENED; no_claim=the 5 s bound's duration (the fake has no clock)
test('launch fails with POPUP_NOT_OPENED when the action opens no popup', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ popupOpens: false }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'POPUP_NOT_OPENED')
  assert.equal(
    error.message,
    "The extension's action opened no popup with the seeded state.",
  )
})

// Value: protects=TZ4 and B6 (the last look after the last pause still decides); fails_when=the last target look is sent with the spent budget's 1 ms timeout, so a real Chrome's answer arrives too late and the launch fails as RUNTIME_FAILED instead of POPUP_NOT_OPENED; no_claim=the 5 s bound's duration (the fake has no clock)
test('a popup that never opens still fails with POPUP_NOT_OPENED when Chrome takes a few milliseconds to answer each command', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ popupOpens: false, answerLatencyMs: 5 }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'POPUP_NOT_OPENED')
  assert.equal(
    error.message,
    "The extension's action opened no popup with the seeded state.",
  )
})

// Value: protects=a page surface and an empty seed; fails_when=a page run sends popup commands or opens the seed's host page; no_claim=real Chrome
test('a page surface is opened with createTarget, an empty seed opens no page of its own, and no popup action is triggered', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const surfaceUrl = `chrome-extension://${EXTENSION_ID}/page.html`
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: { kind: 'page', path: 'page.html' },
      surfaceUrl,
      seed: [],
    }),
    chrome.dependencies,
  )
  // Assert
  const opened = chrome.commands
    .filter(({ method }) => method === 'Target.createTarget')
    .map(({ params }) => params.url)
  assert.deepEqual(opened, [WAITING_URL])
  assert.equal(
    chrome.commands.some(({ method }) => method === 'Extensions.triggerAction'),
    false,
  )
  assert.equal(browser.surfaceTargetId, `created-1-${WAITING_URL}`)
  assert.equal(browser.waitingSurfaceUrl, WAITING_URL)
  assert.equal(browser.surfaceAddress, surfaceUrl)
  await browser.close()
})

// Value: protects=an extension that opens its own copy of the surface page on install leaves one page at the surface url for the debugger's tie, and the copy closes before the workers stop for the attach; fails_when=the copy stays open (the tie refuses with SURFACE_NOT_ATTACHED), the launch closes its own surface or a page at another url, or the close comes after the last worker stop; no_claim=real Chrome, the debugger's tie (vscodeChromeExtensionDebugger tests)
test("a page surface the extension also opened itself keeps the launch's own page and closes the extension's copy before the workers stop", async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const surfaceUrl = `chrome-extension://${EXTENSION_ID}/fullpage.html`
  const chrome = fakeOwnedChrome(
    healthy({
      extensionOwnPages: [
        `${surfaceUrl}#welcome`,
        `chrome-extension://${EXTENSION_ID}/welcome.html`,
      ],
    }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: { kind: 'page', path: 'fullpage.html' },
      surfaceUrl,
      seed: [],
    }),
    chrome.dependencies,
  )
  // Assert
  const closed = chrome.commands
    .filter(({ method }) => method === 'Target.closeTarget')
    .map(({ params }) => params.targetId)
  assert.deepEqual(closed, ['own-1'])
  assert.equal(browser.surfaceTargetId, `created-1-${WAITING_URL}`)
  assert.equal(browser.closedDuplicateSurfacePages, 1)
  const methods = chrome.commands.map(({ method }) => method)
  assert.ok(
    methods.indexOf('Target.closeTarget') <
      methods.lastIndexOf('ServiceWorker.stopAllWorkers'),
  )
  await browser.close()
})

// Value: protects=N62-2: a popup whose page the extension also opened in a tab is found as the popup the action opened, and the tab is the copy that closes; fails_when=the launch takes the extension's tab for the popup and closes the real popup; no_claim=real Chrome
test("a popup whose page the extension also opened in a tab is found as the popup, and the extension's tab closes", async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({
      extensionOwnPages: [`chrome-extension://${EXTENSION_ID}/popup.html`],
    }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceTargetId, 'popup-1')
  // The seed's own host page also closes; of the pages at the popup url only the extension's tab does.
  const closed = chrome.commands
    .filter(({ method }) => method === 'Target.closeTarget')
    .map(({ params }) => params.targetId)
  assert.equal(closed.includes('own-1'), true)
  assert.equal(closed.includes('popup-1'), false)
  assert.equal(browser.closedDuplicateSurfacePages, 1)
  await browser.close()
})

// Value: protects=N62-2 (CodeRabbit pass 8): a copy of the surface page whose close fails, as one that closed by itself meanwhile, ends nothing and is not counted as closed; fails_when=the failed close fails the launch with RUNTIME_FAILED, or the run lists a close that did not happen; no_claim=real Chrome, the debugger's tie still refusing a second page
test('a copy of the surface page whose close fails leaves the launch going and counts no close', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const surfaceUrl = `chrome-extension://${EXTENSION_ID}/fullpage.html`
  const chrome = fakeOwnedChrome(
    healthy({
      extensionOwnPages: [surfaceUrl],
      rejectMethod: {
        method: 'Target.closeTarget',
        error: new FlatCdpCommandError(
          'Target.closeTarget',
          -32602,
          'No target with given id found',
        ),
      },
    }),
  )
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: { kind: 'page', path: 'fullpage.html' },
      surfaceUrl,
      seed: [],
    }),
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceTargetId, `created-1-${WAITING_URL}`)
  assert.equal(browser.closedDuplicateSurfacePages, 0)
  await browser.close()
})

// Value: protects=N62-2: a launch whose extension opened no copy of the surface closes nothing; fails_when=the launch closes a page without a duplicate; no_claim=real Chrome
test('a page surface without a copy of the extension closes no page', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const surfaceUrl = `chrome-extension://${EXTENSION_ID}/page.html`
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: { kind: 'page', path: 'page.html' },
      surfaceUrl,
      seed: [],
    }),
    chrome.dependencies,
  )
  // Assert
  assert.equal(
    chrome.commands.some(({ method }) => method === 'Target.closeTarget'),
    false,
  )
  assert.equal(browser.closedDuplicateSurfacePages, 0)
  await browser.close()
})

// Value: protects=CR14; fails_when=a stop accepted during the install lets the sequence go on to the next step; no_claim=the stop's own handling
test('a stop accepted while the extension installs ends the launch before the workers are touched, and closes the browser', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const stop = new AbortController()
  const chrome = fakeOwnedChrome(
    healthy({
      onCommand: ({ method }) => {
        if (method === 'Extensions.loadUnpacked') stop.abort()
      },
    }),
  )
  // Act
  const error = await failureOf(launchOptions(root, {}, stop.signal), chrome)
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(
    chrome.commands.some(
      ({ method }) => method === 'ServiceWorker.stopAllWorkers',
    ),
    false,
  )
  assert.equal(chrome.closed(), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=CR12; fails_when=a profile that cannot be written leaves a folder or starts a browser; no_claim=Windows locks
test('a profile that cannot be prepared fails the start with no browser started and no folder left', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // Act
  const error = await failureOf(
    launchOptions(join(root, 'does-not-exist')),
    chrome,
  )
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(error.message, "The run's test profile could not be prepared.")
  // The system's detail stays in the cause, with the profile root hidden.
  assert.match(error.causeDetail, /ENOENT/)
  assert.equal(error.causeDetail.includes(root), false)
  assert.deepEqual(chrome.spawned, [])
})

// Value: protects=ER18's report; fails_when=a browser that does not end reports a confirmed exit; no_claim=real signals
test('close reports an unconfirmed exit instead of throwing when the browser does not end', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // A process that ignores every signal.
  const stubborn = { ...chrome.dependencies.stopper, signal: () => undefined }
  const second = await launchOwnedExtensionBrowser(launchOptions(root), {
    ...chrome.dependencies,
    stopper: stubborn,
  })
  // Act
  const closing = await second.close()
  // Assert
  assert.equal(closing.exitConfirmed, false)
  assert.equal(closing.profileLeft, false)
})

test('the debugging endpoint is read only from a complete file of Chrome’s two lines', () => {
  // Arrange
  const complete = '51234\n/devtools/browser/abc-def\n'
  // Act / Assert
  assert.deepEqual(readDevToolsActivePort(complete), {
    port: 51234,
    path: '/devtools/browser/abc-def',
  })
  assert.equal(readDevToolsActivePort('51234'), undefined)
  assert.equal(readDevToolsActivePort(''), undefined)
})

// Value: protects=the install wait reads only well-formed worker version reports: an entry without a version id, a script URL or a status, and a report without a list, are skipped; fails_when=a partial entry is read as a version (its missing status would hold the install wait for its whole bound) or the reader throws; no_claim=the shapes Chrome sends (real-Chrome test)
test('a worker version report is read only from entries with a version id, a script URL and a status', () => {
  // Arrange
  const report = {
    versions: [
      {
        versionId: '0',
        registrationId: '0',
        scriptURL: `chrome-extension://${EXTENSION_ID}/worker.js`,
        status: 'installing',
        runningStatus: 'running',
      },
      {
        versionId: '1',
        scriptURL: `chrome-extension://${EXTENSION_ID}/worker.js`,
      },
      null,
      'activated',
    ],
  }
  // Act
  const versions = readCdpWorkerVersions(report)
  const withoutList = readCdpWorkerVersions({ versions: 'activated' })
  // Assert
  assert.deepEqual(versions, [
    {
      versionId: '0',
      scriptURL: `chrome-extension://${EXTENSION_ID}/worker.js`,
      status: 'installing',
    },
  ])
  assert.deepEqual(withoutList, [])
})

// Value: protects=B7 (the stop-again branch); fails_when=a worker that starts with the popup is left running when the debugger attaches; no_claim=real worker timing
test('launch stops a worker that starts again when the popup opens, before it returns', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ workerStartsWithPopup: true }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  const methods = chrome.commands.map(({ method }) => method)
  const afterPopup = methods.slice(methods.indexOf('Extensions.triggerAction'))
  assert.equal(
    afterPopup.filter((method) => method === 'ServiceWorker.stopAllWorkers')
      .length >= 1,
    true,
  )
  await browser.close()
})

// Value: protects=TZ3 and the 1 s stop timeout; fails_when=a stop command that times out ends the launch, or is not sent again; no_claim=the real 1 s duration
test('launch sends the worker stop again after the first one times out and still succeeds', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ stopTimesOutOnce: true }))
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Assert
  const stops = chrome.commands.filter(
    ({ method }) => method === 'ServiceWorker.stopAllWorkers',
  )
  assert.equal(stops.length >= 2, true)
  await browser.close()
})

// Value: protects=B6 (the bound counts the whole wait); fails_when=a worker that never stops waits unbounded, or the failure loses its cause; no_claim=the 3 s duration (the fake sleeps instantly, the budget charges the nominal pause)
test('launch fails with RUNTIME_FAILED naming the still-listed worker when no stop ends it in time', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ stopLeavesWorker: true }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(
    error.message,
    'The extension’s service worker did not stop in time.',
  )
  assert.equal(
    error.causeDetail,
    `still listed: chrome-extension://${EXTENSION_ID}/worker.js`,
  )
})

// Value: protects=B6 (the last look after the last pause still decides); fails_when=the last worker look is sent with the spent budget's 1 ms timeout, so a real Chrome's answer arrives too late and the failure loses the still-listed worker; no_claim=the 3 s duration (the fake sleeps instantly, the budget charges the nominal pause)
test('a worker that never stops still fails naming the still-listed worker when Chrome takes a few milliseconds to answer each command', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ stopLeavesWorker: true, answerLatencyMs: 5 }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(
    error.message,
    'The extension’s service worker did not stop in time.',
  )
  assert.equal(
    error.causeDetail,
    `still listed: chrome-extension://${EXTENSION_ID}/worker.js`,
  )
})

/** The two orders in which the fake sends the version reports due at `ServiceWorker.enable`, with the words a test name gives each: Chrome reports the versions it already knows once the domain is on, and nothing promises that this comes before or after its answer. */
const ENABLE_REPORT_ORDERS: readonly {
  order: WorkerVersionReportOrder
  label: string
}[] = [
  {
    order: 'before-answer',
    label: 'version reports before the enable’s answer',
  },
  { order: 'after-answer', label: 'version reports after the enable’s answer' },
]

// The install wait's tests run in both orders of the version reports due at the enable.
for (const { order, label } of ENABLE_REPORT_ORDERS) {
  // Value: protects=Cycle 0155 task 2: the launch's first worker stop waits until Chrome has installed the freshly loaded extension's service worker, and the launch then sends the same commands as before; fails_when=ServiceWorker.stopAllWorkers is sent while the worker's version is installing, which makes Chrome fail the install for good, so the run has no worker to start (7 of 400 CI runs); no_claim=real Chrome's install timing or its failed install (chromeExtensionRealChrome.test.ts on the CI runner)
  test(`the launch's first worker stop waits until Chrome reports the installing worker activated, and the launch then goes on as before (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    // Chrome reports the version installing for the enable of the ServiceWorker domain, and activated 300 ms after the enable.
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [
          { afterMs: 0, status: 'installing' },
          { afterMs: 300, status: 'activated' },
        ],
      }),
    )
    // Act
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root),
      chrome.dependencies,
    )
    // Assert
    assert.deepEqual(
      chrome.workerStops.map(({ versionStatuses }) => versionStatuses),
      [{ '0': 'activated' }, { '0': 'activated' }, { '0': 'activated' }],
    )
    // 300 ms until the activation, then the 500 ms the worker has to be idle.
    assert.equal(chrome.workerStops[0]?.afterEnableMs, 800)
    assert.equal(browser.surfaceTargetId, 'popup-1')
    await browser.close()
  })

  // Value: protects=the version watch is attached before the ServiceWorker domain is enabled, and the report the enable brings ends the wait at its first look after that report: a worker that installed before the wait began is stopped at once when Chrome reports it before the enable's answer, and after one pause when Chrome reports it after the answer; fails_when=the listener is added after the enable (a report before the answer is missed and every launch waits the whole 10 s bound), or no report counts as a settled install (the stop goes out before Chrome reported any version); no_claim=which of the two orders real Chrome uses (real-Chrome test)
  test(`a worker Chrome reports activated for the enable of the ServiceWorker domain is stopped at the wait's first look after that report (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [{ afterMs: 0, status: 'activated' }],
      }),
    )
    // A report before the answer is seen by the look right after the enable; one after the answer by the look after the wait's first 100 ms pause.
    // The settled worker is idle for 500 ms before it is stopped.
    const stopAfterEnableMs = { 'before-answer': 500, 'after-answer': 600 }
    // Act
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root),
      chrome.dependencies,
    )
    // Assert
    assert.deepEqual(chrome.workerStops[0], {
      afterEnableMs: stopAfterEnableMs[order],
      versionStatuses: { '0': 'activated' },
    })
    await browser.close()
  })

  // Value: protects=the wait while Chrome has reported no version of the worker yet: the extension's registration can come after the ServiceWorker domain is enabled; fails_when=no report counts as a settled install, so the first stop goes out before the install even began; no_claim=real Chrome's order of the registration and the enable
  test(`a worker version Chrome first reports after the ServiceWorker domain is enabled still holds the first stop until it is activated (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [
          { afterMs: 200, status: 'new' },
          { afterMs: 300, status: 'installing' },
          { afterMs: 600, status: 'activated' },
        ],
      }),
    )
    // Act
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root),
      chrome.dependencies,
    )
    // Assert
    assert.deepEqual(chrome.workerStops[0], {
      // 600 ms until the activation, then the 500 ms the worker has to be idle.
      afterEnableMs: 1_100,
      versionStatuses: { '0': 'activated' },
    })
    await browser.close()
  })

  // Value: protects=a worker that cannot install (a syntax error, as in the broken-worker fixture) ends the install wait as soon as Chrome reports its version redundant, and the launch stops the workers and goes on; fails_when=the wait accepts only activated, so such an extension waits the whole 10 s bound, or a redundant version fails the launch; no_claim=Chrome's own reports of a broken worker (real-Chrome test of the broken-worker fixture)
  test(`a worker version that ends redundant, as one that cannot install, ends the wait at once and the launch goes on (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [
          { afterMs: 0, status: 'new' },
          { afterMs: 100, status: 'redundant' },
        ],
      }),
    )
    // Act
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root),
      chrome.dependencies,
    )
    // Assert
    assert.deepEqual(chrome.workerStops[0], {
      // One pause until the report, then the 500 ms the worker has to be idle.
      afterEnableMs: 600,
      versionStatuses: { '0': 'redundant' },
    })
    assert.equal(browser.surfaceTargetId, 'popup-1')
    await browser.close()
  })

  // Value: protects=the install wait reads only the extension's own worker and waits for each of its versions, and leaves no listener behind: another origin's version that never settles is ignored, a second version of the extension's worker holds the first stop until it settles too, and the version listener and the wait's close listener are gone after the launch; fails_when=the origin filter is dropped (a foreign worker holds every launch for the 10 s bound), the wait ends once one own version settles (the stop lands while the other one installs), or a listener of the wait stays registered; no_claim=which versions real Chrome reports in a fresh test profile
  test(`the install wait ignores another origin's version, waits until every version of the extension's worker settles and removes its listeners (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [
          // Another extension's worker, which stays installing for good.
          {
            afterMs: 0,
            status: 'installing',
            versionId: '7',
            scriptURL: `chrome-extension://${OTHER_EXTENSION_ID}/background.js`,
          },
          { afterMs: 0, status: 'installing' },
          { afterMs: 200, status: 'new', versionId: '1' },
          { afterMs: 300, status: 'activated' },
          { afterMs: 400, status: 'installing', versionId: '1' },
          { afterMs: 500, status: 'activated', versionId: '1' },
        ],
      }),
    )
    // Act
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root),
      chrome.dependencies,
    )
    // Assert
    assert.deepEqual(chrome.workerStops[0], {
      // 500 ms until both versions settled, then the 500 ms the worker has to be idle.
      afterEnableMs: 1_000,
      versionStatuses: {
        '0': 'activated',
        '1': 'activated',
        '7': 'installing',
      },
    })
    // The one close listener left is the launch's loss watch (onLost).
    assert.deepEqual(
      {
        versionListeners: chrome.eventListenerCount(
          'ServiceWorker.workerVersionUpdated',
        ),
        closeListeners: chrome.closeListenerCount(),
      },
      { versionListeners: 0, closeListeners: 1 },
    )
    await browser.close()
  })

  // Value: protects=a popup-only extension (no background.service_worker) is never held by the install wait; fails_when=the wait runs for an extension without a worker, whose version Chrome never reports, so its launch waits the whole 10 s bound; no_claim=real Chrome's reports for a popup-only extension
  test(`an extension without a service worker is stopped right after the ServiceWorker domain is enabled, with no wait for an install (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    // No version is ever reported, as for an extension without a worker: a launch that waited would wait its whole bound.
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [],
      }),
    )
    const options = launchOptions(root)
    delete options.run.workerPath
    // Act
    const browser = await launchOwnedExtensionBrowser(
      options,
      chrome.dependencies,
    )
    // Assert
    assert.deepEqual(chrome.workerStops[0], {
      afterEnableMs: 0,
      versionStatuses: {},
    })
    assert.equal(browser.surfaceTargetId, 'popup-1')
    await browser.close()
  })

  // Value: protects=the install wait's bound: a version that never settles ends the launch at the 10 s bound with RUNTIME_FAILED naming its last reported status, before any worker stop or seed, and the browser is ended and its profile removed as for the launch's other failures; fails_when=the launch stops the worker at the bound (Chrome then fails the install still under way for good and the run has no worker), the wait has no bound or ends early, the failure does not name the status, or the browser or the profile stays; why_new=Codex in both ship pass 1 passes: a spent bound returned as a settled install, so the launch sent ServiceWorker.stopAllWorkers onto an installing version; seam=fakeOwnedChrome's virtual clock and version reports; no_claim=the real 10 s (the fake sleeps on a virtual clock), or how often a real install outlasts it
  test(`a worker version that never settles ends the launch at the 10 s bound with RUNTIME_FAILED naming its last status, before any worker stop or seed, and closes the browser (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const clock = virtualClock()
    const chrome = fakeOwnedChrome(
      healthy({
        clock,
        enableReportOrder: order,
        workerVersionReports: [{ afterMs: 0, status: 'installing' }],
      }),
    )
    const launchedAt = clock.now()
    // Act
    const error = await failureOf(launchOptions(root), chrome)
    // Assert
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.equal(
      error.message,
      'The extension’s service worker did not finish installing within 10 s: Chrome last reported version 0 as installing.',
    )
    // Nothing is sent after the enable: no worker stop and no seed.
    assert.deepEqual(
      chrome.commands.map(({ method }) => method),
      [
        'Browser.getVersion',
        'Target.getTargets',
        'Target.attachToTarget',
        'Extensions.loadUnpacked',
        'ServiceWorker.enable',
      ],
    )
    // The wait's whole 10 s bound passed, and nothing more.
    assert.equal(clock.now() - launchedAt, 10_000)
    assert.equal(chrome.signals.includes('SIGTERM'), true)
    assert.equal(chrome.closed(), true)
    assert.deepEqual(await readdir(root), [])
  })

  // Value: protects=the install wait's bound when Chrome reports no version of a declared worker at all: the launch ends at the bound with RUNTIME_FAILED saying so, before any worker stop or seed, and removes the profile; fails_when=no report counts as a settled install at the bound, so the stop goes out while an install Chrome has not reported yet may begin; why_new=a spent bound now ends the launch (Codex, ship pass 1), and this is that failure's sentence without a version; seam=fakeOwnedChrome's virtual clock and an empty list of version reports; no_claim=that a real Chrome ever leaves a declared worker unreported for 10 s
  test(`a declared worker that Chrome reports no version of within the 10 s bound ends the launch with RUNTIME_FAILED saying so, before any worker stop or seed (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(
      healthy({
        clock: virtualClock(),
        enableReportOrder: order,
        workerVersionReports: [],
      }),
    )
    // Act
    const error = await failureOf(launchOptions(root), chrome)
    // Assert
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.equal(
      error.message,
      'The extension’s service worker did not finish installing within 10 s: Chrome reported no version of it.',
    )
    // Nothing is sent after the enable: no worker stop and no seed.
    assert.deepEqual(
      chrome.commands.map(({ method }) => method),
      [
        'Browser.getVersion',
        'Target.getTargets',
        'Target.attachToTarget',
        'Extensions.loadUnpacked',
        'ServiceWorker.enable',
      ],
    )
    assert.equal(chrome.closed(), true)
    assert.deepEqual(await readdir(root), [])
  })

  // Value: protects=CR14 during the install wait: a stop accepted at the install wait's first pause, which the test pins to the wait (after ServiceWorker.enable, in phase installing), ends the launch at the wait's next look; fails_when=the wait looks at the signal only after its 10 s bound, so a stopped start is held 10 s, or a worker stop is still sent; no_claim=the stop's own handling
  test(`a stop accepted while the launch waits for the worker install ends the launch at the next look, before any worker stop (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const clock = virtualClock()
    const stop = new AbortController()
    const chrome = fakeOwnedChrome(
      healthy({
        clock,
        enableReportOrder: order,
        workerVersionReports: [{ afterMs: 0, status: 'installing' }],
      }),
    )
    const phases: string[] = []
    let stopLanding:
      { lastCommand: string | undefined; phase: string | undefined } | undefined
    // The stop is accepted at the launch's first pause; the command and the phase it lands after pin that pause to the install wait.
    const dependencies = {
      ...chrome.dependencies,
      sleep: async (ms: number): Promise<void> => {
        if (!stop.signal.aborted) {
          stopLanding = {
            lastCommand: chrome.commands.at(-1)?.method,
            phase: phases.at(-1),
          }
          stop.abort()
        }
        await chrome.dependencies.sleep(ms)
      },
    }
    const launchedAt = clock.now()
    // Act
    const error = await launchOwnedExtensionBrowser(
      {
        ...launchOptions(root, {}, stop.signal),
        onPhase: (name) => phases.push(name),
      },
      dependencies,
    ).then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    // Assert
    assert.deepEqual(stopLanding, {
      lastCommand: 'ServiceWorker.enable',
      phase: 'installing',
    })
    assert.ok(error instanceof StudyError)
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.equal(
      error.message,
      'The start was stopped before the extension browser was ready.',
    )
    assert.deepEqual(chrome.workerStops, [])
    // One 100 ms pause of the wait passed, not its 10 s bound.
    assert.equal(clock.now() - launchedAt, 100)
    assert.deepEqual(await readdir(root), [])
  })

  // Value: protects=a Chrome lost during the install wait fails the launch as fast as before the wait existed: the wait ends at once when the connection ends, even in the middle of a pause, and the launch's next command reports BROWSER_LOST; fails_when=the wait looks only at the versions, its bound and the stop signal, so a crashed Chrome holds the launch in phase installing for the whole 10 s bound before the next command fails; no_claim=a real crash (the real connection's close: flatCdpConnection tests)
  test(`a connection to Chrome that ends while the launch waits for the worker install ends the wait at once and fails the launch as BROWSER_LOST (${label})`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(
      healthy({
        enableReportOrder: order,
        workerVersionReports: [{ afterMs: 0, status: 'installing' }],
      }),
    )
    const phases: string[] = []
    let pauseLanding:
      { lastCommand: string | undefined; phase: string | undefined } | undefined
    // The launch's first pause never ends by itself, and the connection ends 20 ms into it, as a crashed Chrome's does; the command and the phase the pause comes after pin it to the install wait.
    const dependencies = {
      ...chrome.dependencies,
      sleep: (ms: number): Promise<void> => {
        if (pauseLanding !== undefined) return chrome.dependencies.sleep(ms)
        pauseLanding = {
          lastCommand: chrome.commands.at(-1)?.method,
          phase: phases.at(-1),
        }
        setTimeout(() => chrome.dropConnection(), 20)
        return new Promise<void>(() => undefined)
      },
    }
    let outcome: unknown
    // Act
    void launchOwnedExtensionBrowser(
      { ...launchOptions(root), onPhase: (name) => phases.push(name) },
      dependencies,
    ).then(
      () => (outcome = 'launched'),
      (thrown: unknown) => (outcome = thrown),
    )
    // A wait that ignores the end never settles; one that ends at once settles about 20 ms into the pause, far within this budget.
    await waitUntil(
      () => outcome,
      'the launch to end once the connection to Chrome ended',
      5_000,
    )
    // Assert
    assert.deepEqual(pauseLanding, {
      lastCommand: 'ServiceWorker.enable',
      phase: 'installing',
    })
    assert.ok(outcome instanceof StudyError, String(outcome))
    assert.equal(outcome.code, 'BROWSER_LOST')
    assert.equal(outcome.message, 'Chrome ended during the start.')
    assert.deepEqual(chrome.workerStops, [])
    assert.deepEqual(await readdir(root), [])
  })
}

for (const phase of [
  'Browser.getVersion',
  'ServiceWorker.stopAllWorkers',
  'Runtime.evaluate',
  'Extensions.triggerAction',
]) {
  // Value: protects=CR14 and B6 (an accepted stop ends the launch in every phase); fails_when=a phase does not look at the signal, so the launch goes on to the next step; no_claim=the stop's own handling
  test(`a stop accepted at ${phase} ends the launch, ends the browser and removes the profile`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const stop = new AbortController()
    let fired = false
    const chrome = fakeOwnedChrome(
      healthy({
        onCommand: ({ method }) => {
          if (method === phase && !fired) {
            fired = true
            stop.abort()
          }
        },
      }),
    )
    // Act
    const error = await failureOf(launchOptions(root, {}, stop.signal), chrome)
    // Assert
    assert.equal(error.code, 'RUNTIME_FAILED')
    assert.equal(
      error.message,
      'The start was stopped before the extension browser was ready.',
    )
    assert.equal(chrome.signals.includes('SIGTERM'), true)
    assert.equal(chrome.closed(), true)
    assert.deepEqual(await readdir(root), [])
  })
}

// Value: protects=CR14 (a stop accepted while Chrome starts); fails_when=the wait for DevToolsActivePort ignores the signal; no_claim=the real file
test('a stop accepted right after the spawn ends the launch before any connection and ends the browser', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const stop = new AbortController()
  const chrome = fakeOwnedChrome(healthy())
  let connected = false
  const dependencies = {
    ...chrome.dependencies,
    spawnBrowser: (executable: string, args: string[]) => {
      const browser = chrome.dependencies.spawnBrowser(executable, args)
      stop.abort()
      return browser
    },
    connect: async (url: string, timeoutMs: number) => {
      connected = true
      return chrome.dependencies.connect(url, timeoutMs)
    },
  }
  // Act
  const error = await launchOwnedExtensionBrowser(
    launchOptions(root, {}, stop.signal),
    dependencies,
  ).then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  // Assert
  assert.equal(error instanceof StudyError && error.code, 'RUNTIME_FAILED')
  assert.equal(connected, false)
  assert.equal(chrome.signals.includes('SIGTERM'), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=ER18; fails_when=a connection that cannot be opened leaves the browser or the profile, or throws a raw error; no_claim=real sockets
test('launch fails with RUNTIME_FAILED when the debugging connection cannot be opened, with the profile path hidden in the cause', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const dependencies = {
    ...chrome.dependencies,
    connect: async (): Promise<never> => {
      throw new Error(`connect ECONNREFUSED near ${root}/codebook-browser-x`)
    },
  }
  // Act
  const error = await launchOwnedExtensionBrowser(
    launchOptions(root),
    dependencies,
  ).then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(error.message, 'The extension browser could not be started.')
  assert.equal(chrome.signals.includes('SIGTERM'), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=ER18; fails_when=a spawn that ends before it publishes its port is reported as a timeout or leaves the folder; no_claim=Chrome's real startup failures
test('launch fails with RUNTIME_FAILED when Chrome ends before it publishes its debugging port, and removes the profile', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ exitsAtSpawn: true }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(error.message, 'Chrome ended before it was ready.')
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=B4 (every command failure is a StudyError); fails_when=an unmapped command's failure escapes as a raw FlatCdpCommandError, or shows the extension root; no_claim=which commands Chrome fails
test('a failing unmapped command ends the launch as RUNTIME_FAILED with the cause masked and the root hidden', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({
      rejectMethod: {
        method: 'Browser.getVersion',
        error: new FlatCdpCommandError(
          'Browser.getVersion',
          -32000,
          `internal ${EXTENSION_ROOT}/x with Bearer abcdef0123456789`,
        ),
      },
    }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(error.message, 'The extension browser could not be started.')
  assert.equal(error.causeDetail.includes(EXTENSION_ROOT), false)
  assert.equal(error.causeDetail.includes('abcdef0123456789'), false)
  assert.equal(chrome.closed(), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=B4 and the BROWSER_LOST contract; fails_when=a connection lost outside loadUnpacked is reported as another code; no_claim=the debugger's own loss handling
test('a connection lost during an unmapped command ends the launch as BROWSER_LOST', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({
      rejectMethod: {
        method: 'Target.attachToTarget',
        error: new FlatCdpCommandError(
          'Target.attachToTarget',
          undefined,
          'CDP disconnected',
        ),
      },
    }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'BROWSER_LOST')
  assert.equal(error.message, 'Chrome ended during the start.')
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=B8; fails_when=the close signals only the main pid, leaving helpers that keep the profile busy; no_claim=real process groups (real-Chrome test)
test('close signals the browser through its process group first on POSIX', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // Act
  await browser.close()
  // Assert
  assert.deepEqual(chrome.signalledIds, [-987_654])
})

// Value: protects=ER18's report (profileLeft); fails_when=a folder that cannot be removed is reported as removed, or close throws; no_claim=Windows locks (POSIX permissions here)
test('close reports profileLeft when the profile folder cannot be removed', async (context) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) {
    context.skip('needs POSIX permissions and a user that is not root')
    return
  }
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  // A parent that refuses removals keeps the folder.
  await chmod(root, 0o555)
  // Act
  const closing = await browser.close().finally(() => chmod(root, 0o755))
  // Assert
  assert.deepEqual(closing, { profileLeft: true, exitConfirmed: true })
  assert.equal((await readdir(root)).length, 1)
})

// Value: protects=acceptance 4 (Chrome below 149 refused before launch); fails_when=an old Chrome is spawned or the refusal loses its code or sentence; no_claim=the version reader's real process
test('launch refuses Chrome 148 with CHROME_VERSION_UNSUPPORTED before any profile or browser exists', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ executableVersionText: 'Google Chrome 148.0.7778.96' }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'CHROME_VERSION_UNSUPPORTED')
  assert.equal(
    error.message,
    'Chrome 149 or later is needed to load an unpacked extension; found 148.0.7778.96.',
  )
  assert.deepEqual(chrome.versionReads, ['/chrome/bin/chrome'])
  assert.deepEqual(chrome.spawned, [])
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=the unreadable-version decision (refused, naming unknown); fails_when=an executable that prints no version is launched anyway; no_claim=why it printed nothing
test('launch refuses an executable whose version cannot be read, naming unknown, and spawns nothing', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ executableVersionText: '' }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'CHROME_VERSION_UNSUPPORTED')
  assert.equal(
    error.message,
    'Chrome 149 or later is needed to load an unpacked extension; found unknown.',
  )
  assert.deepEqual(chrome.spawned, [])
})

// Value: protects=the defence after connecting (the spawned browser's own product is judged); fails_when=a browser reporting Chrome 148 through Browser.getVersion is used or left open; no_claim=--version being right
test('launch refuses a connected browser that reports Chrome 148 and closes it', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ browserProduct: 'HeadlessChrome/148.0.7778.96' }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.code, 'CHROME_VERSION_UNSUPPORTED')
  assert.equal(
    error.message,
    'Chrome 149 or later is needed to load an unpacked extension; found 148.0.7778.96.',
  )
  assert.equal(chrome.closed(), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=CR15 (the run journals each phase); fails_when=a phase is missing, renamed, reordered or reported with a decreasing time for a popup run; no_claim=the debugger's phases
test('launch reports launching, installing and opening in order with non-decreasing elapsed milliseconds for a popup surface', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const reported: { name: string; elapsedMs: number }[] = []
  // Act
  const browser = await launchOwnedExtensionBrowser(
    {
      ...launchOptions(root),
      onPhase: (name, elapsedMs) => reported.push({ name, elapsedMs }),
    },
    chrome.dependencies,
  )
  // Assert
  assert.deepEqual(
    reported.map(({ name }) => name),
    ['launching', 'installing', 'opening'],
  )
  const times = reported.map(({ elapsedMs }) => elapsedMs)
  assert.ok((times[0] ?? -1) >= 0)
  assert.deepEqual(
    times,
    [...times].sort((left, right) => left - right),
  )
  await browser.close()
})

// Value: protects=CR15 for a page surface; fails_when=the page path skips or duplicates a phase; no_claim=elapsed accuracy
test('launch reports the same three phases for a page surface', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const names: string[] = []
  // Act
  const browser = await launchOwnedExtensionBrowser(
    {
      ...launchOptions(root, {
        surface: { kind: 'page', path: 'page.html' },
        surfaceUrl: `chrome-extension://${EXTENSION_ID}/page.html`,
        seed: [],
      }),
      onPhase: (name) => names.push(name),
    },
    chrome.dependencies,
  )
  // Assert
  assert.deepEqual(names, ['launching', 'installing', 'opening'])
  await browser.close()
})

// Value: protects=the launch surviving a faulty journal; fails_when=a throwing onPhase callback fails or aborts the launch; no_claim=what the callback does
test('a throwing onPhase callback does not break the launch', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  // Act
  const browser = await launchOwnedExtensionBrowser(
    {
      ...launchOptions(root),
      onPhase: () => {
        throw new Error('journal unavailable')
      },
    },
    chrome.dependencies,
  )
  // Assert
  assert.equal(browser.surfaceTargetId, 'popup-1')
  await browser.close()
})

// Value: protects=a popup-only extension (no background.service_worker): the launch opens its popup; fails_when=ServiceWorker.startWorker is sent for an extension without a worker, so the command fails and the launch with it; no_claim=real Chrome's answer to startWorker for a popup-only extension
test('a popup-only extension without a service worker opens its popup and is sent no startWorker', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const options = launchOptions(root)
  delete options.run.workerPath
  // Act
  const browser = await launchOwnedExtensionBrowser(
    options,
    chrome.dependencies,
  )
  // Assert
  const methods = chrome.commands.map(({ method }) => method)
  assert.equal(browser.surfaceTargetId, 'popup-1')
  assert.equal(methods.includes('ServiceWorker.startWorker'), false)
  assert.equal(methods.includes('Extensions.triggerAction'), true)
  await browser.close()
})

// Value: protects=the unmasked-detail finding: a Windows-style root, a real-path spelling of a linked root and a home path never reach Chrome's refusal message or cause, and a bearer token in Chrome's text is masked; fails_when=only the exact run.root string is replaced, or the detail is placed in the message; no_claim=real Chrome's wording
test('a load refusal never shows a Windows-style root, a real-path spelling or a home path, and masks a bearer token', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const realFolder = join(root, 'real-extension')
  await mkdir(realFolder)
  const linkedFolder = join(root, 'linked-extension')
  await symlink(realFolder, linkedFolder)
  const home = homedir()
  const detailOf = async (runRoot: string, text: string) => {
    const chrome = fakeOwnedChrome(healthy({ loadRejection: text }))
    return failureOf(launchOptions(root, { root: runRoot }), chrome)
  }
  // Act
  const windows = await detailOf(
    'C:\\Users\\ada\\project\\ext',
    'Cannot load C:\\Users\\ada\\project\\ext\\manifest.json with Bearer abcdefgh12345678',
  )
  const realPath = await detailOf(
    linkedFolder,
    `Cannot read ${realFolder}/manifest.json`,
  )
  const homePath = await detailOf(
    EXTENSION_ROOT,
    `Cannot read ${home}/secret/notes.txt`,
  )
  // Assert
  assert.equal(windows.message, 'Chrome did not load the extension.')
  assert.equal(windows.causeDetail.includes('ada'), false)
  assert.equal(windows.causeDetail.includes('abcdefgh12345678'), false)
  assert.match(windows.causeDetail, /Bearer \[masked\]/)
  assert.equal(realPath.causeDetail.includes(realFolder), false)
  assert.equal(realPath.message.includes(root), false)
  assert.equal(homePath.causeDetail, 'Cannot read ~/secret/notes.txt')
})

// Value: protects=the bound on Chrome's text in a cause; fails_when=a very long Chrome message is kept whole; no_claim=where the text is cut
test('a very long Chrome refusal is cut to 4096 characters in the cause', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy({ loadRejection: 'x'.repeat(10_000) }))
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.equal(error.causeDetail.length, 4096)
})

// Value: protects=the browser-lost contract (red team): the run is told once when the CDP socket closes or the process exits after the launch; fails_when=a loss is not announced, is announced twice or is announced after close() began; no_claim=real sockets (flatCdpConnection tests) or real exits
test('onLost fires once when the connection drops, once when the process exits, and never after close began', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const dropped = fakeOwnedChrome(healthy())
  const crashed = fakeOwnedChrome(healthy())
  const closed = fakeOwnedChrome(healthy())
  const droppedBrowser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    dropped.dependencies,
  )
  const crashedBrowser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    crashed.dependencies,
  )
  const closedBrowser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    closed.dependencies,
  )
  const told = { dropped: 0, crashed: 0, closed: 0 }
  droppedBrowser.onLost(() => (told.dropped += 1))
  crashedBrowser.onLost(() => (told.crashed += 1))
  closedBrowser.onLost(() => (told.closed += 1))
  // Act
  dropped.dropConnection()
  dropped.crashProcess()
  crashed.crashProcess()
  await closedBrowser.close()
  closed.crashProcess()
  // Assert
  assert.deepEqual(told, { dropped: 1, crashed: 1, closed: 0 })
  await droppedBrowser.close()
  await crashedBrowser.close()
})

// Value: protects=the surface-session contract (red team): the executor gets a flat session on the surface target with Page and Runtime enabled; fails_when=nothing attaches to the surface or a domain is left disabled; no_claim=real Chrome (real-Chrome test)
test('attachSurface attaches a flat session to the surface and enables Page and Runtime on it', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    chrome.dependencies,
  )
  chrome.commands.length = 0
  // Act
  const sessionId = await browser.attachSurface()
  // Assert
  assert.equal(sessionId, 'session-popup-1')
  assert.deepEqual(
    chrome.commands.map(({ method, params, sessionId: session }) => ({
      method,
      params,
      session,
    })),
    [
      {
        method: 'Target.attachToTarget',
        params: { targetId: 'popup-1', flatten: true },
        session: undefined,
      },
      { method: 'Page.enable', params: {}, session: 'session-popup-1' },
      { method: 'Runtime.enable', params: {}, session: 'session-popup-1' },
    ],
  )
  await browser.close()
})

for (const { kind, surface, surfaceUrl, viewport, size } of [
  {
    kind: "an extension's own page",
    surface: { kind: 'page' as const, path: 'options.html' },
    surfaceUrl: `chrome-extension://${EXTENSION_ID}/options.html`,
    size: { width: 1280, height: 800 },
  },
  {
    kind: 'the page that a content script runs in, at a declared size,',
    viewport: { width: 390, height: 844 },
    size: { width: 390, height: 844 },
    surface: {
      kind: 'content-script' as const,
      path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
    },
    surfaceUrl: 'http://127.0.0.1:41234/index.html',
  },
]) {
  // Value: protects=the layout that a page chooses as it starts: it has the run's size while nothing of it is open yet; fails_when=the launch opens the page at its address, or the session that lasts gives it no size; seam=the stand-in Chrome; no_claim=what the page reads (surfaceSizeRealChrome)
  test(`${kind} gets its size before the run sends it to its address`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const chrome = fakeOwnedChrome(healthy())
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root, {
        surface,
        surfaceUrl,
        seed: [],
        ...(viewport && { viewport }),
      }),
      chrome.dependencies,
    )
    // Act
    const sessionId = await browser.attachSurface()
    // Assert
    assert.equal(
      chrome.commands.some(({ params }) => params.url === surfaceUrl),
      false,
    )
    assert.equal(browser.surfaceAddress, surfaceUrl)
    const last = chrome.commands.at(-1)
    assert.deepEqual(
      [last?.method, last?.params, last?.sessionId],
      [
        'Emulation.setDeviceMetricsOverride',
        {
          ...size,
          screenWidth: size.width,
          screenHeight: size.height,
          deviceScaleFactor: 1,
          mobile: false,
        },
        sessionId,
      ],
    )
    await browser.close()
  })
}

// Value: protects=the CHROME_COMMAND_UNAVAILABLE sentence names the minimum Chrome version from its constant; fails_when=the sentence carries a literal that drifts from the constant; no_claim=the recovery text (errors tests)
test('CHROME_COMMAND_UNAVAILABLE names the minimum Chrome version', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(
    healthy({ missingMethod: 'ServiceWorker.stopAllWorkers' }),
  )
  // Act
  const error = await failureOf(launchOptions(root), chrome)
  // Assert
  assert.match(error.message, /Chrome for Testing 149 or later\.$/)
})

// Value: protects=the pid proof of the orphan sweep (one transient write failure must not fail a launch); fails_when=the first failed pid write fails the launch or is never retried; no_claim=real file errors
test('launch proceeds when the first write of the browser pid fails and the retry succeeds', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const writtenPids: (number | undefined)[] = []
  let attempts = 0
  const dependencies = {
    ...chrome.dependencies,
    writeBrowserMarker: async (
      _folder: string,
      marker: { executable: string; pid?: number },
    ): Promise<void> => {
      attempts += 1
      if (attempts === 1) throw new Error('EIO: transient')
      writtenPids.push(marker.pid)
    },
  }
  // Act
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root),
    dependencies,
  )
  // Assert
  assert.equal(attempts, 2)
  assert.deepEqual(writtenPids, [987_654])
  assert.deepEqual(await browser.close(), {
    profileLeft: false,
    exitConfirmed: true,
  })
})

// Value: protects=the pid proof of the orphan sweep (a browser whose pid is not recorded must not run on); fails_when=two failed pid writes are swallowed, or the browser or profile is left behind, or the profile path shows in the cause; no_claim=real file errors
test('launch fails with RUNTIME_FAILED, closes the browser and removes the profile when the browser pid cannot be recorded twice', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  let attempts = 0
  const dependencies = {
    ...chrome.dependencies,
    writeBrowserMarker: async (folder: string): Promise<void> => {
      attempts += 1
      throw new Error(`EACCES: permission denied, open '${folder}/marker'`)
    },
  }
  // Act
  const error = await launchOwnedExtensionBrowser(
    launchOptions(root),
    dependencies,
  ).then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  // Assert
  assert.ok(error instanceof StudyError)
  assert.equal(error.code, 'RUNTIME_FAILED')
  assert.equal(error.message, "The run's test profile could not be prepared.")
  assert.equal(error.causeDetail.includes(root), false)
  assert.equal(attempts, 2)
  assert.equal(chrome.signals.includes('SIGTERM'), true)
  assert.deepEqual(await readdir(root), [])
})

// Value: protects=content-script storage leases reuse the persistent worker helper session opened in the background before the host page (so workers stop before the host page loads and the host page stays foreground-visible), invalidate on Target.targetDestroyed, fall back to a temporary background extension target closed on release, skip post-load worker stop on content-script-only runs, and refuse an expired deadline; fails_when=background:true is dropped, stopAllWorkers runs after opening the host page, a dead persistent session keeps returning, or temporary targets leak; no_claim=real Chrome Target events
test('content-script launch creates a background worker helper before the host page, reuses its storage lease, invalidates on destruction, and falls back cleanly', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: 'http://127.0.0.1:41234/index.html',
      needsWorkerHost: true,
    }),
    chrome.dependencies,
  )
  context.after(() => browser.close())
  assert.ok(browser.workerHostTargetId)
  assert.ok(browser.acquireExtensionStorageSession)

  // Once after the install and once after the seed.
  assert.equal(browser.stoppedWorkersCount, 2)
  // Verify launch ordering: background manifest.json helper + foreground host page (no post-load worker stop during launch so startup messages finish before OwnedChromeExtensionRun stops workers ahead of js-debug attach)
  const createTargets = chrome.commands.filter(
    (c) => c.method === 'Target.createTarget',
  )
  const helperCreate = createTargets.findLast((c) =>
    String(c.params.url ?? '').endsWith('/manifest.json'),
  )
  // The run sends it to its address once it has its size.
  const hostCreate = createTargets.find((c) => c.params.url === 'about:blank')
  assert.equal(helperCreate?.params.background, true)
  assert.equal(hostCreate?.params.background, undefined)
  const helperCreateIndex = chrome.commands.findLastIndex(
    (c) =>
      c.method === 'Target.createTarget' &&
      String(c.params.url ?? '').endsWith('/manifest.json'),
  )
  const hostCreateIndex = chrome.commands.findIndex(
    (c) => c.method === 'Target.createTarget' && c.params.url === 'about:blank',
  )
  assert.ok(
    helperCreateIndex >= 0 && helperCreateIndex < hostCreateIndex,
    'expected background manifest.json helper target to be created before the content-script host page',
  )
  const lastStopIndex = chrome.commands.findLastIndex(
    (c) => c.method === 'ServiceWorker.stopAllWorkers',
  )
  assert.ok(
    lastStopIndex >= 0 && lastStopIndex < hostCreateIndex,
    'expected stopAllWorkers before opening the content-script host page',
  )

  // Act 1: Two consecutive leases reuse one persistent Target.attachToTarget on workerHostTargetId
  chrome.commands.length = 0
  const lease1 = await browser.acquireExtensionStorageSession(2_000)
  const lease2 = await browser.acquireExtensionStorageSession(2_000)
  await lease1.close()
  await lease2.close()

  // Assert 1
  assert.equal(lease1.sessionId, lease2.sessionId)
  assert.equal(
    chrome.commands.filter((c) => c.method === 'Target.attachToTarget').length,
    1,
  )
  assert.equal(
    chrome.commands.filter((c) => c.method === 'Target.createTarget').length,
    0,
  )

  // Act 2: Destroying the persistent worker helper invalidates cache and falls back to a background temp target closed on release
  chrome.commands.length = 0
  chrome.emitEvent('Target.targetDestroyed', {
    targetId: browser.workerHostTargetId,
  })
  const fallbackLease = await browser.acquireExtensionStorageSession(2_000)
  assert.notEqual(fallbackLease.sessionId, lease1.sessionId)
  await fallbackLease.close()

  // Assert 2: Temp target was created in background, attached, and closed
  const tempCreates = chrome.commands.filter(
    (c) => c.method === 'Target.createTarget',
  )
  assert.equal(tempCreates.length, 1)
  assert.equal(tempCreates[0]?.params.background, true)
  assert.equal(
    chrome.commands.filter((c) => c.method === 'Target.closeTarget').length,
    1,
  )

  // Act 3: Non-positive deadline refuses without creating a temp target
  chrome.commands.length = 0
  await assert.rejects(
    () => browser.acquireExtensionStorageSession!(0),
    /timed out/,
  )
  assert.equal(
    chrome.commands.filter((c) => c.method === 'Target.createTarget').length,
    0,
  )

  // Act 4: Content-script-only run (needsWorkerHost: false) opens no worker helper and runs no post-load stopAllWorkers
  const chrome2 = fakeOwnedChrome(healthy())
  const browser2 = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: 'http://127.0.0.1:41234/index.html',
      needsWorkerHost: false,
      seed: [],
    }),
    chrome2.dependencies,
  )
  context.after(() => browser2.close())
  assert.equal(browser2.workerHostTargetId, undefined)
  const hostCreate2 = chrome2.commands.findIndex(
    (c) => c.method === 'Target.createTarget' && c.params.url === 'about:blank',
  )
  const stopAfterHost2 = chrome2.commands
    .slice(hostCreate2 + 1)
    .some((c) => c.method === 'ServiceWorker.stopAllWorkers')
  assert.equal(stopAfterHost2, false)

  // Act 5: Failed Target.createTarget in storage lease fallback never closes a pre-existing unrelated manifest.json tab
  const manifestUrl = `chrome-extension://${EXTENSION_ID}/manifest.json`
  const chrome3 = fakeOwnedChrome(
    healthy({
      extensionOwnPages: [manifestUrl],
      onCommand: ({ method, params }) => {
        if (
          method === 'Target.createTarget' &&
          params.url === manifestUrl &&
          params.background === true
        )
          throw new Error('simulated Target.createTarget timeout')
      },
    }),
  )
  const browser3 = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: 'http://127.0.0.1:41234/index.html',
      needsWorkerHost: false,
      seed: [],
    }),
    chrome3.dependencies,
  )
  context.after(() => browser3.close())
  chrome3.commands.length = 0
  await assert.rejects(
    () => browser3.acquireExtensionStorageSession!(2_000),
    /simulated Target\.createTarget timeout/,
  )
  await new Promise((resolve) => setTimeout(resolve, 20)) // gstack-timing-ok: allow best-effort cleanup microtasks to drain before asserting own-1 stayed open
  const closedIds = chrome3.commands
    .filter((c) => c.method === 'Target.closeTarget')
    .map((c) => c.params.targetId)
  assert.equal(closedIds.includes('own-1'), false)

  // Act 6: Target.targetDestroyed before Target.attachToTarget resolves never returns the destroyed helper session, and failed initial Target.getTargets never closes workerHostTargetId
  let helperAttachFired = false
  let failGetTargetsAfterAttach = false
  let failTempCreate = false
  let helperTargetId = ''
  const chrome4 = fakeOwnedChrome(
    healthy({
      onCommand: ({ method, params }) => {
        if (
          method === 'Target.attachToTarget' &&
          params.targetId === helperTargetId &&
          !helperAttachFired
        ) {
          helperAttachFired = true
          // Simulate Chrome sending Target.targetDestroyed before the attach reply resolves
          chrome4.emitEvent('Target.targetDestroyed', {
            targetId: helperTargetId,
          })
          return
        }
        if (method === 'Target.getTargets' && failGetTargetsAfterAttach) {
          throw new Error('Target.getTargets failed')
        }
        if (
          method === 'Target.createTarget' &&
          failTempCreate &&
          params.url === manifestUrl &&
          params.background === true
        ) {
          throw new Error('temp create failed')
        }
      },
    }),
  )
  const browser4 = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: 'http://127.0.0.1:41234/index.html',
      needsWorkerHost: true,
      seed: [],
    }),
    chrome4.dependencies,
  )
  context.after(() => browser4.close())
  helperTargetId = browser4.workerHostTargetId ?? ''
  assert.ok(helperTargetId)
  // First lease hits the destroyed-during-attach race and falls back cleanly to a temporary target (creating a temp tab instead of returning the destroyed helper session)
  chrome4.commands.length = 0
  const raceLease = await browser4.acquireExtensionStorageSession!(2_000)
  assert.equal(
    chrome4.commands.filter((c) => c.method === 'Target.createTarget').length,
    1,
  )
  await raceLease.close()

  // Second lease fails both initial Target.getTargets and Target.createTarget: recovery must NOT close helperTargetId
  chrome4.commands.length = 0
  failGetTargetsAfterAttach = true
  failTempCreate = true
  await assert.rejects(
    () => browser4.acquireExtensionStorageSession!(2_000),
    /temp create failed/,
  )
  await new Promise((resolve) => setTimeout(resolve, 20)) // gstack-timing-ok: let any spurious recovery microtask settle
  const closedAfterListFail = chrome4.commands
    .filter((c) => c.method === 'Target.closeTarget')
    .map((c) => c.params.targetId)
  assert.equal(closedAfterListFail.includes(helperTargetId), false)

  // Act 7: Temporary lease bounds Target.getTargets and recomputes remaining time before Target.createTarget
  let slowGetTargets = false
  let getTargetsTimeout: number | undefined
  const chrome5 = fakeOwnedChrome(healthy())
  const wrappedDeps5 = {
    ...chrome5.dependencies,
    connect: async (url: string, connectTimeoutMs: number) => {
      const conn = await chrome5.dependencies.connect(url, connectTimeoutMs)
      return {
        ...conn,
        request: async (
          method: string,
          params: Record<string, unknown>,
          sessionId?: string,
          timeoutMs?: number,
        ) => {
          if (method === 'Target.getTargets' && slowGetTargets) {
            getTargetsTimeout = timeoutMs
            await new Promise((resolve) => setTimeout(resolve, 70)) // gstack-timing-ok: exceed the 40 ms lease budget during listing
          }
          return conn.request(method, params, sessionId, timeoutMs)
        },
      }
    },
  }
  const browser5 = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: 'http://127.0.0.1:41234/index.html',
      needsWorkerHost: false,
      seed: [],
    }),
    wrappedDeps5,
  )
  context.after(() => browser5.close())
  chrome5.commands.length = 0
  slowGetTargets = true
  await assert.rejects(
    () => browser5.acquireExtensionStorageSession!(40),
    /timed out/,
  )
  assert.ok(
    getTargetsTimeout !== undefined && getTargetsTimeout <= 40,
    `expected bounded Target.getTargets timeout, got ${getTargetsTimeout}`,
  )
  assert.equal(
    chrome5.commands.filter((c) => c.method === 'Target.createTarget').length,
    0,
  )
})

// Value: protects=the button is found for the run's page although Chrome lists a hidden page of its own as a tab that is gone a moment later, and it is pressed once on that page's tab; fails_when=the vanished tab ends the action, or another tab is pressed (seen in 1 of 20 runs of the real Chrome); no_claim=which tabs a real Chrome lists
test('the toolbar button is found beside a tab that goes away while it is asked', async (context) => {
  // Arrange
  const root = await profileRoot(context)
  const chrome = fakeOwnedChrome(healthy())
  const connection = await chrome.dependencies.connect('ws://fake', 1_000)
  const surfaceUrl = `chrome-extension://${EXTENSION_ID}/list.html`
  const browser = await launchOwnedExtensionBrowser(
    launchOptions(root, {
      surface: { kind: 'page', path: 'list.html' },
      surfaceUrl,
    }),
    {
      ...chrome.dependencies,
      connect: async () => ({
        ...connection,
        request: async (method, params, sessionId, timeoutMs) => {
          // The first tab of the list is gone once somebody attaches to it.
          if (method === 'Target.attachToTarget' && params.targetId === 'tab-1')
            throw new FlatCdpCommandError(
              method,
              -32602,
              'No target with given id found',
            )
          if (method === 'Target.setAutoAttach' && sessionId)
            chrome.emitEvent(
              'Target.attachedToTarget',
              {
                sessionId: 'page-of-tab',
                targetInfo: {
                  targetId: sessionId.replace('session-tab-of-', ''),
                  type: 'page',
                  url: surfaceUrl,
                },
              },
              sessionId,
            )
          return connection.request(method, params, sessionId, timeoutMs)
        },
      }),
    },
  )

  // Act
  const button = await browser.toolbarButton?.()
  await button?.press()

  // Assert
  assert.deepEqual(
    chrome.commands
      .filter(({ method }) => method === 'Extensions.triggerAction')
      .map(({ params }) => params),
    [{ id: EXTENSION_ID, targetId: `tab-of-${browser.surfaceTargetId}` }],
  )
  await browser.close()
})

for (const { name, isWorkerSilent, expected } of [
  {
    name: 'of a worker that has ended, which is started for it',
    isWorkerSilent: false,
    expected: ['the worker'],
  },
  {
    name: 'of a page of the extension when the ending worker stays there and does not answer',
    isWorkerSilent: true,
    expected: ['the worker', 'a page'],
  },
]) {
  // Value: protects=a button over a page with a content script is pressed although the extension's worker has ended or is just ending, as it does half a minute after its last work, and the extension hears of no page of Codebook's where its worker can answer; fails_when=a silent worker refuses the action (seen in 1 of 4 runs of the real Chrome after 40 s), or a page is opened beside a worker that answers; no_claim=when a real worker ends
  test(`the state of the toolbar button is asked ${name}`, async (context) => {
    // Arrange
    const root = await profileRoot(context)
    const asked: string[] = []
    const chrome = fakeOwnedChrome(
      healthy({
        chromeApi: {
          tabs: { query: async () => [{ id: 11 }] },
          action: { isEnabled: async () => true, getPopup: async () => '' },
          storage: { local: { set: async () => undefined } },
        },
        neverAnswers: ({ method, params, sessionId }) => {
          if (
            method !== 'Runtime.evaluate' ||
            !String(params.expression).includes('isEnabled')
          )
            return false
          const isWorker = sessionId?.startsWith('session-worker-') === true
          asked.push(isWorker ? 'the worker' : 'a page')
          return isWorker && isWorkerSilent
        },
      }),
    )
    const connection = await chrome.dependencies.connect('ws://fake', 1_000)
    const browser = await launchOwnedExtensionBrowser(
      launchOptions(root, {
        surface: {
          kind: 'content-script',
          path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
        },
        surfaceUrl: 'http://127.0.0.1:41234/index.html',
        seed: [],
      }),
      {
        ...chrome.dependencies,
        connect: async () => ({
          ...connection,
          request: async (method, params, sessionId, timeoutMs) => {
            if (method === 'Target.setAutoAttach' && sessionId)
              chrome.emitEvent(
                'Target.attachedToTarget',
                {
                  sessionId: 'page-of-tab',
                  targetInfo: {
                    targetId: sessionId.replace('session-tab-of-', ''),
                    type: 'page',
                    url: 'http://127.0.0.1:41234/index.html',
                  },
                },
                sessionId,
              )
            return connection.request(method, params, sessionId, timeoutMs)
          },
        }),
      },
    )
    // Act
    const button = await browser.toolbarButton?.()
    const state = await button?.readState()

    // Assert
    assert.deepEqual(asked, expected)
    assert.deepEqual(state, {
      isEnabled: true,
      mayBeOnByRules: false,
      popup: '',
      opensPanel: false,
    })
    await browser.close()
  })
}
