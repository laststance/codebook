// Real-Chrome integration test of Chrome MV3 content_scripts through Codebook's production host server, browser launcher, open Shadow DOM action executor, reload lifecycle, and TZ2 storage observation.
// Runbook: pnpm --dir extension build && node --test --test-timeout=120000 extension/dist/tests/chromeExtensionContentScriptRealChrome.test.js
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { createChromeExtensionActionExecutor } from '../chromeExtensionActionExecutor'
import type { ResolvedExtensionRun } from '../chromeExtensionContracts'
import { createExtensionObservationReader } from '../chromeExtensionObservation'
import { ExtensionPauseSet } from '../chromeExtensionPauseSet'
import {
  CHROME_EXTENSION_MIN_VERSION,
  CONTENT_SCRIPT_BUILTIN_HOST_PATH,
} from '../constants'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { resolveChromeExecutable } from '../utils/resolveChromeExecutable'
import { startContentScriptHostServer } from '../utils/startContentScriptHostServer'

import { openOwnSurface } from './utils/openOwnSurface'
import { removeTestFolder } from './utils/removeTestFolder'

const TEST_TIMEOUT_MS = 90_000

type FoundChrome = { executable: string; version: string }
let chromeSearch: Promise<FoundChrome | string> | undefined

function isExecutable(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isFile(),
    () => false,
  )
}

async function searchChrome(): Promise<FoundChrome | string> {
  const executable = await resolveChromeExecutable(
    process.env.CODEBOOK_CHROME_EXECUTABLE ?? '',
    process.platform,
    process.env.PATH,
    isExecutable,
  )
  let found = 'none'
  if (executable !== undefined && (await isExecutable(executable))) {
    const printed = await promisify(execFile)(executable, ['--version']).then(
      ({ stdout }) => stdout.trim(),
      () => '',
    )
    found = /(\d+)\.\d+\.\d+\.\d+/.exec(printed)?.[0] ?? 'none'
    if (Number(found.split('.')[0]) >= CHROME_EXTENSION_MIN_VERSION)
      return { executable, version: found }
  }
  return `Google Chrome ${CHROME_EXTENSION_MIN_VERSION} or later is needed; found ${found}.`
}

async function requireChrome(
  context: TestContext,
): Promise<FoundChrome | undefined> {
  chromeSearch ??= searchChrome()
  const found = await chromeSearch
  if (typeof found !== 'string') return found
  if (process.env.CI === 'true') throw new Error(found)
  context.skip(found)
  return undefined
}

function idOfPath(path: string): string {
  const digest = createHash('sha256').update(path).digest('hex').slice(0, 32)
  return [...digest]
    .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
    .join('')
}

