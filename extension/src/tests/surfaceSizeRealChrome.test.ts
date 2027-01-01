// Real-Chrome tests of the size that an extension's surface has when its first script runs.
// Runbook: pnpm --dir extension build && node --test --test-timeout=120000 extension/dist/tests/surfaceSizeRealChrome.test.js
import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { launchOwnedExtensionBrowser } from '../runtimeSupport/ownedExtensionBrowser'
import { startContentScriptHostServer } from '../utils/startContentScriptHostServer'

import { openOwnSurface } from './utils/openOwnSurface'
import { removeTestFolder } from './utils/removeTestFolder'
import { requireChrome } from './utils/requireChrome'

const TEST_TIMEOUT_MS = 110_000

/** Writes an extension whose popup, page and content script note the width they find in their first statement. */
async function writeExtension(context: TestContext): Promise<string> {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-size-extension-')),
  )
  context.after(() => removeTestFolder(folder))
  const document = `<!doctype html><script src="note.js"></script>
<body style="margin: 0; width: 260px">Notes</body>\n`
  for (const [name, text] of Object.entries({
    'manifest.json': JSON.stringify({
      manifest_version: 3,
      name: 'Size',
      version: '1.0',
      action: { default_popup: 'popup.html' },
      content_scripts: [
        {
          matches: ['http://127.0.0.1/*'],
          js: ['note.js'],
          run_at: 'document_start',
        },
      ],
    }),
    'popup.html': document,
    'options.html': document,
    'note.js': 'document.documentElement.dataset.width = innerWidth\n',
  }))
    await writeFile(join(folder, name), text)
  return folder
}

/** Presses the page; the run that is declared here is only opened. */
const PRESS = { title: 'Press', selector: 'body' }

for (const { name, surface, stop, clicks, widths } of [
  {
    name: "an extension's own page",
    surface: { kind: 'page', path: 'options.html' },
    stop: { context: 'page' },
    clicks: [PRESS],
    widths: ['1280', 1280],
  },
  {
    name: 'the page that a content script runs in',
    surface: { kind: 'content-script' },
    stop: { context: 'content-script', afterClick: 1 },
    clicks: [{ title: 'Load again', kind: 'reload' }],
    widths: ['1280', 1280],
  },
  {
    // Chrome makes the popup as wide as its content once that is there.
    name: 'a popup, which is as large as its content,',
    surface: { kind: 'popup' },
    stop: { context: 'page' },
    clicks: [PRESS],
    widths: [undefined, 260],
  },
]) {
  // Value: protects=an extension's page or a site it works in, which chooses its layout as it starts, chooses the one for the run's page; fails_when=the page opens at its address before it has its size, or a popup gets the size of a page; seam=none, an installed Chrome; no_claim=the order under the debugger (chromeExtensionOpening.test.ts)
  test(
    `real Chrome: ${name} has its size from the first script on`,
    { timeout: TEST_TIMEOUT_MS },
    async (context) => {
      const chrome = await requireChrome(context)
      if (!chrome) return
      // Arrange
      const run = await resolveChromeExtensionRun({
        repositoryRoot: await writeExtension(context),
        configuration: chromeExtensionConfigSchema.parse({
          version: 1,
          adapter: 'chrome-mv3-unpacked',
          book: { bookId: 'b', revision: 1, nodeId: 'n', anchorIndex: 0 },
          extensionRoot: '.',
          surface,
          clicks,
          stops: [{ path: 'note.js', line: 1, ...stop }],
          observe: { kind: 'text', selector: 'body' },
          acknowledgedPermissions: ['http://127.0.0.1/*'],
        }),
      })
      const server =
        run.hostPage && (await startContentScriptHostServer(run.hostPage))
      context.after(() => server?.close())
      const surfaceUrl = server?.url ?? run.surfaceUrl
      assert.ok(surfaceUrl)
      const profileRoot = await realpath(
        await mkdtemp(join(tmpdir(), 'codebook-size-profile-')),
      )
      context.after(() => removeTestFolder(profileRoot))
      const browser = await launchOwnedExtensionBrowser({
        chromeExecutable: chrome,
        profileRoot,
        owner: { hostname: 'size-test' },
        run: { ...run, surfaceUrl },
      })
      context.after(() => browser.close())
      // Act
      const sessionId = await openOwnSurface(browser)
      const { result } = await browser.cdp.request(
        'Runtime.evaluate',
        {
          expression:
            '[document.documentElement.dataset.width, innerWidth].join()',
        },
        sessionId,
      )
      // Assert
      const [atFirst, now] = String(
        typeof result === 'object' && result && Reflect.get(result, 'value'),
      ).split(',')
      assert.deepEqual(
        [widths[0] && atFirst, Number(now)],
        [widths[0], widths[1]],
      )
    },
  )
}
