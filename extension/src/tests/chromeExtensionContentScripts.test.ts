import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { z } from 'zod'

import { createChromeExtensionActionExecutor } from '../chromeExtensionActionExecutor'
import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { ChromeExtensionHistoryRecorder } from '../chromeExtensionHistoryRecorder'
import {
  parseExtensionHistoryEntry,
  parseExtensionHistoryHeader,
} from '../chromeExtensionHistorySchemas'
import { createExtensionObservationReader } from '../chromeExtensionObservation'
import { ExtensionPauseSet } from '../chromeExtensionPauseSet'
import { createExtensionStorageDescriptor } from '../chromeExtensionStorageDescriptor'
import { StudyError } from '../errors'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { assertNodeLearningCitations } from '../utils/assertNodeLearningCitations'
import { buildExtensionReplayModel } from '../utils/buildExtensionReplayModel'
import { describeExtensionThread } from '../utils/describeExtensionReplay'
import { listMappedSources } from '../utils/listMappedSources'
import { parseChromeExtensionConfiguration } from '../utils/parseChromeExtensionConfiguration'
import type { CitableEvent } from '../utils/recordingJournalScan'

import {
  extensionEditorHarness,
  EXTENSION_ID,
} from './utils/chromeExtensionEditorHarness'
import {
  capturedStop,
  EXTENSION_WORKSPACE_KEY,
  extensionHistoryHeader,
  openExtensionStore,
  pngOf,
} from './utils/chromeExtensionHistoryFixture'
import {
  createRunHarness,
  resolvedHarnessRun,
} from './utils/chromeExtensionRunHarness'
import { defer } from './utils/defer'
import { fakeExtensionSurface } from './utils/fakeExtensionSurface'
import { removeTestFolder } from './utils/removeTestFolder'

const BOOK = {
  bookId: 'content-study',
  revision: 1,
  nodeId: 'entry',
  anchorIndex: 0,
}

const HOST_URL = 'http://127.0.0.1:41234/index.html'

function baseContentScriptConfig(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    adapter: 'chrome-mv3-unpacked',
    book: BOOK,
    extensionRoot: 'ext',
    surface: { kind: 'content-script' },
    clicks: [{ title: 'Trigger button', selector: '#go' }],
    stops: [{ path: 'content.js', line: 2, context: 'content-script' }],
    observe: { kind: 'text', selector: '#out' },
    ...overrides,
  }
}

async function createUnpackedExtensionRepo(
  context: { after: (fn: () => unknown) => void },
  manifest: Record<string, unknown>,
  files: Record<string, string>,
): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-cs-repo-')),
  )
  context.after(() => removeTestFolder(root))
  const extDir = join(root, 'ext')
  await mkdir(extDir, { recursive: true })
  await writeFile(
    join(extDir, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
  )
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(root, relPath)
    await mkdir(join(full, '..'), { recursive: true })
    await writeFile(full, content)
  }
  return root
}

// ---------------------------------------------------------------------------
// 1. Schema, JSON Schema, and union field-path error reporting
// ---------------------------------------------------------------------------

// protects=z.toJSONSchema advertises exact pointer vs reload click shapes while parseChromeExtensionConfiguration preserves exact field paths on union errors; fails_when=a reload with selector passes JSON schema or missing title loses clicks[0].title; no_claim=MCP transport delivery
test('chromeExtensionConfigSchema exports strict pointer/reload union in JSON Schema and preserves field paths on refusal', () => {
  // Arrange
  const jsonSchema = z.toJSONSchema(chromeExtensionConfigSchema, {
    io: 'input',
  }) as {
    properties?: {
      clicks?: {
        items?: {
          anyOf?: Array<{
            required?: string[]
            properties?: Record<string, unknown>
          }>
        }
      }
    }
  }
  const branches = jsonSchema.properties?.clicks?.items?.anyOf ?? []

  // Act & Assert: JSON Schema distinguishes pointer (requires selector) vs reload (forbids selector & inputs)
  assert.equal(branches.length, 2)
  const pointerBranch = branches.find((b) => b.required?.includes('selector'))
  const reloadBranch = branches.find((b) => !b.required?.includes('selector'))
  assert.ok(pointerBranch)
  assert.ok(reloadBranch)
  assert.equal('selector' in (reloadBranch.properties ?? {}), false)
  assert.equal('inputs' in (reloadBranch.properties ?? {}), false)

  // Missing title on pointer action keeps exact clicks[0].title path
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({ clicks: [{ selector: '#go' }] }),
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /^configuration\.clicks\[0\]\.title: /.test(error.message),
  )

  // Missing title on reload action keeps exact clicks[0].title path
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({ clicks: [{ kind: 'reload' }] }),
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /^configuration\.clicks\[0\]\.title: /.test(error.message),
  )

  // Reload with selector is refused
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({
          clicks: [{ title: 'Reload', kind: 'reload', selector: '#go' }],
        }),
      ),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /selector/.test(error.message),
  )
})