// protects=production MV3 content-script path on real Chrome: loopback host server, Extensions.loadUnpacked with persistent worker helper, coordinate click and input inside open Shadow DOM, content-script-to-service-worker messaging, TZ2 storage observation, and Page.reload lifecycle; fails_when=Shadow DOM click/input fails under real mouse dispatch, TZ2 storage read fails on http surface, or reload misses re-injection; no_claim=js-debug DAP pause (verified in E1 and Native QA)
test(
  'real Chrome runs an unpacked MV3 content script with open Shadow DOM input/click, service-worker storage, TZ2 observation, and host reload',
  { timeout: TEST_TIMEOUT_MS },
  async (context) => {
    const chrome = await requireChrome(context)
    if (!chrome) return

    // Arrange: build an isolated MV3 extension with open Shadow DOM UI + service worker
    const workspace = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-cs-real-chrome-')),
    )
    let hostServer:
      Awaited<ReturnType<typeof startContentScriptHostServer>> | undefined
    let browser:
      Awaited<ReturnType<typeof launchOwnedExtensionBrowser>> | undefined
    let executor:
      ReturnType<typeof createChromeExtensionActionExecutor> | undefined
    // node:test runs context.after hooks in FIFO order; tear down every resource in try/finally so one failure cannot leak the rest.
    context.after(async () => {
      try {
        executor?.dispose()
      } finally {
        try {
          if (browser !== undefined) await browser.close()
        } finally {
          try {
            if (hostServer !== undefined) await hostServer.close()
          } finally {
            await removeTestFolder(workspace)
          }
        }
      }
    })
    const extRoot = join(workspace, 'ext')
    const profileRoot = join(workspace, 'profiles')
    await mkdir(extRoot, { recursive: true })
    await mkdir(profileRoot, { recursive: true })

    await writeFile(
      join(extRoot, 'manifest.json'),
      JSON.stringify(
        {
          manifest_version: 3,
          name: 'Shadow Content Real Chrome Test',
          version: '1.0.0',
          permissions: ['storage'],
          background: { service_worker: 'background.js' },
          content_scripts: [
            {
              matches: ['http://127.0.0.1/*'],
              js: ['content.js'],
              run_at: 'document_idle',
            },
          ],
        },
        null,
        2,
      ),
    )

    await writeFile(
      join(extRoot, 'background.js'),
      [
        'chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {',
        '  if (msg?.type === "save-note") {',
        '    chrome.storage.local.set({ note: msg.note }).then(() => {',
        '      sendResponse({ ok: true, note: msg.note })',
        '    })',
        '    return true',
        '  }',
        '  if (msg?.type === "bump-load") {',
        '    chrome.storage.local.get(["loads"]).then((res) => {',
        '      const loads = (res.loads ?? 0) + 1',
        '      return chrome.storage.local.set({ loads }).then(() => sendResponse({ loads }))',
        '    })',
        '    return true',
        '  }',
        '  return false',
        '})',
        '',
      ].join('\n'),
    )

    await writeFile(
      join(extRoot, 'content.js'),
      [
        'const host = document.createElement("div")',
        'host.id = "shadow-host"',
        'document.body.appendChild(host)',
        'const shadow = host.attachShadow({ mode: "open" })',
        'shadow.innerHTML = `<input id="note" type="text" /><button id="save" type="button">Save</button><span id="status">idle</span>`',
        'const input = shadow.querySelector("#note")',
        'const button = shadow.querySelector("#save")',
        'const status = shadow.querySelector("#status")',
        'const hostBtn = document.createElement("div")',
        'hostBtn.id = "host-trigger"',
        'hostBtn.setAttribute("role", "button")',
        'hostBtn.style.display = "inline-block"',
        'const hostBtnShadow = hostBtn.attachShadow({ mode: "open" })',
        'hostBtnShadow.innerHTML = `<span style="display:inline-block;padding:4px 8px">Host Trigger</span>`',
        'document.body.appendChild(hostBtn)',
        'hostBtn.addEventListener("click", () => { status.textContent = "host-clicked" })',
        'chrome.runtime.sendMessage({ type: "bump-load" }, (res) => {',
        '  if (res && typeof res.loads === "number") status.textContent = `loaded:${res.loads}`',
        '})',
        'button.addEventListener("click", () => {',
        '  chrome.runtime.sendMessage({ type: "save-note", note: input.value }, (res) => {',
        '    if (res?.ok) status.textContent = `saved:${res.note}`',
        '  })',
        '})',
        '',
      ].join('\n'),
    )

    hostServer = await startContentScriptHostServer({
      kind: 'built-in',
      hostname: '127.0.0.1',
      pathname: '/index.html',
    })

    const extensionId = idOfPath(extRoot)
    const run: ResolvedExtensionRun = {
      root: extRoot,
      extensionId,
      manifestName: 'Shadow Content Real Chrome Test',
      manifestVersion: '1.0.0',
      permissions: ['storage'],
      hostPermissions: [],
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: hostServer.url,
      workerPath: 'background.js',
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: join(extRoot, 'content.js'),
          line: 12,
          context: 'content-script',
          sha256: '0'.repeat(64),
          text: '',
        },
        {
          index: 2,
          path: 'background.js',
          absolutePath: join(extRoot, 'background.js'),
          line: 3,
          context: 'service-worker',
          sha256: '0'.repeat(64),
          text: '',
        },
      ],
      clicks: [
        {
          index: 1,
          title: 'Save note',
          selector: '#save',
          kind: 'click',
          inputs: [{ selector: '#note', text: 'hello-shadow' }],
        },
        {
          index: 2,
          title: 'Click shadow host element',
          selector: '#host-trigger',
          kind: 'click',
          inputs: [],
        },
        {
          index: 3,
          title: 'Reload host',
          kind: 'reload',
          inputs: [],
        },
      ],
      seed: [],
      observe: { kind: 'storage', key: 'note' },
      pinnedHashes: {},
    }

    browser = await launchOwnedExtensionBrowser({
      chromeExecutable: chrome.executable,
      profileRoot,
      owner: { hostname: 'real-chrome-cs-test' },
      run: { ...run, needsWorkerHost: true },
    })

    assert.ok(
      browser.workerHostTargetId,
      'expected persistent worker helper target',
    )
    const surfaceSessionId = await openOwnSurface(browser)

    const textReader = createExtensionObservationReader({
      cdp: browser.cdp,
      extensionId,
      observe: { kind: 'text', selector: '#status' },
      surfaceSessionId: () => surfaceSessionId,
      surfaceOrigin: hostServer.origin,
      allowShadowDom: true,
    })
    const noteStorageReader = createExtensionObservationReader({
      cdp: browser.cdp,
      extensionId,
      observe: { kind: 'storage', key: 'note' },
      surfaceSessionId: () => surfaceSessionId,
      surfaceIsExtensionOrigin: false,
      acquireExtensionStorageSession: browser.acquireExtensionStorageSession,
    })
    const loadsStorageReader = createExtensionObservationReader({
      cdp: browser.cdp,
      extensionId,
      observe: { kind: 'storage', key: 'loads' },
      surfaceSessionId: () => surfaceSessionId,
      surfaceIsExtensionOrigin: false,
      acquireExtensionStorageSession: browser.acquireExtensionStorageSession,
    })

    // Wait for initial content-script mount and load count = 1
    await waitUntil(
      async () => {
        const read = await textReader.read()
        return 'value' in read && read.value === 'loaded:1'
      },
      'initial Shadow DOM mount',
      15_000,
    )

    // Verify the host page stays foreground-visible (not hidden behind background manifest.json helper) and produces live Page.startScreencast frames.
    const visibilityEval = await browser.cdp.request(
      'Runtime.evaluate',
      { expression: 'document.visibilityState', returnByValue: true },
      surfaceSessionId,
      2_000,
    )
    assert.equal(
      (visibilityEval.result as { value?: unknown } | undefined)?.value,
      'visible',
    )
    let screencastFrames = 0
    const offFrame = browser.cdp.on(
      'Page.screencastFrame',
      (params, sessionId) => {
        if (sessionId !== surfaceSessionId) return
        screencastFrames += 1
        void browser?.cdp
          .request(
            'Page.screencastFrameAck',
            { sessionId: params.sessionId },
            surfaceSessionId,
            1_000,
          )
          .catch(() => undefined)
      },
    )
    try {
      await browser.cdp.request(
        'Page.startScreencast',
        { format: 'png', maxWidth: 320, maxHeight: 240, everyNthFrame: 1 },
        surfaceSessionId,
        2_000,
      )
      await waitUntil(
        () => screencastFrames >= 1,
        'host page produces live screencast frame while background helper is open',
        5_000,
      )
    } finally {
      offFrame()
      await browser.cdp
        .request('Page.stopScreencast', {}, surfaceSessionId, 2_000)
        .catch(() => undefined)
    }

    let reloadCommits = 0
    executor = createChromeExtensionActionExecutor({
      cdp: browser.cdp,
      surfaceSessionId,
      extensionId,
      surfaceOrigin: hostServer.origin,
      surfaceUrl: hostServer.url,
      allowShadowDom: true,
      onDocumentReloadCommitted: () => {
        reloadCommits += 1
      },
      pauseState: new ExtensionPauseSet(),
      assertActionCurrent: () => {},
      record: () => {},
      roots: { storage: [], workspace },
      stepTimeoutMs: 10_000,
      returnBoundMs: 10_000,
      settleMs: 150,
    })

    // Act 1: Real coordinate mouse click + input inside open Shadow DOM
    const clickReceipt = await executor.run(run.clicks[0]!)
    await clickReceipt.completed
    assert.equal(clickReceipt.outcome, 'settled')

    await waitUntil(
      async () => {
        const read = await textReader.read()
        return 'value' in read && read.value === 'saved:hello-shadow'
      },
      'Shadow DOM status updated by service worker reply',
      10_000,
    )

    const savedNote = await noteStorageReader.read()
    assert.deepEqual(savedNote, { value: 'hello-shadow' })

    // Act 2: Clicking a Shadow Host element itself succeeds without false element-obscured
    const hostClickReceipt = await executor.run(run.clicks[1]!)
    await hostClickReceipt.completed
    assert.equal(hostClickReceipt.outcome, 'settled')
    await waitUntil(
      async () => {
        const read = await textReader.read()
        return 'value' in read && read.value === 'host-clicked'
      },
      'Shadow Host click handler ran',
      10_000,
    )

    // Act 3: Real Page.reload via executor
    const reloadReceipt = await executor.run(run.clicks[2]!)
    await reloadReceipt.completed
    assert.equal(reloadReceipt.outcome, 'settled')
    assert.equal(reloadCommits, 1)

    await waitUntil(
      async () => {
        const read = await loadsStorageReader.read()
        return 'value' in read && read.value === 2
      },
      're-injected content script incremented loads to 2',
      10_000,
    )

    // Assert final Shadow DOM state reflects second injection
    await waitUntil(
      async () => {
        const read = await textReader.read()
        return 'value' in read && read.value === 'loaded:2'
      },
      'Shadow DOM status updated to loaded:2 after reload',
      10_000,
    )
  },
)
