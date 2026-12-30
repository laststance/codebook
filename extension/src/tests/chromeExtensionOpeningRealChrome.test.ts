// Real-Chrome tests of how the popup of an extension opens: over which tab, with which state, and what is heard of the parts the extension starts then.
// Runbook: pnpm --dir extension build && node --test --test-timeout=120000 extension/dist/tests/chromeExtensionOpeningRealChrome.test.js
import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { WebSocketServer } from 'ws'

import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import type { OwnedExtensionBrowser } from '../chromeExtensionContracts'
import { ExtensionRequestRecorder } from '../extensionRequestRecorder'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { startContentScriptHostServer } from '../utils/startContentScriptHostServer'

import { openOwnSurface } from './utils/openOwnSurface'
import { removeTestFolder } from './utils/removeTestFolder'
import { requireChrome } from './utils/requireChrome'

const TEST_TIMEOUT_MS = 110_000

/** Writes a made-up extension; its popup is `popup.html`, which runs `popup.js`. */
async function writeExtension(
  context: TestContext,
  files: Record<string, string>,
): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-opening-extension-')),
  )
  context.after(() => removeTestFolder(folder))
  const all = {
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Opens',
      version: '1.0',
      permissions: ['tabs', 'storage', 'offscreen'],
      host_permissions: ['http://127.0.0.1/*'],
      action: { default_popup: 'popup.html' },
      ...('worker.js' in files && {
        background: { service_worker: 'worker.js' },
      }),
    }),
    'popup.html': '<h1>Popup</h1><script src="popup.js"></script>\n',
    'popup.js': "document.title = 'Popup'\n",
    'other.html': '<h1>Other</h1>\n',
    ...files,
  }
  for (const [name, text] of Object.entries(all))
    await writeFile(join(folder, name), text)
  return folder
}

/** Opens the popup of an extension as a run does, up to its waiting page. */
async function openPopup(
  context: TestContext,
  chromeExecutable: string,
  folder: string,
  declared: Record<string, unknown> = {},
): Promise<OwnedExtensionBrowser> {
  const run = await resolveChromeExtensionRun({
    repositoryRoot: folder,
    configuration: chromeExtensionConfigSchema.parse({
      version: 1,
      adapter: 'chrome-mv3-unpacked',
      book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
      extensionRoot: '.',
      surface: { kind: 'popup' },
      clicks: [{ title: 'Press', selector: 'h1' }],
      stops: [{ path: 'popup.js', line: 1, context: 'page' }],
      observe: { kind: 'popup' },
      acknowledgedPermissions: ['http://127.0.0.1/*'],
      ...declared,
    }),
  })
  const { surfaceUrl, tab } = run
  assert.ok(surfaceUrl)
  const server = tab && (await startContentScriptHostServer(tab.hostPage))
  context.after(() => server?.close())
  const profileRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-opening-profile-')),
  )
  context.after(() => removeTestFolder(profileRoot))
  const browser = await launchOwnedExtensionBrowser({
    chromeExecutable,
    profileRoot,
    owner: { hostname: 'opening-test' },
    run: {
      ...run,
      surfaceUrl,
      ...(tab &&
        server && { tab: { ...tab, url: server.url + (tab.suffix ?? '') } }),
    },
  })
  context.after(() => browser.close())
  return browser
}

/** Asks the popup's own page. */
async function askPopup(
  browser: OwnedExtensionBrowser,
  expression: string,
): Promise<unknown> {
  const sessionId = await openOwnSurface(browser)
  const { result } = await browser.cdp.request(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true },
    sessionId,
  )
  return typeof result === 'object' && result !== null
    ? Reflect.get(result, 'value')
    : undefined
}

const TABS_READ = `chrome.tabs.query({}).then((tabs) =>
  tabs.map(({ url, active }) => [url.split('/').at(-1), active]))`