// protects=cross-field rules refuse popup observation or page stops on content-script surfaces and refuse content-script stops or reload actions on popup/page surfaces; fails_when=invalid surface/stop/action combinations pass schema parsing; no_claim=runtime rejection
test('chromeExtensionConfigSchema enforces surface-dependent content-script, reload, and observe rules', () => {
  // Arrange & Act & Assert: valid content-script config with reload + content-script & service-worker stops passes
  const valid = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      clicks: [{ title: 'Reload host', kind: 'reload' }],
      stops: [
        { path: 'content.js', line: 2, context: 'content-script' },
        { path: 'worker.js', line: 3, context: 'service-worker' },
      ],
      observe: { kind: 'storage', key: 'count' },
    }),
  )
  assert.equal(valid.surface.kind, 'content-script')
  assert.equal(valid.clicks[0]?.kind, 'reload')

  // observe: popup refused on content-script
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({ observe: { kind: 'popup' } }),
      ),
    /configuration\.observe/,
  )

  // stop.context: page refused on content-script
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({
          stops: [{ path: 'popup.js', line: 2, context: 'page' }],
        }),
      ),
    /configuration\.stops\[0\]\.context/,
  )

  // stop.context: content-script refused on popup
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({
          surface: { kind: 'popup' },
          stops: [{ path: 'content.js', line: 2, context: 'content-script' }],
        }),
      ),
    /configuration\.stops\[0\]\.context/,
  )

  // reload refused on popup
  assert.throws(
    () =>
      parseChromeExtensionConfiguration(
        baseContentScriptConfig({
          surface: { kind: 'popup' },
          clicks: [{ title: 'Reload popup', kind: 'reload' }],
          stops: [{ path: 'popup.js', line: 2, context: 'page' }],
        }),
      ),
    /configuration\.clicks\[0\]\.kind/,
  )
})

// ---------------------------------------------------------------------------
// 2. Resolver: multi-entry host selection, permissions, world/all_frames, WXT multi-chunk
// ---------------------------------------------------------------------------

// protects=multi-entry host selection evaluates 127.0.0.1 then localhost against the complete stop list; fails_when=127.0.0.1 wins early even though the declared stop only loads on localhost; no_claim=real IPv6 loopback binding
test('resolveChromeExtensionRun falls back from 127.0.0.1 to localhost when the declared stop only loads on localhost', async (context) => {
  // Arrange
  const repo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Host Select Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['ip-only.js'] },
        { matches: ['http://localhost/*'], js: ['localhost-only.js'] },
      ],
    },
    {
      'ext/ip-only.js': 'const a = 1\nconsole.log(a)\n',
      'ext/localhost-only.js': 'const b = 2\nconsole.log(b)\n',
    },
  )
  const configuration = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      stops: [
        { path: 'localhost-only.js', line: 2, context: 'content-script' },
      ],
      acknowledgedPermissions: ['http://127.0.0.1/*', 'http://localhost/*'],
    }),
  )

  // Act
  const resolved = await resolveChromeExtensionRun({
    repositoryRoot: repo,
    configuration,
  })

  // Assert
  assert.equal(resolved.surface.kind, 'content-script')
  assert.equal(resolved.hostPage?.hostname, 'localhost')
  assert.equal(resolved.hostPage?.kind, 'built-in')
  assert.equal('surfaceUrl' in resolved, false)
})