const POPUPS_READ = `chrome.tabs.query({}).then((tabs) => Promise.all(
  [undefined, ...tabs.map(({ id }) => id)].map((tabId) =>
    chrome.action.getPopup(tabId === undefined ? {} : { tabId })))).then((all) =>
      [...new Set(all.map((address) => address.split('/').at(-1)))])`

for (const { name, tab, shown } of [
  {
    name: 'beside a second window',
    tab: {
      method: 'chrome.windows.create',
      arguments: [{ url: 'about:blank' }],
    },
    shown: [
      ['about:blank', true],
      ['about:blank', true],
    ],
  },
  {
    name: 'beside a tab that the seed keeps in the background',
    tab: {
      method: 'chrome.tabs.create',
      arguments: [{ url: 'about:blank', active: false }],
    },
    shown: [
      ['about:blank', true],
      ['about:blank', false],
    ],
  },
  {
    name: 'beside a tab that the seed brings to the front',
    tab: { method: 'chrome.tabs.create', arguments: [{ url: 'other.html' }] },
    shown: [
      ['about:blank', false],
      ['other.html', true],
    ],
  },
]) {
  // Value: protects=an extension that manages tabs and windows opens with exactly the tabs the chat prepared, and finds its popup as it had set it; fails_when=the popup of a second window opens as the real one before the debugger is there, the tab in front changes, or the waiting page stays set somewhere; seam=none; no_claim=other window kinds
  test(
    `real Chrome: the popup opens ${name}, which stays as it was prepared`,
    { timeout: TEST_TIMEOUT_MS },
    async (context) => {
      const chrome = await requireChrome(context)
      if (!chrome) return
      // Arrange
      const folder = await writeExtension(context, {})
      // Act
      const browser = await openPopup(context, chrome, folder, {
        seed: { calls: [tab] },
      })
      const tabs = await askPopup(browser, TABS_READ)
      const popups = await askPopup(browser, POPUPS_READ)
      // Assert
      assert.deepEqual(tabs, shown)
      assert.deepEqual(popups, ['popup.html'])
    },
  )
}

// Value: protects=an extension that reads the page in front can be shown with a page that the chat prepared by a call of its own: pressing its icon lets it read that page, as for a learner; fails_when=Codebook brings another tab to the front before it presses the icon, so the page's address stays hidden from the extension; seam=a server of the test's own; no_claim=an extension that may read every page anyway
test(
  'real Chrome: the popup may read the page that the seed put in front',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const server = createServer((_request, response) =>
      response.end('<title>In front</title>'),
    )
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    )
    context.after(() => {
      server.close()
      server.closeAllConnections()
    })
    const { port } = server.address() as AddressInfo
    const folder = await writeExtension(context, {
      'manifest.json': JSON.stringify({
        manifest_version: 3,
        name: 'Reads the page in front',
        version: '1.0',
        permissions: ['activeTab'],
        action: { default_popup: 'popup.html' },
      }),
    })
    // Act
    const browser = await openPopup(context, chrome, folder, {
      seed: {
        calls: [
          {
            method: 'chrome.tabs.create',
            arguments: [{ url: `http://127.0.0.1:${port}/article` }],
          },
        ],
      },
    })
    const title = await askPopup(
      browser,
      'chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.title)',
    )
    // Assert
    assert.equal(title, 'In front')
  },
)