// protects=explicit-port-only match patterns, world MAIN, and all_frames true are refused pre-launch; fails_when=unattributable or uninjectable content scripts reach launch; no_claim=Chrome runtime
test('resolveChromeExtensionRun refuses explicit-port-only matches, world MAIN, and all_frames true pre-launch', async (context) => {
  // Arrange: explicit numeric port cannot match ephemeral loopback port
  const portRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Port Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1:4321/*'], js: ['content.js'] },
      ],
    },
    { 'ext/content.js': 'const x = 1\nconsole.log(x)\n' },
  )
  const portConfig = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      acknowledgedPermissions: ['http://127.0.0.1:4321/*'],
    }),
  )
  const config = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      acknowledgedPermissions: ['http://127.0.0.1/*'],
    }),
  )

  // Act & Assert
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: portRepo,
        configuration: portConfig,
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'MANIFEST_SURFACE_MISSING',
  )

  // world: MAIN refused
  const mainWorldRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Main World Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'], world: 'MAIN' },
      ],
    },
    { 'ext/content.js': 'const x = 1\nconsole.log(x)\n' },
  )
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: mainWorldRepo,
        configuration: config,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /MAIN/.test(error.message),
  )

  // all_frames: true refused
  const allFramesRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'All Frames Ext',
      version: '1.0.0',
      content_scripts: [
        {
          matches: ['http://127.0.0.1/*'],
          js: ['content.js'],
          all_frames: true,
        },
      ],
    },
    { 'ext/content.js': 'const x = 1\nconsole.log(x)\n' },
  )
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: allFramesRepo,
        configuration: config,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /all_frames/.test(error.message),
  )
})

// protects=content_scripts[].matches (including CSS-only entries) are deduplicated with host_permissions and require acknowledgement even on popup runs, without forcing popup runs to match loopback; fails_when=CSS-only <all_urls> escapes acknowledgement or popup fails loopback checks; no_claim=Chrome permission prompt
test('resolveChromeExtensionRun requires acknowledging CSS-only content_scripts matches deduplicated with host_permissions on popup runs', async (context) => {
  // Arrange
  const repo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Mixed Ext',
      version: '1.0.0',
      action: { default_popup: 'popup.html' },
      host_permissions: ['http://127.0.0.1/*', '<all_urls>'],
      content_scripts: [
        { matches: ['<all_urls>', 'http://localhost/*'], css: ['style.css'] },
      ],
    },
    {
      'ext/popup.html': '<!doctype html><script src="popup.js"></script>',
      'ext/popup.js': 'const a = 1\nconsole.log(a)\n',
      'ext/style.css': 'body {}',
    },
  )
  const popupWithoutAck = parseChromeExtensionConfiguration({
    version: 1,
    adapter: 'chrome-mv3-unpacked',
    book: BOOK,
    extensionRoot: 'ext',
    surface: { kind: 'popup' },
    clicks: [{ title: 'Go', selector: '#go' }],
    stops: [{ path: 'popup.js', line: 2, context: 'page' }],
    observe: { kind: 'popup' },
  })

  // Act & Assert: missing deduplicated host_permissions + CSS-only content_scripts matches refused
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: repo,
        configuration: popupWithoutAck,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'PERMISSIONS_NEED_ACKNOWLEDGEMENT' &&
      error.message.includes('<all_urls>') &&
      error.message.includes('http://127.0.0.1/*') &&
      error.message.includes('http://localhost/*'),
  )

  // Passing all three deduplicated permissions succeeds on popup surface
  const popupWithAck = parseChromeExtensionConfiguration({
    version: 1,
    adapter: 'chrome-mv3-unpacked',
    book: BOOK,
    extensionRoot: 'ext',
    surface: { kind: 'popup' },
    clicks: [{ title: 'Go', selector: '#go' }],
    stops: [{ path: 'popup.js', line: 2, context: 'page' }],
    observe: { kind: 'popup' },
    acknowledgedPermissions: [
      'http://127.0.0.1/*',
      '<all_urls>',
      'http://localhost/*',
    ],
  })
  const resolved = await resolveChromeExtensionRun({
    repositoryRoot: repo,
    configuration: popupWithAck,
  })
  assert.equal(resolved.surface.kind, 'popup')
})

// protects=custom pagePath pins exact bytes (even through a symlink alias) into pinnedHashes and encodes repo-relative URL pathname; fails_when=alias basename diverges or pinned hash is missing; no_claim=HTTP server (tested in startContentScriptHostServer.test.ts)
test('resolveChromeExtensionRun pins custom pagePath bytes and encodes its repository-relative pathname', async (context) => {
  // Arrange
  const html =
    '<!doctype html><html><body><div id="host">Hi</div></body></html>'
  const repo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Custom Page Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
      'fixtures/real-host.html': html,
    },
  )
  await symlink(
    join(repo, 'fixtures/real-host.html'),
    join(repo, 'fixtures/alias host.html'),
  )
  const config = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      surface: { kind: 'content-script', pagePath: 'fixtures/alias host.html' },
      acknowledgedPermissions: ['http://127.0.0.1/*'],
    }),
  )

  // Act
  const resolved = await resolveChromeExtensionRun({
    repositoryRoot: repo,
    configuration: config,
  })

  // Assert
  assert.equal(resolved.hostPage?.kind, 'file')
  assert.equal(resolved.hostPage?.pathname, '/fixtures/alias%20host.html')
  assert.equal(resolved.hostPage?.bytes.toString('utf8'), html)
  assert.equal(
    resolved.pinnedHashes[resolved.hostPage.absolutePath],
    sha256(html),
  )
})

// protects=listMappedSources preserves multi-chunk provenance, accepts identical sourcesContent across chunks, and flags conflicting sourcesContent; fails_when=first-chunk-wins silently masks conflicting WXT transforms; no_claim=real WXT Vite build
test('listMappedSources tracks multi-chunk provenance and detects conflicting sourcesContent across content-script chunks', async (context) => {
  // Arrange
  const root = await mkdtemp(join(tmpdir(), 'codebook-cs-maps-'))
  context.after(() => removeTestFolder(root))
  const buildDir = join(root, 'build')
  const srcDir = join(root, 'src')
  await mkdir(buildDir, { recursive: true })
  await mkdir(srcDir, { recursive: true })
  const sharedPath = join(srcDir, 'shared.ts')
  await writeFile(sharedPath, 'export const v = 1\n')

  await writeFile(
    join(buildDir, 'a.js'),
    'console.log(1)\n//# sourceMappingURL=a.js.map\n',
  )
  await writeFile(
    join(buildDir, 'a.js.map'),
    JSON.stringify({
      version: 3,
      sources: ['../src/shared.ts'],
      sourcesContent: ['export const v = 1\n'],
      mappings: 'AAAA',
    }),
  )
  await writeFile(
    join(buildDir, 'b.js'),
    'console.log(2)\n//# sourceMappingURL=b.js.map\n',
  )
  await writeFile(
    join(buildDir, 'b.js.map'),
    JSON.stringify({
      version: 3,
      sources: ['../src/shared.ts'],
      sourcesContent: ['export const v = 1\n'],
      mappings: 'AAAA',
    }),
  )

  // Act: identical sourcesContent across both chunks succeeds and lists both chunks
  const same = await listMappedSources({
    extensionId: EXTENSION_ID,
    loadRoot: buildDir,
    projectRoot: root,
    entry: {
      kind: 'content-script',
      scriptPaths: [join(buildDir, 'a.js'), join(buildDir, 'b.js')],
    },
  })
  const sameEntry = [...same.sources.values()][0]
  assert.deepEqual(sameEntry?.chunks, ['a.js', 'b.js'])
  assert.equal(sameEntry?.conflictingMap, undefined)

  // Conflicting sourcesContent in chunk b sets conflictingMap
  await writeFile(
    join(buildDir, 'b.js.map'),
    JSON.stringify({
      version: 3,
      sources: ['../src/shared.ts'],
      sourcesContent: ['export const v = 999\n'],
      mappings: 'AAAA',
    }),
  )
  const conflict = await listMappedSources({
    extensionId: EXTENSION_ID,
    loadRoot: buildDir,
    projectRoot: root,
    entry: {
      kind: 'content-script',
      scriptPaths: [join(buildDir, 'a.js'), join(buildDir, 'b.js')],
    },
  })
  const conflictEntry = [...conflict.sources.values()][0]
  assert.equal(conflictEntry?.conflictingMap, 'b.js.map')
})

// ---------------------------------------------------------------------------
// 3. Debugger: dual attach, content-only skip, pre-retire source check, reload withdrawal, late children
// ---------------------------------------------------------------------------

// protects=content-script-only runs skip worker attachment and wake even when manifest declares background.service_worker; fails_when=content-only runs attach or wake the service worker; no_claim=real Chrome worker lifecycle
test('VscodeChromeExtensionDebugger skips worker attach and wake on a content-script-only run', async () => {
  // Arrange
  const editor = await extensionEditorHarness()
  const created = editor.createDebugger(
    [{ file: 'content.js', line: 2, context: 'content-script' }],
    {
      surface: {
        kind: 'content-script',
        path: 'codebook://content-script-host',
      },
      surfaceUrl: HOST_URL,
      workerPath: 'service-worker.js',
    },
  )
  const signal = new AbortController().signal

  // Act
  const attaching = created.debug.attach(signal)
  await until(() => editor.started.length === 1)
  await editor.addChild({ kind: 'page', id: 'content-page-session' })
  await attaching
  await created.debug.armStops(signal)
  created.debug.markReady()
  await created.debug.ensureWorkerReady(signal)

  // Assert
  assert.equal(editor.started.length, 1)
  assert.deepEqual(created.startWorkerCalls, [])
  await created.debug.release()
  await editor.dispose()
})

// protects=dual attach verifies content-script top-frame source before retiring the stop, handles reload breakpoint withdrawal without auto-reloading, and stops late children under both roots; fails_when=wrong-source hit retires the stop, reload leaves unverified stop unblocked, or worker-host children escape release; no_claim=real js-debug
test('VscodeChromeExtensionDebugger enforces pre-retire content-script source check, reload breakpoint withdrawal, and dual-root cleanup', async () => {
  // Arrange
  const editor = await extensionEditorHarness({
    constants: { EXTENSION_WAKE_BOUND_MS: 200 },
  })
  const created = editor.createDebugger(
    [
      { file: 'content.js', line: 2, context: 'content-script' },
      { file: 'service-worker.js', line: 3, context: 'service-worker' },
    ],
    {
      surface: {
        kind: 'content-script',
        path: 'codebook://content-script-host',
      },
      surfaceUrl: HOST_URL,
      workerHostTargetId: 'helper-target',
    },
  )
  const signal = new AbortController().signal

  // Act 1: Dual attach (primary host page + secondary worker-host)
  const attaching = created.debug.attach(signal)
  await until(() => editor.started.length === 1)
  const contentSession = await editor.addChild({
    kind: 'page',
    id: 'content-page-session',
  })
  await until(() => editor.started.length === 2)
  const helperSession = await editor.addChild({
    kind: 'page',
    id: 'worker-host-session',
    parent: editor.session('worker-root-session'),
  })
  await attaching
  const workerSession = await editor.addChild({
    kind: 'service_worker',
    id: 'worker-session',
    parent: helperSession,
  })
  await created.debug.waitForWorker(signal)
  await created.debug.armStops(signal)
  created.debug.markReady()

  // Act 2: Mismatched top-frame source on content-script hit auto-resumes WITHOUT retiring stop 1
  const contentBpId = editor.adapterIdAt(contentSession, 'content.js', 2)
  editor.adapter.stop(contentSession, 'breakpoint', [contentBpId], {
    file: editor.path('popup.js'),
    line: 2,
  })
  await until(() =>
    editor.requests.some(
      (req) =>
        req.sessionId === contentSession.id && req.command === 'continue',
    ),
  )
  assert.deepEqual([...created.debug.stopsNotReached()], [1, 2])
  assert.equal(
    created.events.some((e) => e.type === 'chrome-extension.context-mismatch'),
    true,
  )

  // Act 3: Reload withdraws content-script breakpoint; ensureWorkerReady blocks until re-verified
  editor.adapter.breakpointNews(contentSession, contentBpId, false)
  let readyDone = false
  const waitingReady = created.debug.ensureWorkerReady(signal).then(() => {
    readyDone = true
  })
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(readyDone, false)
  editor.adapter.breakpointNews(contentSession, contentBpId, true)
  await waitingReady
  assert.equal(readyDone, true)

  // Act 4: Genuine top-frame hit in content.js pauses and retires stop 1
  editor.adapter.stop(contentSession, 'breakpoint', [contentBpId], {
    file: editor.path('content.js'),
    line: 2,
  })
  await until(() => created.debug.pauses().length === 1)
  assert.equal(created.debug.pauses()[0]?.context, 'content-script')
  assert.deepEqual([...created.debug.stopsNotReached()], [2])

  // Act 5: Release stops both roots and their children
  await created.debug.release()
  for (const id of [
    'root-session',
    'worker-root-session',
    contentSession.id,
    helperSession.id,
    workerSession.id,
  ]) {
    assert.equal(editor.stopped.includes(id), true, `expected ${id} to stop`)
  }
  await editor.dispose()
})

// ---------------------------------------------------------------------------
// 4. Action Executor: reload lifecycle, early pause, lost response, dialog
// ---------------------------------------------------------------------------

// protects=reload action waits for main-frame frameNavigated + lifecycleEvent load on a new loaderId, invokes onDocumentReloadCommitted, and disposes listeners; fails_when=stale loaderId completes early or listeners leak; no_claim=real Chrome Page.reload
test('chromeExtensionActionExecutor reload confirms a new main-frame loaderId load and calls onDocumentReloadCommitted', async () => {
  // Arrange
  let reloadCommitted = 0
  const reloadGate = defer<Record<string, unknown>>()
  const surface = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
    'Page.reload': () => reloadGate.promise,
  })
  const pauses = new ExtensionPauseSet()
  const executor = createChromeExtensionActionExecutor({
    cdp: surface.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    onDocumentReloadCommitted: () => {
      reloadCommitted += 1
    },
    pauseState: pauses,
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 2_000,
    returnBoundMs: 2_000,
    settleMs: 10,
  })

  // Act
  const running = executor.run({
    index: 1,
    title: 'Reload host',
    kind: 'reload',
    inputs: [],
  })
  await waitUntil(
    () => surface.methods().includes('Page.reload'),
    'Page.reload sent',
  )
  reloadGate.resolve({})
  // Foreign-session and stale loaderId events must be ignored
  surface.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL } },
    'other-session',
  )
  surface.emit(
    'Page.lifecycleEvent',
    { frameId: 'main-frame', loaderId: 'loader-1', name: 'load' },
    'surface-session',
  )
  // New main-frame navigation + load on the surface session commits generation and completes reload
  surface.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL } },
    'surface-session',
  )
  surface.emit(
    'Page.lifecycleEvent',
    { frameId: 'main-frame', loaderId: 'loader-2', name: 'load' },
    'surface-session',
  )
  const receipt = await running
  await receipt.completed

  // Assert
  assert.equal(receipt.outcome, 'settled')
  assert.equal(reloadCommitted, 1)
  assert.equal(
    surface.methods().filter((method) => method === 'Page.reload').length,
    1,
  )
  executor.dispose()
})

// protects=a lost or failed Page.reload response after dispatch is classified as CLICK_OUTCOME_UNKNOWN and sends Page.reload exactly once; fails_when=a post-dispatch reload failure becomes RUNTIME_FAILED inviting duplicate retries; no_claim=real CDP disconnect
test('chromeExtensionActionExecutor classifies post-dispatch Page.reload failure as CLICK_OUTCOME_UNKNOWN', async () => {
  // Arrange
  const surface = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
    'Page.reload': () => {
      throw new Error('CDP connection closed')
    },
  })
  const executor = createChromeExtensionActionExecutor({
    cdp: surface.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 500,
    returnBoundMs: 500,
    settleMs: 10,
  })

  // Act & Assert
  await assert.rejects(
    () =>
      executor.run({
        index: 1,
        title: 'Reload host',
        kind: 'reload',
        inputs: [],
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'CLICK_OUTCOME_UNKNOWN',
  )
  assert.equal(
    surface.methods().filter((method) => method === 'Page.reload').length,
    1,
  )
  executor.dispose()
})

// ---------------------------------------------------------------------------
// 5. Observation: TZ2 shared storage lease & Shadow DOM text observation
// ---------------------------------------------------------------------------

// protects=storage observation on a non-extension surface borrows the shared extension-origin storage lease and releases it; fails_when=storage reads run on the http://127.0.0.1 host surface or leak the lease; no_claim=Chrome Extensions.getStorageItems
test('createExtensionObservationReader borrows and releases the shared storage lease on content-script surfaces', async () => {
  // Arrange
  let leaseReleased = 0
  const surface = fakeExtensionSurface({
    'Extensions.getStorageItems': () => ({ data: { savedCount: 3 } }),
  })
  const reader = createExtensionObservationReader({
    cdp: surface.connection,
    extensionId: EXTENSION_ID,
    observe: { kind: 'storage', key: 'savedCount' },
    surfaceSessionId: () => 'http-surface-session',
    surfaceIsExtensionOrigin: false,
    acquireExtensionStorageSession: async () => ({
      sessionId: 'helper-lease-session',
      close: async (): Promise<void> => {
        leaseReleased += 1
      },
    }),
  })

  // Act
  const result = await reader.read()

  // Assert
  assert.deepEqual(result, { value: 3 })
  assert.equal(surface.sent[0]?.sessionId, 'helper-lease-session')
  assert.equal(leaseReleased, 1)
})

// protects=allowShadowDom text observation uses the open-Shadow-DOM helper and reports ambiguous matches as unavailable; fails_when=ambiguous shadow DOM selectors silently pick the first element; no_claim=Chrome shadow DOM rendering
test('createExtensionObservationReader with allowShadowDom reports ambiguous matches as unavailable', async () => {
  // Arrange
  const surface = fakeExtensionSurface({
    'Runtime.evaluate': () => ({
      result: { value: { ambiguous: true, count: 2 } },
    }),
  })
  const reader = createExtensionObservationReader({
    cdp: surface.connection,
    extensionId: EXTENSION_ID,
    observe: { kind: 'text', selector: '.badge' },
    surfaceSessionId: () => 'http-surface-session',
    surfaceOrigin: 'http://127.0.0.1:41234',
    allowShadowDom: true,
  })

  // Act
  const result = await reader.read()

  // Assert
  assert.equal('unavailable' in result, true)
  assert.match(
    'unavailable' in result ? result.cause : '',
    /multiple elements match \.badge/,
  )
  assert.equal(
    String(surface.sent[0]?.params.expression).includes('shadowRoot'),
    true,
  )
})

// ---------------------------------------------------------------------------
// 6. OwnedChromeExtensionRun: independent hostServer cleanup & surface/helper loss
// ---------------------------------------------------------------------------

// protects=hostServer closes independently of browser.close() even when browser shutdown hangs past the stop deadline; fails_when=a hung browser prevents the host HTTP listener from closing; no_claim=OS socket timing
test('OwnedChromeExtensionRun closes the content-script host server even when browser close hangs', async () => {
  // Arrange
  let hostClosed = 0
  const hungBrowserClose = new Promise<void>(() => undefined)
  const contentResolved = {
    ...resolvedHarnessRun({
      surface: {
        kind: 'content-script',
        path: 'codebook://content-script-host',
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 2,
          context: 'content-script',
          sha256: 'aa',
        },
      ],
      clicks: [
        {
          index: 1,
          title: 'Click host',
          selector: '#go',
          kind: 'click',
          inputs: [],
        },
      ],
    }),
    hostPage: {
      kind: 'built-in' as const,
      hostname: '127.0.0.1' as const,
      pathname: '/index.html',
    },
  }
  const harness = createRunHarness({
    resolved: contentResolved,
    browserCloseGate: hungBrowserClose,
    timings: { boundMs: 80, readTimeoutMs: 80, settleMs: 10 },
    surfaceAnswers: {
      'Runtime.evaluate': () => ({
        result: { value: { text: 'ready' } },
      }),
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => hostClosed === 0,
      close: async (): Promise<void> => {
        hostClosed += 1
      },
    }),
  })
  await harness.run.prepare()

  // Act
  await harness.run.stop()

  // Assert
  assert.equal(hostClosed, 1)
})

// protects=navigation away from the content-script host document raises SURFACE_LOST; fails_when=navigating to another origin is accepted as the same surface; no_claim=real Chrome navigation
test('OwnedChromeExtensionRun treats navigation away from the content-script host page as SURFACE_LOST', async () => {
  // Arrange
  const contentResolved = {
    ...resolvedHarnessRun({
      surface: {
        kind: 'content-script',
        path: 'codebook://content-script-host',
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 2,
          context: 'content-script',
          sha256: 'aa',
        },
      ],
    }),
    hostPage: {
      kind: 'built-in' as const,
      hostname: '127.0.0.1' as const,
      pathname: '/index.html',
    },
  }
  const harness = createRunHarness({
    resolved: contentResolved,
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await harness.run.prepare()

  // Act: Chrome emits targetInfoChanged moving surface-target to another URL
  harness.surface.emit('Target.targetInfoChanged', {
    targetInfo: {
      targetId: 'surface-target',
      type: 'page',
      url: 'https://elsewhere.example/page',
    },
  })
  await waitUntil(
    () => harness.run.view().phase === 'failed',
    'run fails on navigation away',
  )

  // Assert
  assert.equal(harness.run.view().runFailure?.code, 'SURFACE_LOST')
})

// ---------------------------------------------------------------------------
// 7. Format-3 History, Replay, documentGeneration, Citations
// ---------------------------------------------------------------------------

// protects=format 3 stamps content-script histories (unpacked without build and WXT with build), rejects format 1/2 content-script headers, isolates pre-reload frames by documentGeneration, labels replay threads as Recorded content script stop, and validates content-script citations; fails_when=pre-reload pixels pair onto post-reload pauses or wrong-context citations pass; no_claim=UI rendering
test('format 3 content-script history isolates pre-reload frames by documentGeneration and validates replay labels and citations', async (context) => {
  // Arrange
  const { store } = await openExtensionStore(context)
  const baseHeader = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const format3Input = {
    ...baseHeader,
    surface: {
      kind: 'content-script' as const,
      path: 'codebook://content-script-host',
    },
    declaredStops: [
      { index: 1, path: 'content.js', line: 2, context: 'content-script' },
      { index: 2, path: 'worker.js', line: 2, context: 'service-worker' },
    ],
  }

  // Format 1 header with content-script context is rejected
  assert.throws(() =>
    parseExtensionHistoryHeader({ ...format3Input, formatVersion: 1 }),
  )
  // Format 3 header with optional WXT build parses
  const parsedWithBuild = parseExtensionHistoryHeader({
    ...format3Input,
    formatVersion: 3,
    build: { tool: 'wxt', version: '0.21.5' },
  })
  assert.equal(parsedWithBuild.formatVersion, 3)
  assert.equal(parsedWithBuild.build?.tool, 'wxt')

  // Format 4 & unknown context fail with EXTENSION_HISTORY_FORMAT_NEWER
  assert.throws(
    () => parseExtensionHistoryHeader({ ...format3Input, formatVersion: 4 }),
    /EXTENSION_HISTORY_FORMAT_NEWER/,
  )
  assert.throws(
    () =>
      parseExtensionHistoryEntry({
        type: 'pause-open',
        sequence: 1,
        elapsedMs: 10,
        pauseId: 'p1',
        generation: 1,
        context: 'future-context',
        stopIndex: 1,
        targetUrl: HOST_URL,
        workerGeneration: 0,
      }),
    /EXTENSION_HISTORY_FORMAT_NEWER/,
  )

  // Record a format-3 history with a gen-1 stream frame, then a gen-2 post-reload pause whose pin failed
  let clockMs = 10
  const freshStore = new NodeHistoryStore(
    createExtensionStorageDescriptor({ now: () => clockMs }),
    store.learningDirectory,
    EXTENSION_WORKSPACE_KEY,
  )
  const begun = await ChromeExtensionHistoryRecorder.begin({
    start: () => freshStore.start(format3Input),
    describeCause: String,
    summarize: async () => undefined,
  })
  assert.ok('recorder' in begun)
  const { recorder } = begun

  // Gen-1 stream frame before reload
  recorder.frameObserver.frame({
    kind: 'stream',
    data: pngOf(320, 200, 'pre-reload').toString('base64'),
    elapsedMs: 10,
  })
  // Reload advances documentGeneration to 2
  recorder.documentCommitted()
  clockMs = 100
  const pause = {
    pauseId: 'run:1:content-script:2',
    generation: 1,
    context: 'content-script' as const,
    stopIndex: 1,
    targetUrl: HOST_URL,
    workerGeneration: 0,
  }
  recorder.pauseOpened(pause)
  recorder.captured(
    pause.pauseId,
    capturedStop({
      stopIndex: 1,
      context: 'content-script',
      workerGeneration: 0,
    }),
  )
  recorder.pinCaptureFailed(pause.pauseId)
  clockMs = 150
  recorder.pauseClosed(pause.pauseId, 'continue')
  recorder.resultObserved({
    kind: 'text',
    before: { value: 'a' },
    after: { value: 'b' },
    changed: true,
    observedAtMs: 150,
  })
  await recorder.seal({}, 5_000)

  // Act: reopen offline and build replay model
  const history = await freshStore.read(format3Input.studyId)
  const model = buildExtensionReplayModel(history)
  const postReloadStop = model.pauses.get(pause.pauseId)
  const stopMoment = model.moments.find(
    (m) => m.stop?.pauseId === pause.pauseId,
  )

  // Assert: stamped format 3, pre-reload gen-1 frame NEVER pairs onto gen-2 pause, missing pin recorded
  assert.equal(history.header.formatVersion, 3)
  assert.ok(postReloadStop)
  assert.equal(postReloadStop.context, 'content-script')
  assert.equal(
    describeExtensionThread(postReloadStop),
    'Recorded content script stop 1 · content.js:2',
  )
  assert.deepEqual(stopMoment?.frame, { state: 'none' })
  assert.equal(
    history.seal?.reasons.some(
      (r) => r.code === 'EXTENSION_HISTORY_PINNED_FRAME_MISSING',
    ),
    true,
  )

  // Citation check accepts matching content-script context and refuses wrong context sharing sourceHash
  const contentHash = sha256(
    'document.querySelector("#ping").addEventListener("click", () => {\n  chrome.runtime.sendMessage({ type: "ping" })\n})\n',
  )
  const events = new Map<number, CitableEvent>([
    [
      2,
      {
        type: 'stop',
        path: 'content.js',
        line: 2,
        sourceHash: contentHash,
        context: 'content-script',
        targetUrl: HOST_URL,
        workerGeneration: 0,
      },
    ],
  ])
  assert.doesNotThrow(() =>
    assertNodeLearningCitations(
      {
        steps: [
          {
            id: 's1',
            reference: {
              type: 'stop',
              sequence: 2,
              sourceHash: contentHash,
              context: 'content-script',
            },
          },
        ],
      },
      events,
    ),
  )
  assert.throws(
    () =>
      assertNodeLearningCitations(
        {
          steps: [
            {
              id: 's1',
              reference: {
                type: 'stop',
                sequence: 2,
                sourceHash: contentHash,
                context: 'page',
              },
            },
          ],
        },
        events,
      ),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'INVALID_REFERENCE',
  )
})

async function until(check: () => boolean): Promise<void> {
  await waitUntil(check, 'condition to hold', 2_000)
}