// Value: protects=an extension that shows one popup on some pages and another on the rest can be followed on both: the popup that its worker sets for the page in front opens, and stays set for that tab alone; fails_when=the manifest's popup opens there, or the start refuses the extension; seam=none; no_claim=by what an extension tells its pages apart
test(
  'real Chrome: the popup that the extension sets for the page in front opens',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await writeExtension(context, {
      'worker.js': `chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.title === 'Recipe') chrome.action.setPopup({ tabId, popup: 'recipe.html' })
})
`,
      'recipe.html': '<h1>Recipe</h1><script src="popup.js"></script>\n',
      'bread.html': '<title>Recipe</title><p>Bread</p>\n',
    })
    // Act
    const browser = await openPopup(context, chrome, folder, {
      surface: { kind: 'popup', path: 'recipe.html' },
      tab: { pagePath: 'bread.html' },
    })
    const popups = await askPopup(
      browser,
      `chrome.tabs.query({}).then((tabs) => Promise.all(
        [{}, ...tabs.map(({ id }) => ({ tabId: id }))].map((details) =>
          chrome.action.getPopup(details)))).then((all) =>
            all.map((address) => address.split('/').at(-1)))`,
    )
    // Assert
    assert.equal(browser.surfaceAddress.split('/').at(-1), 'recipe.html')
    assert.deepEqual(popups, ['popup.html', 'popup.html', 'recipe.html'])
  },
)

// Value: protects=an extension whose script in the page keeps a line to its service worker can be followed: many connect again as soon as the line breaks, and each time wake the worker that Codebook has just ended; fails_when=the start waits in vain for the worker to stay ended, or the page's script stays held once the opening begins; seam=none; no_claim=the debugger's own attachment (tools/drive)
test(
  'real Chrome: a popup opens over a page whose script connects to the worker again and again',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await writeExtension(context, {
      'manifest.json': JSON.stringify({
        manifest_version: 3,
        name: 'Keeps a line',
        version: '1.0',
        permissions: ['tabs'],
        host_permissions: ['http://127.0.0.1/*'],
        background: { service_worker: 'worker.js' },
        action: { default_popup: 'popup.html' },
        content_scripts: [
          { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
        ],
      }),
      'worker.js': 'chrome.runtime.onConnect.addListener(() => {})\n',
      'content.js': `const connect = () => {
  document.title = 'Connected ' + (Number(document.title.split(' ')[1] ?? 0) + 1)
  chrome.runtime.connect().onDisconnect.addListener(connect)
}
connect()
`,
      'article.html': '<title>Article</title><p>Bread</p>\n',
    })
    // Act
    const browser = await openPopup(context, chrome, folder, {
      tab: { pagePath: 'article.html' },
    })
    await browser.releasePages()
    const titleAfterwards = await askPopup(
      browser,
      `new Promise((resolve) => setTimeout(resolve, 500)).then(() => chrome.tabs.query({ active: true, currentWindow: true })).then(([tab]) => tab.title)`,
    )
    // Assert
    // Held for good, the script would have connected once. How often it connects again depends on how often the start had to end the worker.
    assert.match(String(titleAfterwards), /^Connected [2-9]$/)
  },
)

// Value: protects=what an extension keeps of the learner's tabs holds none of Codebook's: a list of closed tabs is empty when nobody closed one; fails_when=a page of Codebook's own opens and closes while the extension's worker runs; seam=none; no_claim=a run with a seed, whose calls need such a page before the opening
test(
  'real Chrome: an extension that keeps closed tabs finds none when its popup opens',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const folder = await writeExtension(context, {
      'worker.js': `const urls = new Map()
chrome.tabs.onUpdated.addListener((id, _change, tab) => urls.set(id, tab.url))
chrome.tabs.onRemoved.addListener(async (id) => {
  const { closed = [] } = await chrome.storage.local.get('closed')
  await chrome.storage.local.set({ closed: [...closed, urls.get(id) ?? 'unknown'] })
})
`,
    })
    // Act
    const browser = await openPopup(context, chrome, folder)
    const stored = await askPopup(
      browser,
      "chrome.storage.local.get('closed').then(({ closed }) => closed ?? [])",
    )
    // Assert
    assert.deepEqual(stored, [])
  },
)

/** The smallest document that a browser's viewer opens. */
const PDF_TEXT = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj
trailer<</Root 1 0 R>>
%%EOF
`

for (const { name, pagePath, shown } of [
  {
    name: 'a page of a PDF',
    pagePath: 'paper.pdf#page=1',
    shown: 'paper.pdf#page=1',
  },
  {
    name: 'a page with a query',
    pagePath: 'plain.html?type=pdf',
    shown: 'plain.html?type=pdf',
  },
  {
    name: 'a page whose router changes its address',
    pagePath: 'router.html',
    shown: 'home?from=router',
  },
  {
    name: 'a page that goes on to another one',
    pagePath: 'moved.html',
    shown: 'plain.html',
  },
]) {
  // Value: protects=an extension that looks at the present page can be shown on any file a browser shows, and on a page that changes its own address; fails_when=the file is refused, loaded down or served as another kind, or its tab is looked for at the address it was opened with; seam=none; no_claim=what the extension may read inside a PDF
  test(
    `real Chrome: the popup opens over ${name}, and names that tab`,
    { timeout: TEST_TIMEOUT_MS },
    async (context) => {
      const chrome = await requireChrome(context)
      if (!chrome) return
      // Arrange
      const folder = await writeExtension(context, {
        'paper.pdf': PDF_TEXT,
        'plain.html': '<title>Plain</title><p>Text</p>\n',
        'router.html':
          "<title>Router</title><script>history.replaceState({}, '', '/home?from=router')</script>\n",
        'moved.html':
          "<title>Moved</title><script>location.replace('plain.html')</script>\n",
      })
      // Act
      const browser = await openPopup(context, chrome, folder, {
        tab: { pagePath },
      })
      const active = await askPopup(
        browser,
        "chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => tab.url.split('/').at(-1))",
      )
      // Assert
      assert.equal(active, shown)
    },
  )
}

// Value: protects=a learner never reads that a part of the extension sent nothing while it did: a page's own worker, an offscreen document and a WebSocket are told with their sender; fails_when=the list reads as complete without them; seam=a server of the test's own; no_claim=shared workers, and a request that leaves before Chrome has told of the part (no case in 20 runs)
test(
  'real Chrome: requests of a worker of the popup, of the offscreen document and through a WebSocket are told',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return
    // Arrange
    const server = createServer((_request, response) => response.end('{}'))
    const sockets = new WebSocketServer({ server })
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    )
    context.after(() => {
      for (const socket of sockets.clients) socket.terminate()
      sockets.close()
      server.close()
      server.closeAllConnections()
    })
    const { port } = server.address() as AddressInfo
    const folder = await writeExtension(context, {
      'popup.js': `new Worker('counter.js')
new WebSocket('ws://127.0.0.1:${port}/socket')
chrome.offscreen.createDocument({
  url: 'offscreen.html', reasons: ['DOM_PARSER'], justification: 'made up' })
`,
      'counter.js': `void fetch('http://127.0.0.1:${port}/worker')\n`,
      'offscreen.html': '<script src="offscreen.js"></script>\n',
      'offscreen.js': `void fetch('http://127.0.0.1:${port}/offscreen')\n`,
    })
    const browser = await openPopup(context, chrome, folder)
    const requests = new ExtensionRequestRecorder({
      cdp: browser.cdp,
      extensionId: browser.extensionId,
      surface: 'popup',
      surfaceSessionId: await browser.attachSurface(),
      maskers: [],
    })
    await requests.start()
    // Act
    await openOwnSurface(browser)
    const answered = async () => {
      await requests.readOperations()
      return (requests.operations?.[0]?.requests ?? []).filter(
        ({ state }) => state === 'answered',
      )
    }
    await waitUntil(
      async () => (await answered()).length === 3,
      'the three requests to be answered',
    )
    // Assert
    assert.deepEqual(
      (await answered())
        .map(({ sentBy, path, type, status }) => [sentBy, path, type, status])
        .toSorted(),
      [
        ['offscreen-document', '/offscreen', 'fetch', 200],
        ['surface', '/socket', 'websocket', 101],
        ['surface', '/worker', 'fetch', 200],
      ],
    )
  },
)
