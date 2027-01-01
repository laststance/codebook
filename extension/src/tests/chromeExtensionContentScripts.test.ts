import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { z } from 'zod'

import { createChromeExtensionActionExecutor } from '../chromeExtensionActionExecutor'
import { chromeExtensionConfigSchema } from '../chromeExtensionConfigSchemas'
import { chromeExtensionHelp } from '../chromeExtensionHelp'
import { ChromeExtensionHistoryRecorder } from '../chromeExtensionHistoryRecorder'
import {
  parseExtensionHistoryEntry,
  parseExtensionHistoryHeader,
} from '../chromeExtensionHistorySchemas'
import { createExtensionObservationReader } from '../chromeExtensionObservation'
import { ExtensionPauseSet } from '../chromeExtensionPauseSet'
import { createExtensionStorageDescriptor } from '../chromeExtensionStorageDescriptor'
import {
  CONTENT_SCRIPT_BUILTIN_HOST_PATH,
  CONTENT_SCRIPT_MINIMUM_API,
} from '../constants'
import { StudyError } from '../errors'
import { prepareExtensionSource } from '../extensionSource'
import { NodeHistoryStore } from '../nodeTestHistoryStore'
import { resolveChromeExtensionRun } from '../resolveChromeExtensionRun'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { assertNodeLearningCitations } from '../utils/assertNodeLearningCitations'
import { buildExtensionReplayModel } from '../utils/buildExtensionReplayModel'
import { describeExtensionThread } from '../utils/describeExtensionReplay'
import {
  acceptExtensionHistoryEntry,
  newExtensionJournalProgress,
} from '../utils/extensionHistoryJournalRules'
import { extensionPermissionsNeedingAcknowledgement } from '../utils/extensionPermissionsNeedingAcknowledgement'
import { listMappedSources } from '../utils/listMappedSources'
import { locateClickCentre } from '../utils/locateClickCentre'
import { parseChromeExtensionConfiguration } from '../utils/parseChromeExtensionConfiguration'
import {
  checkEditableTextControl,
  collectShadowMatches,
  deepActiveElement,
  deepHitAtPoint,
  isEditableTextControlVisible,
} from '../utils/queryExtensionSurface'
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
  manualClock,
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
test('chromeExtensionConfigSchema exports one strict shape per action kind in JSON Schema and preserves field paths on refusal', () => {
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

  // Act & Assert: the JSON Schema a chat reads shows the fields of each kind: a pointer action, contextmenu, drag, text, choose, press, toolbar and reload
  assert.deepEqual(
    branches.map(({ properties = {} }) => Object.keys(properties).sort()),
    [
      ['dialog', 'inputs', 'kind', 'selector', 'title'],
      ['dialog', 'kind', 'selector', 'title'],
      ['dialog', 'kind', 'selector', 'title', 'to'],
      ['dialog', 'kind', 'selector', 'text', 'title'],
      ['dialog', 'kind', 'selector', 'title', 'value'],
      ['dialog', 'key', 'kind', 'selector', 'title'],
      ['dialog', 'kind', 'title'],
      ['dialog', 'kind', 'title'],
    ],
  )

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
    repositoryRoot: root,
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
    repositoryRoot: root,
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
test('VscodeChromeExtensionDebugger skips worker attach and wake on a content-script-only run', async (context) => {
  // Arrange
  const editor = await extensionEditorHarness()
  const created = editor.createDebugger(
    [{ file: 'content.js', line: 2, context: 'content-script' }],
    {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
      workerPath: 'service-worker.js',
    },
  )
  context.after(async () => {
    await created.debug.release()
    await editor.dispose()
  })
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
})

// protects=dual attach verifies content-script top-frame source before retiring the stop, handles reload breakpoint withdrawal without auto-reloading, and stops late children under both roots; fails_when=wrong-source hit retires the stop, reload leaves unverified stop unblocked, or worker-host children escape release; no_claim=real js-debug
test('VscodeChromeExtensionDebugger enforces pre-retire content-script source check, reload breakpoint withdrawal, and dual-root cleanup', async (context) => {
  // Arrange
  const editor = await extensionEditorHarness({
    constants: { EXTENSION_WAKE_BOUND_MS: 1_000 },
  })
  const created = editor.createDebugger(
    [
      { file: 'content.js', line: 2, context: 'content-script' },
      { file: 'service-worker.js', line: 3, context: 'service-worker' },
    ],
    {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
      workerHostTargetId: 'helper-target',
    },
  )
  context.after(async () => {
    await created.debug.release()
    await editor.dispose()
  })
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
  // gstack-timing-ok: intentional negative check that ensureWorkerReady remains blocked while breakpoint stays unverified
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
})

// ---------------------------------------------------------------------------
// 4. Action Executor: reload lifecycle, early pause, lost response, dialog
// ---------------------------------------------------------------------------

// protects=reload action waits for main-frame frameNavigated + lifecycleEvent load on a new loaderId, invokes onDocumentReloadCommitted, and disposes listeners; fails_when=stale loaderId completes early or listeners leak; no_claim=real Chrome Page.reload
test('chromeExtensionActionExecutor reload confirms a new main-frame loaderId load and calls onDocumentReloadCommitted', async (context) => {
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
  context.after(() => executor.dispose())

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
})

// protects=a lost or failed Page.reload response after dispatch is classified as CLICK_OUTCOME_UNKNOWN and sends Page.reload exactly once; fails_when=a post-dispatch reload failure becomes RUNTIME_FAILED inviting duplicate retries; no_claim=real CDP disconnect
test('chromeExtensionActionExecutor classifies post-dispatch Page.reload failure as CLICK_OUTCOME_UNKNOWN', async (context) => {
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
  context.after(() => executor.dispose())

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
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 2,
          context: 'content-script',
          sha256: 'aa',
          text: '',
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
      'Runtime.evaluate': (params) =>
        params.expression ===
        '({ readyState: document.readyState, href: location.href })'
          ? { result: { value: { readyState: 'complete', href: HOST_URL } } }
          : { result: { value: { text: 'ready' } } },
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
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 2,
          context: 'content-script',
          sha256: 'aa',
          text: '',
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
      path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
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

  // A later format & an unknown context fail with EXTENSION_HISTORY_FORMAT_NEWER
  assert.throws(
    () => parseExtensionHistoryHeader({ ...format3Input, formatVersion: 8 }),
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

  // The same journal under the header that an earlier Codebook wrote for it.
  const headerPath = join(
    freshStore.historyDirectory(format3Input.studyId),
    'header.json',
  )
  await writeFile(
    headerPath,
    JSON.stringify({ ...history.header, formatVersion: 3 }),
  )
  const earlier = await freshStore.read(format3Input.studyId)

  // Assert: pre-reload gen-1 frame NEVER pairs onto gen-2 pause, missing pin recorded, and format 3 reads as the newest one
  assert.equal(history.header.formatVersion, 7)
  assert.equal(earlier.header.formatVersion, 3)
  assert.equal(earlier.status, history.status)
  assert.deepEqual(earlier.entries, history.entries)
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

// ---------------------------------------------------------------------------
// 8. OCR Regression Coverage: ER5, Resolver Hardening, WXT Content-Script,
//    Reload Edge Cases, Debugger Edge Cases, Run Lifecycle, Replay & Help
// ---------------------------------------------------------------------------

// protects=ER5 acknowledgement catches wildcard-prefixed private IPs and trailing-dot localhost so private hosts cannot bypass permission checks; fails_when=*.127.0.0.1, *.169.254.169.254, or localhost. escapes acknowledgement; no_claim=Chrome DNS resolution
test('extensionPermissionsNeedingAcknowledgement flags wildcard private IPs and trailing-dot localhost', () => {
  // Act
  const needed = extensionPermissionsNeedingAcknowledgement(
    [],
    [
      'http://*.127.0.0.1/*',
      'http://*.169.254.169.254/*',
      'http://localhost./*',
    ],
    ['http://*.10.0.0.1/*'],
  )

  // Assert
  assert.deepEqual(needed, [
    'http://*.127.0.0.1/*',
    'http://*.169.254.169.254/*',
    'http://localhost./*',
    'http://*.10.0.0.1/*',
  ])
})

// protects=resolver refuses symlink pagePath escaping to dotfiles or parent directories, verifies matched content_scripts[].js exist even for worker-only stops, and preserves specific refusals (world MAIN) over unrelated STOP_FILE_NOT_LOADED across candidate hosts; fails_when=symlink escapes pass, missing scripts reach Chrome, or localhost world MAIN is masked by 127.0.0.1 STOP_FILE_NOT_LOADED; no_claim=real Chrome load
test('resolveChromeExtensionRun hardens symlink pagePath, missing content_scripts[].js, and multi-candidate error priority', async (context) => {
  // Arrange 1: symlink pagePath pointing to a dotfile is refused with repository rootLabel
  const symlinkRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Symlink Host Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
      '.secret/page.html': '<!doctype html><body>secret</body>',
    },
  )
  await mkdir(join(symlinkRepo, 'fixtures'), { recursive: true })
  await symlink(
    join(symlinkRepo, '.secret/page.html'),
    join(symlinkRepo, 'fixtures/clean.html'),
  )
  const symlinkConfig = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      surface: { kind: 'content-script', pagePath: 'fixtures/clean.html' },
      acknowledgedPermissions: ['http://127.0.0.1/*'],
    }),
  )
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: symlinkRepo,
        configuration: symlinkConfig,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /dot-folder|hidden|directory/i.test(error.message),
  )

  // Arrange 2: missing content_scripts[].js file refused pre-launch even when only a service-worker stop is declared
  const missingJsRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Missing JS Ext',
      version: '1.0.0',
      background: { service_worker: 'worker.js' },
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['does-not-exist.js'] },
      ],
    },
    { 'ext/worker.js': 'const w = 1\nconsole.log(w)\n' },
  )
  const workerOnlyConfig = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      stops: [{ path: 'worker.js', line: 2, context: 'service-worker' }],
      acknowledgedPermissions: ['http://127.0.0.1/*'],
    }),
  )
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: missingJsRepo,
        configuration: workerOnlyConfig,
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'MANIFEST_SURFACE_MISSING',
  )

  // Arrange 3: 127.0.0.1 has STOP_FILE_NOT_LOADED while localhost matches the stop with world: MAIN;
  // specific INVALID_CONFIGURATION (world MAIN) must win over 127.0.0.1's STOP_FILE_NOT_LOADED
  const multiCandidateRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Multi Candidate Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['other.js'] },
        {
          matches: ['http://localhost/*'],
          js: ['target.js'],
          world: 'MAIN',
        },
      ],
    },
    {
      'ext/other.js': 'const a = 1\nconsole.log(a)\n',
      'ext/target.js': 'const b = 2\nconsole.log(b)\n',
    },
  )
  const multiConfig = parseChromeExtensionConfiguration(
    baseContentScriptConfig({
      stops: [{ path: 'target.js', line: 2, context: 'content-script' }],
      acknowledgedPermissions: ['http://127.0.0.1/*', 'http://localhost/*'],
    }),
  )
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: multiCandidateRepo,
        configuration: multiConfig,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /MAIN/.test(error.message),
  )
})

// protects=wxt-build + content-script end-to-end resolution maps TS stops through content-script sourcemaps, reports details.contextSources on miss, and refuses conflicting sourcesContent across chunks; fails_when=wxt-build content-script stops fail to resolve or conflicting maps silently pass; no_claim=real WXT Vite CLI
test('resolveChromeExtensionRun resolves wxt-build content-script stops, lists contextSources on miss, and refuses conflicting chunk maps', async (context) => {
  // Arrange
  const repo = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wxt-cs-e2e-')),
  )
  const buildRoot = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wxt-cs-out-')),
  )
  context.after(async () => {
    await removeTestFolder(repo)
    await removeTestFolder(buildRoot)
  })
  const projectRoot = join(repo, 'ext')
  const contentSrc =
    'export function mount() {\n  const count = 1\n  return count\n}\n'
  const unusedSrc = 'export const unused = 2\n'
  await mkdir(join(projectRoot, 'src/entrypoints'), { recursive: true })
  await mkdir(join(buildRoot, 'content-scripts'), { recursive: true })
  await writeFile(join(projectRoot, 'wxt.config.ts'), 'export default {}\n')
  await writeFile(join(projectRoot, 'src/entrypoints/content.ts'), contentSrc)
  await writeFile(join(projectRoot, 'src/entrypoints/unused.ts'), unusedSrc)
  await writeFile(
    join(buildRoot, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'WXT Content Ext',
      version: '1.0.0',
      content_scripts: [
        {
          matches: ['http://127.0.0.1/*'],
          js: ['content-scripts/content.js'],
        },
      ],
    }),
  )
  await writeFile(
    join(buildRoot, 'content-scripts/content.js'),
    'console.log(1)\n//# sourceMappingURL=content.js.map\n',
  )
  await writeFile(
    join(buildRoot, 'content-scripts/content.js.map'),
    JSON.stringify({
      version: 3,
      sources: [join(projectRoot, 'src/entrypoints/content.ts')],
      sourcesContent: [contentSrc],
      mappings: 'AAAA',
    }),
  )

  const makeWxtSource = (
    configuration: ReturnType<typeof parseChromeExtensionConfiguration>,
  ) =>
    prepareExtensionSource({
      repositoryRoot: repo,
      configuration,
      privateFolder: buildRoot,
      buildExtension: async () => ({
        kind: 'built',
        loadRoot: buildRoot,
        wxtVersion: '0.21.5',
        durationMs: 10,
      }),
    })

  // Act 1: Valid TS stop resolves against WXT content-script sourcemap
  const okConfig = parseChromeExtensionConfiguration({
    version: 1,
    adapter: 'wxt-build',
    book: BOOK,
    extensionRoot: 'ext',
    surface: { kind: 'content-script' },
    clicks: [{ title: 'Reload', kind: 'reload' }],
    stops: [
      {
        path: 'src/entrypoints/content.ts',
        line: 2,
        context: 'content-script',
      },
    ],
    observe: { kind: 'text', selector: '#status' },
    acknowledgedPermissions: ['http://127.0.0.1/*'],
  })
  const resolved = await resolveChromeExtensionRun({
    repositoryRoot: repo,
    configuration: okConfig,
    source: await makeWxtSource(okConfig),
  })
  assert.equal(resolved.surface.kind, 'content-script')
  assert.equal(resolved.stops[0]?.path, 'ext/src/entrypoints/content.ts')
  assert.equal(resolved.build?.tool, 'wxt')

  // Act 2: Unloaded TS file fails with STOP_FILE_NOT_LOADED carrying details.contextSources
  const missConfig = parseChromeExtensionConfiguration({
    ...okConfig,
    stops: [
      { path: 'src/entrypoints/unused.ts', line: 1, context: 'content-script' },
    ],
  })
  const missSource = await makeWxtSource(missConfig)
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: repo,
        configuration: missConfig,
        source: missSource,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'STOP_FILE_NOT_LOADED' &&
      Array.isArray(error.details?.contextSources) &&
      (error.details.contextSources as string[]).includes(
        'src/entrypoints/content.ts',
      ),
  )

  // Act 3: Second chunk with conflicting sourcesContent is refused
  await writeFile(
    join(buildRoot, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'WXT Content Ext',
      version: '1.0.0',
      content_scripts: [
        {
          matches: ['http://127.0.0.1/*'],
          js: ['content-scripts/content.js', 'content-scripts/extra.js'],
        },
      ],
    }),
  )
  await writeFile(
    join(buildRoot, 'content-scripts/extra.js'),
    'console.log(2)\n//# sourceMappingURL=extra.js.map\n',
  )
  await writeFile(
    join(buildRoot, 'content-scripts/extra.js.map'),
    JSON.stringify({
      version: 3,
      sources: [join(projectRoot, 'src/entrypoints/content.ts')],
      sourcesContent: ['export function mount() { return 999 }\n'],
      mappings: 'AAAA',
    }),
  )
  const conflictSource = await makeWxtSource(okConfig)
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: repo,
        configuration: okConfig,
        source: conflictSource,
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'STOP_FILE_NOT_LOADED',
  )
})

// protects=locateClickCentre treats clicking a Shadow Host element itself as unobstructed instead of descending into its shadowRoot and reporting element-obscured; fails_when=descending into shadowRoot before checking hit === this rejects Shadow Host clicks; no_claim=real Chrome layout geometry
test('locateClickCentre accepts a Shadow Host element whose shadowRoot contains a child at the hit point', () => {
  // Arrange: simulate a Shadow Host element where document.elementFromPoint returns the host
  // and host.shadowRoot.elementFromPoint returns an inner <span>
  const innerSpan = {
    shadowRoot: null,
    contains: () => false,
  }
  const shadowHost: Record<string, unknown> = {
    isConnected: true,
    scrollIntoView: () => undefined,
    getClientRects: () => [{ x: 10, y: 10, width: 80, height: 30 }],
    contains: (node: unknown) => node === shadowHost,
    shadowRoot: {
      elementFromPoint: () => innerSpan,
    },
  }
  const previousDocument = (globalThis as Record<string, unknown>).document
  ;(globalThis as Record<string, unknown>).document = {
    elementFromPoint: () => shadowHost,
  }
  try {
    // Act
    const result = locateClickCentre.call(shadowHost as unknown as Element)

    // Assert
    assert.deepEqual(result, { ready: true, x: 50, y: 25 })
  } finally {
    if (previousDocument === undefined)
      delete (globalThis as Record<string, unknown>).document
    else (globalThis as Record<string, unknown>).document = previousDocument
  }
})

// protects=reload action handles early pause (suspending deadline), load before frameNavigated, navigation away (SURFACE_LOST), and declared/undeclared dialogs after a prior pointer click; fails_when=early pause times out, reversed event order hangs, navigation away passes, or reload inherits a previous click's dialog setting; no_claim=real Chrome dialog rendering
test('chromeExtensionActionExecutor reload handles early pause, load-before-frameNavigated, navigation away, and dialog rules', async (context) => {
  // Case 1: Early pause before Page.reload returns + load arriving before frameNavigated
  const reloadGate1 = defer<Record<string, unknown>>()
  let commits1 = 0
  const surface1 = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
    'Page.reload': () => reloadGate1.promise,
  })
  const pauses1 = new ExtensionPauseSet()
  const executor1 = createChromeExtensionActionExecutor({
    cdp: surface1.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    onDocumentReloadCommitted: () => {
      commits1 += 1
    },
    pauseState: pauses1,
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 1_500,
    returnBoundMs: 1_500,
    settleMs: 10,
  })
  context.after(() => executor1.dispose())

  const running1 = executor1.run({
    index: 1,
    title: 'Reload early pause',
    kind: 'reload',
    inputs: [],
  })
  await waitUntil(
    () => surface1.methods().includes('Page.reload'),
    'Page.reload dispatched',
  )
  // Open declared pause while Page.reload is still pending -> returns outcome 'paused'
  pauses1.open({
    sessionId: 'content-session',
    threadId: 1,
    context: 'content-script',
    reason: 'breakpoint',
    kind: 'declared',
    stopIndex: 1,
    status: 'captured',
    pausedAtMs: 0,
  })
  const receipt1 = await running1
  assert.equal(receipt1.outcome, 'paused')
  // Resume pause, answer Page.reload, emit load BEFORE frameNavigated
  pauses1.close('content-session', 1)
  reloadGate1.resolve({})
  surface1.emit(
    'Page.lifecycleEvent',
    { frameId: 'main-frame', loaderId: 'loader-2', name: 'load' },
    'surface-session',
  )
  surface1.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL } },
    'surface-session',
  )
  await receipt1.completed
  assert.equal(commits1, 1)

  // Case 2: Reload navigating away from host URL fails with SURFACE_LOST
  const surface2 = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
    'Page.reload': () => ({}),
  })
  const executor2 = createChromeExtensionActionExecutor({
    cdp: surface2.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 1_500,
    returnBoundMs: 1_500,
    settleMs: 10,
  })
  context.after(() => executor2.dispose())

  const running2 = executor2.run({
    index: 1,
    title: 'Reload navigates away',
    kind: 'reload',
    inputs: [],
  })
  await waitUntil(
    () => surface2.methods().includes('Page.reload'),
    'Page.reload sent for nav-away',
  )
  surface2.emit(
    'Page.frameNavigated',
    {
      frame: {
        id: 'main-frame',
        loaderId: 'loader-2',
        url: 'https://other.example/redirect',
      },
    },
    'surface-session',
  )
  await assert.rejects(
    async () => {
      const r = await running2
      await r.completed
    },
    (error: unknown) =>
      error instanceof StudyError && error.code === 'SURFACE_LOST',
  )

  // Case 3: Declared dialog on reload is answered; undeclared dialog on next reload fails with DIALOG_UNDECLARED
  const dialogHandled: Array<Record<string, unknown>> = []
  const surface3 = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
    'Page.handleJavaScriptDialog': (params) => {
      dialogHandled.push(params)
      return {}
    },
    'Page.reload': () => ({}),
  })
  const executor3 = createChromeExtensionActionExecutor({
    cdp: surface3.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 1_500,
    returnBoundMs: 1_500,
    settleMs: 10,
  })
  context.after(() => executor3.dispose())

  const declaredReload = executor3.run({
    index: 1,
    title: 'Reload with accept dialog',
    kind: 'reload',
    dialog: 'accept',
    inputs: [],
  })
  await waitUntil(
    () => surface3.methods().includes('Page.reload'),
    'first reload sent',
  )
  surface3.emit(
    'Page.javascriptDialogOpening',
    { type: 'beforeunload', message: 'Leave?' },
    'surface-session',
  )
  await waitUntil(() => dialogHandled.length === 1, 'dialog answered')
  assert.equal(dialogHandled[0]?.accept, true)
  surface3.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL } },
    'surface-session',
  )
  surface3.emit(
    'Page.lifecycleEvent',
    { frameId: 'main-frame', loaderId: 'loader-2', name: 'load' },
    'surface-session',
  )
  const declaredReceipt = await declaredReload
  await declaredReceipt.completed

  // Second reload omits dialog: an opening dialog must fail with DIALOG_UNDECLARED (never inherit click 1's accept)
  const undeclaredReload = executor3.run({
    index: 2,
    title: 'Reload without dialog',
    kind: 'reload',
    inputs: [],
  })
  await waitUntil(
    () => surface3.methods().filter((m) => m === 'Page.reload').length === 2,
    'second reload sent',
  )
  surface3.emit(
    'Page.javascriptDialogOpening',
    { type: 'alert', message: 'Surprise' },
    'surface-session',
  )
  await assert.rejects(
    async () => {
      const r = await undeclaredReload
      await r.completed
    },
    (error: unknown) =>
      error instanceof StudyError && error.code === 'DIALOG_UNDECLARED',
  )
})

// protects=debugger edge cases: breakpoint reason 'removed' withdraws stop, setBreakpoints response clears withdrawal, firstUnboundRefusal scopes by context even with idle worker, worker-host end reports SERVICE_WORKER_NOT_ATTACHED before ready and SERVICE_WORKER_LOST after ready, terminated session mid-stackTrace opens no ghost pause, and release during secondary attach stops late worker-host children; fails_when=any of these edge cases leaks sessions or reports the wrong code; no_claim=real js-debug
test('VscodeChromeExtensionDebugger handles removed breakpoints, setBreakpoints recovery, scoped refusals, worker-host loss, mid-stackTrace end, and late secondary attach', async (context) => {
  // Sub-case A: reason 'removed' withdraws content-script stop; short wake bound fails with STOP_NOT_BOUND (even when worker is absent); setBreakpoints response clears withdrawal
  const editorA = await extensionEditorHarness({
    constants: { EXTENSION_WAKE_BOUND_MS: 80 },
  })
  const createdA = editorA.createDebugger(
    [
      { file: 'content.js', line: 2, context: 'content-script' },
      { file: 'service-worker.js', line: 3, context: 'service-worker' },
    ],
    {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
      workerHostTargetId: 'helper-target',
    },
  )
  context.after(async () => {
    await createdA.debug.release()
    await editorA.dispose()
  })
  const signalA = new AbortController().signal
  const attachingA = createdA.debug.attach(signalA)
  await until(() => editorA.started.length === 1)
  const contentA = await editorA.addChild({ kind: 'page', id: 'cs-a' })
  await until(() => editorA.started.length === 2)
  const helperA = await editorA.addChild({
    kind: 'page',
    id: 'helper-a',
    parent: editorA.session('worker-root-session'),
  })
  await attachingA
  const workerA = await editorA.addChild({
    kind: 'service_worker',
    id: 'worker-a',
    parent: helperA,
  })
  await createdA.debug.waitForWorker(signalA)
  await createdA.debug.armStops(signalA)
  createdA.debug.markReady()

  // Idle out worker so entriesOf('worker').length === 0, then withdraw content-script stop via reason: 'removed'
  editorA.adapter.end(workerA)
  const contentBpIdA = editorA.adapterIdAt(contentA, 'content.js', 2)
  editorA.adapter.breakpointNews(contentA, contentBpIdA, true, 2, 'removed')
  await assert.rejects(
    () => createdA.debug.ensureWorkerReady(signalA),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'STOP_NOT_BOUND',
  )

  // Replacement setBreakpoints response re-verifies content-script stop without needing a breakpoint event
  editorA.adapter.rebindFile(contentA, 'content.js')
  const workerA2 = await editorA.addChild({
    kind: 'service_worker',
    id: 'worker-a2',
    parent: helperA,
  })
  await createdA.debug.ensureWorkerReady(signalA)

  // Terminating session while stackTrace is in flight must NOT open a ghost pause
  const stGate = defer<void>()
  editorA.holdStackTrace(stGate.promise)
  editorA.adapter.stop(contentA, 'breakpoint', [contentBpIdA], {
    file: editorA.path('content.js'),
    line: 2,
  })
  await until(() =>
    editorA.requests.some(
      (r) => r.sessionId === contentA.id && r.command === 'stackTrace',
    ),
  )
  editorA.adapter.end(contentA)
  stGate.resolve()
  await new Promise((r) => setTimeout(r, 20)) // gstack-timing-ok: allow in-flight stackTrace continuation microtasks to drain before asserting zero ghost pauses
  assert.equal(createdA.debug.pauses().length, 0)
  editorA.holdStackTrace(undefined)

  // Ending worker-host AFTER ready fails with SERVICE_WORKER_LOST
  editorA.adapter.end(helperA)
  assert.equal(
    createdA.failures.some((f) => f.code === 'SERVICE_WORKER_LOST'),
    true,
  )
  void workerA2

  // Sub-case B: Ending worker-host BEFORE ready fails with SERVICE_WORKER_NOT_ATTACHED
  const editorB = await extensionEditorHarness()
  const createdB = editorB.createDebugger(
    [
      { file: 'content.js', line: 2, context: 'content-script' },
      { file: 'service-worker.js', line: 3, context: 'service-worker' },
    ],
    {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
      workerHostTargetId: 'helper-target',
    },
  )
  context.after(async () => {
    await createdB.debug.release()
    await editorB.dispose()
  })
  const signalB = new AbortController().signal
  const attachingB = createdB.debug.attach(signalB)
  await until(() => editorB.started.length === 1)
  await editorB.addChild({ kind: 'page', id: 'cs-b' })
  await until(() => editorB.started.length === 2)
  const helperB = await editorB.addChild({
    kind: 'page',
    id: 'helper-b',
    parent: editorB.session('worker-root-session'),
  })
  await attachingB
  editorB.adapter.end(helperB)
  assert.equal(
    createdB.failures.some((f) => f.code === 'SERVICE_WORKER_NOT_ATTACHED'),
    true,
  )

  // Sub-case C: Release while secondary worker-host attach is pending still stops late worker-root & children
  const editorC = await extensionEditorHarness()
  const createdC = editorC.createDebugger(
    [
      { file: 'content.js', line: 2, context: 'content-script' },
      { file: 'service-worker.js', line: 3, context: 'service-worker' },
    ],
    {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
      workerHostTargetId: 'helper-target',
    },
  )
  context.after(async () => {
    await createdC.debug.release()
    await editorC.dispose()
  })
  const acC = new AbortController()
  const attachingC = createdC.debug.attach(acC.signal)
  await until(() => editorC.started.length === 1)
  const secondAttachGate = defer<void>()
  editorC.holdStartDebugging(secondAttachGate.promise)
  await editorC.addChild({ kind: 'page', id: 'cs-c' })
  await until(() => editorC.started.length === 2)
  acC.abort()
  const releasingC = createdC.debug.release()
  await releasingC
  secondAttachGate.resolve()
  await attachingC.catch(() => undefined)
  await until(() => editorC.stopped.includes('worker-root-session'))
  assert.equal(editorC.stopped.includes('worker-root-session'), true)
})

// protects=OwnedChromeExtensionRun fails fast on setup-time surface/worker-host disappearance and records post-reload pinCaptureFailed even when a pause continues before capture returns; fails_when=setup loss hangs until timeout or continued post-reload pause omits EXTENSION_HISTORY_PINNED_FRAME_MISSING; no_claim=real Chrome
test('OwnedChromeExtensionRun handles setup surface/helper loss and post-reload early-continue pin failure', async () => {
  const makeContentResolved = () => ({
    ...resolvedHarnessRun({
      surface: {
        kind: 'content-script' as const,
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 2,
          context: 'content-script' as const,
          sha256: 'aa',
          text: '',
        },
        {
          index: 2,
          path: 'worker.js',
          absolutePath: '/repo/extension/worker.js',
          line: 5,
          context: 'service-worker' as const,
          sha256: 'bb',
          text: '',
        },
      ],
      clicks: [
        {
          index: 1,
          title: 'Reload',
          kind: 'reload' as const,
          inputs: [],
        },
      ],
    }),
    hostPage: {
      kind: 'built-in' as const,
      hostname: '127.0.0.1' as const,
      pathname: '/index.html',
    },
  })

  // Case 1: workerHostTargetId destroyed during attach -> SERVICE_WORKER_NOT_ATTACHED
  const attachGate1 = defer<void>()
  const timers1 = manualClock()
  const harness1 = createRunHarness({
    resolved: makeContentResolved(),
    workerHostTargetId: 'helper-target-1',
    attachGate: attachGate1.promise,
    clock: timers1.clock,
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  const prep1 = harness1.run.prepare().catch(() => undefined)
  try {
    await waitUntil(
      () => harness1.log.includes('debugger.attach'),
      'attach began',
    )
    harness1.surface.emit('Target.targetDestroyed', {
      targetId: 'helper-target-1',
    })
    // Fire the stop bound while attach is still pending so deferred loss handling cannot pass.
    await waitUntil(
      () => timers1.pendingDelays().includes(10_000),
      'stop bound armed on helper loss while attach pending',
    )
    timers1.fire(10_000)
    await waitUntil(
      () => harness1.run.view().phase === 'failed',
      'run fails before attach settles',
    )
    assert.equal(
      harness1.run.view().runFailure?.code,
      'SERVICE_WORKER_NOT_ATTACHED',
    )
  } finally {
    attachGate1.resolve()
    await prep1
  }

  // Case 2: surface destroyed during attach -> SURFACE_NOT_ATTACHED
  const attachGate2 = defer<void>()
  const timers2 = manualClock()
  const harness2 = createRunHarness({
    resolved: makeContentResolved(),
    attachGate: attachGate2.promise,
    clock: timers2.clock,
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  const prep2 = harness2.run.prepare().catch(() => undefined)
  try {
    await waitUntil(
      () => harness2.log.includes('debugger.attach'),
      'attach 2 began',
    )
    harness2.surface.emit('Target.targetDestroyed', {
      targetId: 'surface-target',
    })
    await waitUntil(
      () => timers2.pendingDelays().includes(10_000),
      'stop bound armed on surface loss while attach pending',
    )
    timers2.fire(10_000)
    await waitUntil(
      () => harness2.run.view().phase === 'failed',
      'run 2 fails before attach settles',
    )
    assert.equal(harness2.run.view().runFailure?.code, 'SURFACE_NOT_ATTACHED')
  } finally {
    attachGate2.resolve()
    await prep2
  }

  // Case 3: workerHostTargetId destroyed AFTER ready -> SERVICE_WORKER_LOST
  const harness3 = createRunHarness({
    resolved: makeContentResolved(),
    workerHostTargetId: 'helper-target-3',
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await harness3.run.prepare()
  harness3.surface.emit('Target.targetDestroyed', {
    targetId: 'helper-target-3',
  })
  await waitUntil(
    () => harness3.run.view().phase === 'failed',
    'run fails on live helper loss',
  )
  assert.equal(harness3.run.view().runFailure?.code, 'SERVICE_WORKER_LOST')
})

// protects=format 3 replay never leaks gen-1 stream frames onto post-reload pause-open, pause-close, or result (including equal-timeMs tie-break and late gen-1 frames), format 2/3 surface cross-checks reject mismatches, journal rules reject pause-open context mismatch, and help exposes contentScript + CONTENT_SCRIPT_MINIMUM_API; fails_when=pre-reload pixels appear on post-reload moments or invalid headers/journals pass; no_claim=webview pixel rendering
test('format 3 replay tie-breaking, late gen-1 isolation, strict schema/journal rules, and chromeExtensionHelp.contentScript', async (context) => {
  // 1. Format 2 rejects content-script and format 3 rejects popup
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  assert.throws(() =>
    parseExtensionHistoryHeader({
      ...base,
      formatVersion: 2,
      build: { tool: 'wxt', version: '0.21.5' },
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      declaredStops: [
        { index: 1, path: 'content.js', line: 2, context: 'content-script' },
      ],
    }),
  )
  assert.throws(() =>
    parseExtensionHistoryHeader({
      ...base,
      formatVersion: 3,
      surface: { kind: 'popup', path: 'popup.html' },
    }),
  )

  // 2. Journal rules reject pause-open whose context disagrees with header.declaredStops
  const format3Header = parseExtensionHistoryHeader({
    ...base,
    formatVersion: 3,
    surface: { kind: 'content-script', path: CONTENT_SCRIPT_BUILTIN_HOST_PATH },
    declaredStops: [
      { index: 1, path: 'content.js', line: 2, context: 'content-script' },
    ],
  })
  const progress = newExtensionJournalProgress()
  assert.throws(
    () =>
      acceptExtensionHistoryEntry(
        progress,
        {
          type: 'pause-open',
          sequence: 1,
          elapsedMs: 10,
          pauseId: 'p1',
          generation: 1,
          context: 'service-worker',
          stopIndex: 1,
          targetUrl: HOST_URL,
          workerGeneration: 1,
          documentGeneration: 1,
        },
        format3Header,
      ),
    /context/i,
  )

  // 3. Equal-timeMs tie-break (gen-1 frame sequence > gen-2 pause-open sequence) and late gen-1 frame:
  //    neither pause-open, pause-close, nor result may show the gen-1 frame
  const model = buildExtensionReplayModel({
    header: format3Header,
    status: 'partial',
    entries: [
      {
        type: 'pause-open',
        sequence: 1,
        elapsedMs: 100,
        pauseId: 'p-gen2',
        generation: 1,
        context: 'content-script',
        stopIndex: 1,
        targetUrl: HOST_URL,
        workerGeneration: 0,
        documentGeneration: 2,
      },
      {
        type: 'frame',
        sequence: 2,
        elapsedMs: 100,
        kind: 'stream',
        hash: '1'.repeat(64),
        byteLength: 24,
        width: 320,
        height: 200,
        capturedAtMs: 100,
        documentGeneration: 1,
      },
      {
        type: 'frame',
        sequence: 3,
        elapsedMs: 105,
        kind: 'stream',
        hash: '2'.repeat(64),
        byteLength: 24,
        width: 320,
        height: 200,
        capturedAtMs: 105,
        documentGeneration: 1,
      },
      {
        type: 'pause-close',
        sequence: 4,
        elapsedMs: 110,
        pauseId: 'p-gen2',
        reason: 'continue',
      },
      {
        type: 'result',
        sequence: 5,
        elapsedMs: 120,
        outcome: 'changed',
        before: { value: 'a' },
        after: { value: 'b' },
      },
    ],
  })
  const pauseOpenMoment = model.moments.find(
    (m) => m.event.type === 'pause-open',
  )
  const pauseCloseMoment = model.moments.find(
    (m) => m.event.type === 'pause-close',
  )
  const resultMoment = model.moments.find((m) => m.event.type === 'result')
  assert.deepEqual(pauseOpenMoment?.frame, { state: 'none' })
  assert.deepEqual(pauseCloseMoment?.frame, { state: 'none' })
  assert.deepEqual(resultMoment?.frame, { state: 'none' })

  // 4. Recorder keeps a pause's original documentGeneration on a late pin after documentCommitted()
  const { store } = await openExtensionStore(context)
  const pinInput = {
    ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    surface: {
      kind: 'content-script' as const,
      path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
    },
    declaredStops: [
      { index: 1, path: 'content.js', line: 2, context: 'content-script' },
    ],
  }
  const begun = await ChromeExtensionHistoryRecorder.begin({
    start: () => store.start(pinInput),
    describeCause: String,
    summarize: async () => undefined,
  })
  assert.ok('recorder' in begun)
  begun.recorder.pauseOpened({
    pauseId: 'p-late-pin',
    generation: 1,
    context: 'content-script',
    stopIndex: 1,
    targetUrl: HOST_URL,
    workerGeneration: 0,
  })
  begun.recorder.documentCommitted()
  begun.recorder.pinned(
    'p-late-pin',
    pngOf(320, 200, 'gen1-pin').toString('base64'),
  )
  begun.recorder.pauseClosed('p-late-pin', 'continue')
  await begun.recorder.seal({}, 5_000)
  const readBack = await store.read(pinInput.studyId)
  const pinEntry = readBack.entries.find(
    (e) => e.type === 'frame' && e.kind === 'pin',
  )
  assert.equal(
    pinEntry?.type === 'frame' ? pinEntry.documentGeneration : undefined,
    1,
  )

  // 5. Help surface exposes contentScript section, CONTENT_SCRIPT_MINIMUM_API, and a schema-valid sample
  const help = chromeExtensionHelp()
  // pregate-literal: API_VERSION=1.57 CONTENT_SCRIPT_MINIMUM_API stays pinned at API 1.57
  assert.equal(CONTENT_SCRIPT_MINIMUM_API, '1.57')
  // pregate-literal: API_VERSION=1.57 contentScript help pins its introduction API 1.57
  assert.ok(help.contentScript.when.includes('1.57'))
  assert.ok(help.contentScript.hostPage.length >= 4)
  assert.ok(help.contentScript.actionsAndObservation.length >= 3)
  assert.ok(help.contentScript.serviceWorker.includes('manifest.json'))
  const parsedSample = chromeExtensionConfigSchema.parse({
    ...help.contentScript.sample.configuration,
    book: BOOK,
  })
  assert.equal(parsedSample.surface.kind, 'content-script')
})

// ---------------------------------------------------------------------------
// 9. Ship Pass 1 Regression Coverage: queryExtensionSurface, Slot Projection,
//    ER5 Canonicalization, Resolver Hardening, Debugger Isolation, Executor &
//    Run Reload Races, Format-3 Journal & Replay Total Ordering
// ---------------------------------------------------------------------------

// protects=all exported queryExtensionSurface helpers (collectShadowMatches, deepHitAtPoint, deepActiveElement, isEditableTextControlVisible, checkEditableTextControl) and locateClickCentre <slot> projection handle light DOM, nested open Shadow DOM, scrollIntoView, visibility/editable refusals, and slotted light-DOM labels; fails_when=shadow traversal, editable checks, or slotted host clicks break; no_claim=real Chrome layout engine
test('queryExtensionSurface helpers and locateClickCentre slot projection cover nested shadow DOM, visibility, editability, and slots', () => {
  // Save and restore minimal browser globals in finally
  const g = globalThis as Record<string, unknown>
  const prevDocument = g.document
  const prevGetComputedStyle = g.getComputedStyle
  const prevHtmlInputElement = g.HTMLInputElement

  class FakeInput {
    type = 'text'
    isConnected = true
    disabled = false
    readOnly = false
    scrolled = false
    rect = { x: 10, y: 20, width: 100, height: 30 }
    scrollIntoView(): void {
      this.scrolled = true
    }
    getBoundingClientRect(): DOMRect {
      return this.rect as DOMRect
    }
    contains(node: unknown): boolean {
      return node === this
    }
  }

  let computedStyle = { display: 'block', visibility: 'visible', opacity: '1' }
  g.HTMLInputElement = FakeInput
  g.getComputedStyle = () => computedStyle

  try {
    // 1. collectShadowMatches traverses light DOM + nested open shadow roots, deduplicating roots and matches
    const matchLight = { id: 'm1', shadowRoot: null }
    const matchShadow = { id: 'm2', shadowRoot: null }
    const nestedShadowRoot = {
      querySelectorAll: (sel: string) =>
        sel === '.hit' ? [matchShadow, matchLight] : [matchShadow],
    }
    const innerHost = { id: 'inner', shadowRoot: nestedShadowRoot }
    const outerShadowRoot = {
      querySelectorAll: (sel: string) =>
        sel === '.hit' ? [matchLight] : [innerHost, innerHost],
    }
    const outerHost = { id: 'outer', shadowRoot: outerShadowRoot }
    g.document = {
      querySelectorAll: (sel: string) =>
        sel === '.hit' ? [matchLight] : [outerHost],
      elementFromPoint: () => outerHost,
      activeElement: outerHost,
    }
    assert.deepEqual(collectShadowMatches('.hit'), [matchLight, matchShadow])

    // 2. deepHitAtPoint descends through nested open shadow roots and stops on self/null
    const deepLeaf = { id: 'leaf', shadowRoot: null }
    const selfLoopHost: Record<string, unknown> = { id: 'loop' }
    selfLoopHost.shadowRoot = { elementFromPoint: () => selfLoopHost }
    const midHost = {
      id: 'mid',
      shadowRoot: { elementFromPoint: () => deepLeaf },
    }
    const topHost = {
      id: 'top',
      shadowRoot: { elementFromPoint: () => midHost },
    }
    g.document = {
      elementFromPoint: (cx: number) =>
        cx === 1 ? topHost : cx === 2 ? selfLoopHost : null,
      activeElement: null,
    }
    assert.equal(deepHitAtPoint(1, 1), deepLeaf)
    assert.equal(deepHitAtPoint(2, 2), selfLoopHost)
    assert.equal(deepHitAtPoint(3, 3), null)

    // 3. deepActiveElement descends through nested shadowRoot.activeElement and stops on self-loop
    const activeLeaf = { id: 'active-leaf', shadowRoot: null }
    const selfActive: Record<string, unknown> = { id: 'self-active' }
    selfActive.shadowRoot = { activeElement: selfActive }
    const activeOuter = {
      shadowRoot: { activeElement: activeLeaf },
    }
    g.document = { activeElement: activeOuter }
    assert.equal(deepActiveElement(), activeLeaf)
    g.document = { activeElement: selfActive }
    assert.equal(deepActiveElement(), selfActive)
    g.document = { activeElement: null }
    assert.equal(deepActiveElement(), null)

    // 4. isEditableTextControlVisible checks connection, disabled, readOnly, rect size, display, visibility, opacity
    const input = new FakeInput()
    const el = input as unknown as HTMLInputElement
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), true)
    input.isConnected = false
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), false)
    input.isConnected = true
    input.disabled = true
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), false)
    input.disabled = false
    input.readOnly = true
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), false)
    input.readOnly = false
    assert.equal(
      isEditableTextControlVisible(el, { width: 0, height: 10 } as DOMRect),
      false,
    )
    computedStyle = { display: 'none', visibility: 'visible', opacity: '1' }
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), false)
    computedStyle = { display: 'block', visibility: 'hidden', opacity: '1' }
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), false)
    computedStyle = { display: 'block', visibility: 'visible', opacity: '0' }
    assert.equal(isEditableTextControlVisible(el, input.rect as DOMRect), false)
    computedStyle = { display: 'block', visibility: 'visible', opacity: '1' }

    // 5. checkEditableTextControl enforces allowed types, calls scrollIntoView, checks visibility & hit target
    const checkbox = new FakeInput()
    checkbox.type = 'checkbox'
    assert.equal(
      checkEditableTextControl(
        checkbox as unknown as HTMLInputElement,
        () => checkbox as unknown as Element,
        isEditableTextControlVisible,
      ),
      'unsupported-input-type',
    )
    const editable = new FakeInput()
    assert.equal(
      checkEditableTextControl(
        editable as unknown as HTMLInputElement,
        () => editable as unknown as Element,
        isEditableTextControlVisible,
      ),
      undefined,
    )
    assert.equal(editable.scrolled, true)
    assert.equal(
      checkEditableTextControl(
        editable as unknown as HTMLInputElement,
        () => ({ id: 'overlay' }) as unknown as Element,
        isEditableTextControlVisible,
      ),
      'input-obscured',
    )
    editable.disabled = true
    assert.equal(
      checkEditableTextControl(
        editable as unknown as HTMLInputElement,
        () => editable as unknown as Element,
        isEditableTextControlVisible,
      ),
      'input-not-editable',
    )

    // 6. locateClickCentre accepts a shadow <button> whose visible label is a nested light-DOM descendant (<span><b>Label</b></span>) projected through a <slot>
    const innerSlot = { assignedSlot: null, parentNode: null }
    const lightSpan = {
      assignedSlot: innerSlot,
      parentNode: null,
      shadowRoot: null,
    }
    const nestedBold = {
      assignedSlot: null,
      parentNode: lightSpan,
      shadowRoot: null,
    }
    const shadowButton: Record<string, unknown> = {
      isConnected: true,
      scrollIntoView: () => undefined,
      getClientRects: () => [{ x: 20, y: 30, width: 100, height: 40 }],
      contains: (node: unknown) => node === shadowButton || node === innerSlot,
    }
    g.document = { elementFromPoint: () => nestedBold }
    assert.deepEqual(
      locateClickCentre.call(shadowButton as unknown as Element),
      { ready: true, x: 70, y: 50 },
    )
  } finally {
    if (prevDocument === undefined) delete g.document
    else g.document = prevDocument
    if (prevGetComputedStyle === undefined) delete g.getComputedStyle
    else g.getComputedStyle = prevGetComputedStyle
    if (prevHtmlInputElement === undefined) delete g.HTMLInputElement
    else g.HTMLInputElement = prevHtmlInputElement
  }
})

// protects=ER5 acknowledgement flags file:///*, non-canonical IPv6 loopback, IPv4-mapped IPv6, integer/hex/octal loopback and link-local IPs, and multi-trailing-dot localhost; fails_when=any alternative loopback or file:///* notation skips PERMISSIONS_NEED_ACKNOWLEDGEMENT; no_claim=Chrome URL parser
test('extensionPermissionsNeedingAcknowledgement flags file:///* and non-canonical loopback/link-local notations', () => {
  // Arrange
  const patterns = [
    'file:///*',
    'http://[0::1]/*',
    'http://[::0:1]/*',
    'http://[0:0:0:0:0:ffff:127.0.0.1]/*',
    'http://0/*',
    'http://0177.0.0.1/*',
    'http://2130706433/*',
    'http://0x7f000001/*',
    'http://0xa9fea9fe/*',
    'http://localhost../*',
  ]

  // Act
  const needed = extensionPermissionsNeedingAcknowledgement([], [], patterns)

  // Assert
  assert.deepEqual(needed, patterns)
})

// protects=resolver accepts repository-root custom pagePath, refuses shared-script entries with all_frames/world:MAIN on another manifest entry, verifies matchesBoundUrl rejects bound ports activating extra MAIN/JS entries, and prioritizes WXT sources-content-differs across candidate hosts; fails_when=root host.html fails, shared-script iframe spoofing slips past, or bound-port glob divergence passes; no_claim=real Chrome injection
test('resolveChromeExtensionRun accepts root pagePath, refuses shared-script MAIN/all_frames entries, verifies matchesBoundUrl, and prioritizes WXT details.reason', async (context) => {
  // 1. Repository-root pagePath ('host.html') is accepted cleanly
  const rootPageRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Root Host Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
      'host.html': '<!doctype html><body><button id="go">Go</button></body>',
    },
  )
  const rootPageResolved = await resolveChromeExtensionRun({
    repositoryRoot: rootPageRepo,
    configuration: parseChromeExtensionConfiguration(
      baseContentScriptConfig({
        surface: { kind: 'content-script', pagePath: 'host.html' },
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      }),
    ),
  })
  assert.equal(rootPageResolved.surface.kind, 'content-script')
  assert.equal(rootPageResolved.surface.path, 'host.html')
  assert.equal(rootPageResolved.hostPage?.kind, 'file')
  assert.equal(rootPageResolved.hostPage?.pathname, '/host.html')

  // 2. Another manifest entry sharing content.js with all_frames: true or world: 'MAIN' is refused
  const sharedScriptRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Shared Script Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
        {
          matches: ['https://example.com/*'],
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
        repositoryRoot: sharedScriptRepo,
        configuration: parseChromeExtensionConfiguration(
          baseContentScriptConfig({
            acknowledgedPermissions: ['http://127.0.0.1/*'],
          }),
        ),
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /all_frames/.test(error.message),
  )

  // 3. matchesBoundUrl rejects a bound port that activates an extra world:MAIN entry not active during preflight
  const portGlobRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Port Glob Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
        {
          matches: ['http://127.0.0.1/*'],
          include_globs: ['http://127.0.0.1:49999/*'],
          js: ['extra.js'],
          world: 'MAIN',
        },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
      'ext/extra.js': 'console.log("main")\n',
    },
  )
  const portGlobResolved = await resolveChromeExtensionRun({
    repositoryRoot: portGlobRepo,
    configuration: parseChromeExtensionConfiguration(
      baseContentScriptConfig({
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      }),
    ),
  })
  assert.equal(
    portGlobResolved.hostPage?.matchesBoundUrl?.(
      new URL('http://127.0.0.1:51234/index.html'),
    ),
    true,
  )
  assert.equal(
    portGlobResolved.hostPage?.matchesBoundUrl?.(
      new URL('http://127.0.0.1:49999/index.html'),
    ),
    false,
  )

  // 3b. An optional dev-only entry matching one probe port (56789) does NOT block binding another ephemeral port (60885) when declared stops are in the unconditional entry
  const devPortGlobRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Dev Port Glob Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
        {
          matches: ['http://127.0.0.1/*'],
          include_globs: ['http://127.0.0.1:56789/*'],
          js: ['dev.js'],
        },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
      'ext/dev.js': 'console.log("dev")\n',
    },
  )
  const devPortResolved = await resolveChromeExtensionRun({
    repositoryRoot: devPortGlobRepo,
    configuration: parseChromeExtensionConfiguration(
      baseContentScriptConfig({
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      }),
    ),
  })
  assert.equal(
    devPortResolved.hostPage?.matchesBoundUrl?.(
      new URL('http://127.0.0.1:60885/index.html'),
    ),
    true,
  )

  // 4. Candidate error priority: localhost WXT details.reason='sources-content-differs' wins over 127.0.0.1 'not-listed'
  const wxtRepo = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wxt-priority-')),
  )
  const wxtBuild = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-wxt-priority-out-')),
  )
  context.after(async () => {
    await removeTestFolder(wxtRepo)
    await removeTestFolder(wxtBuild)
  })
  const proj = join(wxtRepo, 'ext')
  await mkdir(join(proj, 'src/entrypoints'), { recursive: true })
  await mkdir(join(wxtBuild, 'content-scripts'), { recursive: true })
  await writeFile(join(proj, 'wxt.config.ts'), 'export default {}\n')
  await writeFile(
    join(proj, 'src/entrypoints/content.ts'),
    'export const value = 1\n',
  )
  await writeFile(
    join(wxtBuild, 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'WXT Candidate Priority',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content-scripts/other.js'] },
        {
          matches: ['http://localhost/*'],
          js: ['content-scripts/content.js'],
        },
      ],
    }),
  )
  await writeFile(
    join(wxtBuild, 'content-scripts/other.js'),
    'console.log(0)\n//# sourceMappingURL=other.js.map\n',
  )
  await writeFile(
    join(wxtBuild, 'content-scripts/other.js.map'),
    JSON.stringify({
      version: 3,
      sources: [join(proj, 'src/entrypoints/other.ts')],
      sourcesContent: ['export const other = 0\n'],
      mappings: 'AAAA',
    }),
  )
  await writeFile(
    join(wxtBuild, 'content-scripts/content.js'),
    'console.log(1)\n//# sourceMappingURL=content.js.map\n',
  )
  await writeFile(
    join(wxtBuild, 'content-scripts/content.js.map'),
    JSON.stringify({
      version: 3,
      sources: [join(proj, 'src/entrypoints/content.ts')],
      sourcesContent: ['export const value = 999\n'],
      mappings: 'AAAA',
    }),
  )
  const priorityConfig = parseChromeExtensionConfiguration({
    version: 1,
    adapter: 'wxt-build',
    book: BOOK,
    extensionRoot: 'ext',
    surface: { kind: 'content-script' },
    clicks: [{ title: 'Reload', kind: 'reload' }],
    stops: [
      {
        path: 'src/entrypoints/content.ts',
        line: 1,
        context: 'content-script',
      },
    ],
    observe: { kind: 'text', selector: '#status' },
    acknowledgedPermissions: ['http://127.0.0.1/*', 'http://localhost/*'],
  })
  const prioritySource = await prepareExtensionSource({
    repositoryRoot: wxtRepo,
    configuration: priorityConfig,
    privateFolder: wxtBuild,
    buildExtension: async () => ({
      kind: 'built',
      loadRoot: wxtBuild,
      wxtVersion: '0.21.5',
      durationMs: 5,
    }),
  })
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: wxtRepo,
        configuration: priorityConfig,
        source: prioritySource,
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'STOP_FILE_NOT_LOADED' &&
      error.details?.reason === 'sources-content-differs',
  )
})

// protects=debugger content-script isolation: rebinding an unrelated file never clears a withdrawn content-script stop, primary content-script attach keeps webRoot for unpacked path resolution while pathMapping isolates the HTTP host origin, and host-page output using js-debug's native U+A789 colon spelling is filtered out; fails_when=unrelated setBreakpoints clears withdrawal, webRoot is missing for unpacked scripts, or host-page logs/stops leak into extension output; no_claim=real js-debug
test('VscodeChromeExtensionDebugger scopes withdrawal clearing by request_seq, maps host origin away while keeping webRoot, and drops native-spelled host-page output', async (context) => {
  // Arrange
  const editor = await extensionEditorHarness({
    constants: { EXTENSION_WAKE_BOUND_MS: 80 },
  })
  const created = editor.createDebugger(
    [{ file: 'content.js', line: 2, context: 'content-script' }],
    {
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
    },
  )
  context.after(async () => {
    await created.debug.release()
    await editor.dispose()
  })
  const signal = new AbortController().signal
  const attaching = created.debug.attach(signal)
  await until(() => editor.started.length === 1)
  const primaryConfig = editor.started[0]?.configuration
  assert.equal(primaryConfig?.webRoot, editor.folder)
  const pathMapping = primaryConfig?.pathMapping as
    Record<string, string> | undefined
  assert.equal(
    pathMapping?.[`chrome-extension://${EXTENSION_ID}/`],
    `${editor.folder}/`,
  )
  assert.equal(
    pathMapping?.['http://127.0.0.1:41234/'],
    '/__codebook_host_page_unmapped__/',
  )
  const contentSession = await editor.addChild({ kind: 'page', id: 'cs-iso' })
  await attaching
  await created.debug.armStops(signal)
  created.debug.markReady()

  // Withdraw content.js, then rebind unrelated popup.js -> content.js MUST stay unverified
  const contentBpId = editor.adapterIdAt(contentSession, 'content.js', 2)
  editor.adapter.breakpointNews(contentSession, contentBpId, false, 2)
  editor.adapter.rebindFile(contentSession, 'popup.js')
  await assert.rejects(
    () => created.debug.ensureWorkerReady(signal),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'STOP_NOT_BOUND',
  )
  // Rebinding content.js itself clears the withdrawal
  editor.adapter.rebindFile(contentSession, 'content.js')
  await created.debug.ensureWorkerReady(signal)

  // Output from host-page HTTP URL and js-debug's native U+A789 colon display name (even with a workspace path) is filtered out; extension-origin output is kept
  editor.adapter.output(contentSession, 'host noise url\n', 'console', {
    path: 'http://127.0.0.1:41234/app.js',
  })
  editor.adapter.output(contentSession, 'host noise native\n', 'console', {
    name: '127.0.0.1\uA78941234/host.js',
    path: '/repo/host/host.js',
  })
  editor.adapter.output(contentSession, 'extension log\n', 'console', {
    name: `${EXTENSION_ID}/content.js`,
    path: editor.path('content.js'),
  })
  const outputs = created.events.filter(
    (e) => e.type === 'chrome-extension.output',
  )
  assert.equal(outputs.length, 1)
  assert.equal(
    (outputs[0]?.detail as { text?: string } | undefined)?.text,
    'extension log\n',
  )
})

// protects=HostDocumentTracker advances documentGeneration on pointer-triggered location.reload(), executor dispose/cdp close immediately abort pending reload waits, watchSurface ignores initial pre-commit blank URLs, waitInitialDocumentComplete fails with RUNTIME_FAILED when host never finishes, content-script-only runs skip stop-all-workers intervention, and post-reload early-continue pauses carry docGen 2 and seal EXTENSION_HISTORY_PINNED_FRAME_MISSING; fails_when=any of these lifecycle invariants regresses; no_claim=real Chrome
test('content-script executor and OwnedChromeExtensionRun handle pointer reload tracking, immediate dispose abort, pre-commit blank URLs, initial load failure, and post-reload early-continue pin failure', async (context) => {
  // 1. HostDocumentTracker observes pointer-triggered reload and notifies onDocumentReloadCommitted
  let trackedCommits = 0
  const surfaceTrack = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
  })
  const trackerExecutor = createChromeExtensionActionExecutor({
    cdp: surfaceTrack.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    onDocumentReloadCommitted: () => {
      trackedCommits += 1
    },
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 500,
    returnBoundMs: 500,
    settleMs: 10,
  })
  context.after(() => trackerExecutor.dispose())
  surfaceTrack.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL } },
    'surface-session',
  )
  // Duplicate loaderId is ignored; a new distinct loaderId increments again
  surfaceTrack.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL } },
    'surface-session',
  )
  assert.equal(trackedCommits, 1)
  surfaceTrack.emit(
    'Page.frameNavigated',
    { frame: { id: 'main-frame', loaderId: 'loader-3', url: HOST_URL } },
    'surface-session',
  )
  assert.equal(trackedCommits, 2)

  // 2. executor.dispose() immediately rejects a pending reload wait without waiting for stepTimeoutMs
  const surfaceDispose = fakeExtensionSurface({
    'Page.getFrameTree': () => ({
      frameTree: {
        frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
      },
    }),
    'Page.setLifecycleEventsEnabled': () => ({}),
    'Page.reload': () => ({}),
  })
  const disposeExecutor = createChromeExtensionActionExecutor({
    cdp: surfaceDispose.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => {},
    record: () => {},
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 10_000,
    returnBoundMs: 10_000,
    settleMs: 10,
  })
  const startedAt = performance.now()
  const pendingReload = disposeExecutor.run({
    index: 1,
    title: 'Reload aborted by dispose',
    kind: 'reload',
    inputs: [],
  })
  await waitUntil(
    () => surfaceDispose.methods().includes('Page.reload'),
    'reload sent before dispose',
  )
  disposeExecutor.dispose()
  await assert.rejects(
    async () => {
      const r = await pendingReload
      await r.completed
    },
    (error: unknown) =>
      error instanceof StudyError && error.code === 'CLICK_OUTCOME_UNKNOWN',
  )
  // gstack-timing-ok: verifies dispose() aborts the pending reload wait immediately instead of waiting for the 10 s stepTimeoutMs bound
  assert.equal(performance.now() - startedAt < 2_000, true)

  // 3. watchSurface ignores initial pre-commit "" and "about:blank" targetInfoChanged events during attach,
  //    and records stop-all-workers truthfully when the launch actually stopped workers (while omitting it when stoppedWorkersCount === 0)
  const attachGateBlank = defer<void>()
  const contentOnlyResolved = {
    ...resolvedHarnessRun({
      surface: {
        kind: 'content-script' as const,
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      stops: [
        {
          index: 1,
          path: 'content.js',
          absolutePath: '/repo/extension/content.js',
          line: 2,
          context: 'content-script' as const,
          sha256: 'aa',
          text: '',
        },
      ],
      clicks: [
        {
          index: 1,
          title: 'Reload',
          kind: 'reload' as const,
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
  const blankHarness = createRunHarness({
    resolved: contentOnlyResolved,
    stoppedWorkersCount: 1,
    attachGate: attachGateBlank.promise,
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  const blankPrep = blankHarness.run.prepare()
  await waitUntil(
    () => blankHarness.log.includes('debugger.attach'),
    'blank attach began',
  )
  blankHarness.surface.emit('Target.targetInfoChanged', {
    targetInfo: { targetId: 'surface-target', type: 'page', url: '' },
  })
  blankHarness.surface.emit('Target.targetInfoChanged', {
    targetInfo: {
      targetId: 'surface-target',
      type: 'page',
      url: 'about:blank',
    },
  })
  attachGateBlank.resolve()
  await blankPrep
  assert.equal(blankHarness.run.view().phase, 'ready')
  // Pre-seed launch worker stop is disclosed truthfully even on content-script-only runs when the manifest had a worker
  assert.equal(blankHarness.log.includes('intervention:stop-all-workers'), true)
  await blankHarness.run.stop()

  // 3b. When a content-script run also declares a service-worker stop, browser.stopWorkers runs AFTER the host page opened and BEFORE debugger.attach (TZ3)
  const dualStopResolved = {
    ...contentOnlyResolved,
    stops: [
      ...contentOnlyResolved.stops,
      {
        index: 2,
        path: 'worker.js',
        absolutePath: '/repo/extension/worker.js',
        line: 5,
        context: 'service-worker' as const,
        sha256: 'bb',
        text: '',
      },
    ],
  }
  const dualHarness = createRunHarness({
    resolved: dualStopResolved,
    workerHostTargetId: 'helper-dual',
    surfaceAnswers: {
      'Page.navigate': ({ url }) => {
        dualHarness.log.push(`Page.navigate ${String(url)}`)
        return {}
      },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await dualHarness.run.prepare()
  // The host page opens once it has its size, which the attached session gives it.
  const steps = [
    'browser.attachSurface',
    `Page.navigate ${HOST_URL}`,
    'browser.stopWorkers',
    'debugger.attach',
  ]
  assert.deepEqual(
    dualHarness.log.filter((entry) => steps.includes(entry)),
    steps,
  )
  await dualHarness.run.stop()

  // 4. waitInitialDocumentComplete fails with RUNTIME_FAILED if document.readyState never reaches 'complete'
  const stalledHarness = createRunHarness({
    resolved: contentOnlyResolved,
    timings: { boundMs: 120, pollMs: 15, readTimeoutMs: 80, settleMs: 10 },
    surfaceAnswers: {
      'Runtime.evaluate': (params) =>
        params.expression ===
        '({ readyState: document.readyState, href: location.href })'
          ? { result: { value: { readyState: 'loading', href: HOST_URL } } }
          : { result: { value: true } },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await assert.rejects(
    () => stalledHarness.run.prepare(),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUNTIME_FAILED' &&
      /did not finish loading/.test(error.message),
  )

  // 5. Case 4: Reload loader verification — a pre-commit beforeunload pause stays in documentGeneration 1 (preserving gen-1 frames if reload cancels),
  //    while a post-commit cross-socket pause arriving before Page.frameNavigated advances to documentGeneration 2 and seals EXTENSION_HISTORY_PINNED_FRAME_MISSING on early continue
  const { store } = await openExtensionStore(context)
  const shotGate = defer<Record<string, unknown>>()
  let activeLoaderId = 'loader-1'
  let recorderStudyId = ''
  let activeRecorder: ChromeExtensionHistoryRecorder | undefined
  const earlyContinueHarness = createRunHarness({
    resolved: contentOnlyResolved,
    surfaceAnswers: {
      'Page.getFrameTree': () => ({
        frameTree: {
          frame: { id: 'main-frame', loaderId: activeLoaderId, url: HOST_URL },
        },
      }),
      'Page.captureScreenshot': () =>
        activeLoaderId === 'loader-2'
          ? shotGate.promise
          : { data: pngOf(320, 200, 'gen1-shot').toString('base64') },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
    beginHistory: async (input) => {
      const headerInput = {
        ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
        surface: input.surface,
        declaredStops: [...input.declaredStops],
      }
      recorderStudyId = headerInput.studyId
      const begun = await ChromeExtensionHistoryRecorder.begin({
        start: () => store.start(headerInput),
        describeCause: String,
        summarize: async () => undefined,
      })
      if ('recorder' in begun) {
        activeRecorder = begun.recorder
        return begun.recorder
      }
      return undefined
    },
  })
  await earlyContinueHarness.run.prepare()

  // 5a. Pre-commit beforeunload pause while loaderId is STILL loader-1 stays documentGeneration 1
  earlyContinueHarness.executorInput.current?.onDocumentReloadStarted?.()
  const preCommitPause = earlyContinueHarness.openDeclaredPause(
    1,
    'content-script',
  )
  await waitUntil(
    () =>
      earlyContinueHarness.surface
        .methods()
        .filter((m) => m === 'Page.captureScreenshot').length === 1,
    'beforeunload pause pinned in gen 1',
  )
  earlyContinueHarness.pauses.close(
    preCommitPause.sessionId,
    preCommitPause.threadId,
  )
  // Reload canceled before commit: onDocumentReloadEnded leaves documentGeneration at 1
  earlyContinueHarness.executorInput.current?.onDocumentReloadEnded?.()

  // 5b. Next reload commits loader-2 in Chrome ahead of Page.frameNavigated: cross-socket pause resolves loader-2 -> docGen 2
  earlyContinueHarness.executorInput.current?.onDocumentReloadStarted?.()
  activeLoaderId = 'loader-2'
  const postCommitPause = earlyContinueHarness.openDeclaredPause(
    1,
    'content-script',
  )
  await waitUntil(
    () =>
      earlyContinueHarness.surface
        .methods()
        .filter((m) => m === 'Page.captureScreenshot').length === 2,
    'post-commit pin capture started for docGen 2 pause',
  )
  // Resume pause BEFORE screenshot resolves, then resolve screenshot and deliver late Page.frameNavigated(loader-2)
  earlyContinueHarness.pauses.close(
    postCommitPause.sessionId,
    postCommitPause.threadId,
  )
  shotGate.resolve({ data: pngOf(320, 200, 'late-shot').toString('base64') })
  earlyContinueHarness.executorInput.current?.onDocumentReloadCommitted?.(
    'loader-2',
  )
  earlyContinueHarness.executorInput.current?.onDocumentReloadEnded?.()
  await earlyContinueHarness.run.stop()
  assert.ok(activeRecorder)
  await activeRecorder.seal({}, 5_000)

  const sealedHistory = await store.read(recorderStudyId)
  const pauseOpens = sealedHistory.entries.filter(
    (entry) => entry.type === 'pause-open',
  )
  assert.equal(pauseOpens.length, 2)
  assert.equal(
    pauseOpens[0]?.type === 'pause-open'
      ? pauseOpens[0].documentGeneration
      : undefined,
    1,
  )
  assert.equal(
    pauseOpens[1]?.type === 'pause-open'
      ? pauseOpens[1].documentGeneration
      : undefined,
    2,
  )
  // Duplicate onDocumentReloadCommitted('loader-2') did NOT advance past gen 2
  const sealedResult = sealedHistory.entries.find(
    (entry) => entry.type === 'result',
  )
  assert.equal(
    sealedResult?.type === 'result'
      ? sealedResult.documentGeneration
      : undefined,
    2,
  )
  assert.equal(
    sealedHistory.seal?.reasons.some(
      (reason) => reason.code === 'EXTENSION_HISTORY_PINNED_FRAME_MISSING',
    ),
    true,
  )
})

// protects=format-3 result.documentGeneration clears stale pre-reload stream frames even with no gen-2 frame/pause, buildExtensionReplayModel sort comparator stays transitive at equal timeMs, and journal rules enforce format-specific documentGeneration invariants; fails_when=gen-1 pixels survive on gen-2 result, comparator breaks transitivity, or format 1/2 accepts documentGeneration; no_claim=webview rendering
test('format-3 replay clears gen-1 frames on gen-2 result, keeps equal-timeMs comparator transitive, and enforces journal documentGeneration rules', () => {
  // 1. Format-3 result carrying documentGeneration=2 clears gen-1 stream frame even with zero gen-2 frames or pauses
  const base = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
  const format3Header = parseExtensionHistoryHeader({
    ...base,
    formatVersion: 3,
    surface: { kind: 'content-script', path: CONTENT_SCRIPT_BUILTIN_HOST_PATH },
    declaredStops: [
      { index: 1, path: 'content.js', line: 2, context: 'content-script' },
    ],
  })
  const resultOnlyModel = buildExtensionReplayModel({
    header: format3Header,
    status: 'complete',
    entries: [
      {
        type: 'frame',
        sequence: 1,
        elapsedMs: 10,
        kind: 'stream',
        hash: '1'.repeat(64),
        byteLength: 24,
        width: 320,
        height: 200,
        capturedAtMs: 10,
        documentGeneration: 1,
      },
      {
        type: 'result',
        sequence: 2,
        elapsedMs: 50,
        outcome: 'changed',
        before: { value: '1' },
        after: { value: '2' },
        documentGeneration: 2,
      },
    ],
  })
  const resultOnlyMoment = resultOnlyModel.moments.find(
    (m) => m.event.type === 'result',
  )
  assert.deepEqual(resultOnlyMoment?.frame, { state: 'none' })

  // 2. Equal-timeMs total ordering: gen-1 frame (seq 3) sorts BEFORE gen-2 pause-open (seq 1) and result without docGen (seq 2) sorts AFTER both, keeping result frame cleared
  const equalTimeModel = buildExtensionReplayModel({
    header: format3Header,
    status: 'partial',
    entries: [
      {
        type: 'pause-open',
        sequence: 1,
        elapsedMs: 100,
        pauseId: 'p-eq',
        generation: 1,
        context: 'content-script',
        stopIndex: 1,
        targetUrl: HOST_URL,
        workerGeneration: 0,
        documentGeneration: 2,
      },
      {
        type: 'result',
        sequence: 2,
        elapsedMs: 100,
        outcome: 'changed',
        before: { value: 'a' },
        after: { value: 'b' },
      },
      {
        type: 'frame',
        sequence: 3,
        elapsedMs: 100,
        kind: 'stream',
        hash: '3'.repeat(64),
        byteLength: 24,
        width: 320,
        height: 200,
        capturedAtMs: 100,
        documentGeneration: 1,
      },
    ],
  })
  assert.deepEqual(
    equalTimeModel.moments.map((m) => m.event.type),
    ['frame', 'pause-open', 'result'],
  )
  assert.deepEqual(equalTimeModel.moments[1]?.frame, { state: 'none' })
  assert.deepEqual(equalTimeModel.moments[2]?.frame, { state: 'none' })

  // 3. Journal rules: format 1 rejects documentGeneration; format 3 requires it on pause-open & frame, enforces monotonic stream docGen, and rejects mismatched pin docGen
  const format1Header = parseExtensionHistoryHeader({
    ...base,
    formatVersion: 1,
  })
  assert.throws(
    () =>
      acceptExtensionHistoryEntry(
        newExtensionJournalProgress(),
        {
          type: 'frame',
          sequence: 1,
          elapsedMs: 10,
          kind: 'stream',
          hash: 'a'.repeat(64),
          byteLength: 20,
          width: 320,
          height: 200,
          capturedAtMs: 10,
          documentGeneration: 1,
        },
        format1Header,
      ),
    /documentGeneration/,
  )
  assert.throws(
    () =>
      acceptExtensionHistoryEntry(
        newExtensionJournalProgress(),
        {
          type: 'pause-open',
          sequence: 1,
          elapsedMs: 10,
          pauseId: 'p-missing-gen',
          generation: 1,
          context: 'content-script',
          stopIndex: 1,
          targetUrl: HOST_URL,
          workerGeneration: 0,
        },
        format3Header,
      ),
    /documentGeneration/,
  )
  const monoProgress = newExtensionJournalProgress()
  acceptExtensionHistoryEntry(
    monoProgress,
    {
      type: 'frame',
      sequence: 1,
      elapsedMs: 10,
      kind: 'stream',
      hash: 'a'.repeat(64),
      byteLength: 20,
      width: 320,
      height: 200,
      capturedAtMs: 10,
      documentGeneration: 2,
    },
    format3Header,
  )
  assert.throws(
    () =>
      acceptExtensionHistoryEntry(
        monoProgress,
        {
          type: 'frame',
          sequence: 2,
          elapsedMs: 20,
          kind: 'stream',
          hash: 'b'.repeat(64),
          byteLength: 20,
          width: 320,
          height: 200,
          capturedAtMs: 20,
          documentGeneration: 1,
        },
        format3Header,
      ),
    /documentGeneration/,
  )
  const pinProgress = newExtensionJournalProgress()
  acceptExtensionHistoryEntry(
    pinProgress,
    {
      type: 'pause-open',
      sequence: 1,
      elapsedMs: 10,
      pauseId: 'p-pin-mismatch',
      generation: 1,
      context: 'content-script',
      stopIndex: 1,
      targetUrl: HOST_URL,
      workerGeneration: 0,
      documentGeneration: 2,
    },
    format3Header,
  )
  assert.throws(
    () =>
      acceptExtensionHistoryEntry(
        pinProgress,
        {
          type: 'frame',
          sequence: 2,
          elapsedMs: 15,
          kind: 'pin',
          pauseId: 'p-pin-mismatch',
          hash: 'c'.repeat(64),
          byteLength: 20,
          width: 320,
          height: 200,
          capturedAtMs: 15,
          documentGeneration: 1,
        },
        format3Header,
      ),
    /documentGeneration/,
  )
})

// protects=CodeRabbit PR #471 regression guard covering reload failure guidance, non-blank initial load wait, multi-provider bound-URL validation, loopback host fallback on bind failure, non-regular pagePath refusal, pinned-hash conflict detection, fieldset-disabled input refusal, reload pause-sync race/timeout/stop bounds, and cross-generation replay eviction; fails_when=any of these edge races, security guards, or replay isolation invariants regress; no_claim=real Chrome CDP transport
test('CodeRabbit PR #471 regressions: resolver, host fallback, reload sync, replay eviction, and fieldset-disabled checks', async (context) => {
  // 1. Reload pre-dispatch failure advises starting a new run while keeping Side effects: none
  const reloadFailSurface = fakeExtensionSurface({
    'Page.setLifecycleEventsEnabled': () => {
      throw new Error('lifecycle unavailable')
    },
  })
  const reloadFailExecutor = createChromeExtensionActionExecutor({
    cdp: reloadFailSurface.connection,
    surfaceSessionId: 'surface-session',
    extensionId: EXTENSION_ID,
    surfaceOrigin: 'http://127.0.0.1:41234',
    surfaceUrl: HOST_URL,
    allowShadowDom: true,
    pauseState: new ExtensionPauseSet(),
    assertActionCurrent: () => undefined,
    record: () => undefined,
    roots: { storage: [], workspace: '/repo' },
    stepTimeoutMs: 1_000,
    returnBoundMs: 1_000,
    settleMs: 10,
  })
  await assert.rejects(
    () =>
      reloadFailExecutor.run({
        index: 1,
        title: 'Reload host',
        kind: 'reload',
        inputs: [],
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'RUNTIME_FAILED' &&
      /Start a new run/.test(error.recoveryOverride ?? '') &&
      /Side effects: none\./.test(error.recoveryOverride ?? ''),
  )
  reloadFailExecutor.dispose()

  // 2. matchesBoundUrl rejects a port matching only an unrelated all-ports entry when declared stops live in port-scoped provider entries
  const multiProviderRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Multi Provider Ext',
      version: '1.0.0',
      content_scripts: [
        {
          matches: ['http://127.0.0.1/*'],
          include_globs: ['http://127.0.0.1:5????/*'],
          js: ['content.js'],
        },
        {
          matches: ['http://127.0.0.1/*'],
          include_globs: ['http://127.0.0.1:6????/*'],
          js: ['content.js'],
        },
        {
          matches: ['http://127.0.0.1/*'],
          js: ['other.js'],
        },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
      'ext/other.js': 'console.log("other")\n',
    },
  )
  const multiProviderResolved = await resolveChromeExtensionRun({
    repositoryRoot: multiProviderRepo,
    configuration: parseChromeExtensionConfiguration(
      baseContentScriptConfig({
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      }),
    ),
  })
  assert.equal(
    multiProviderResolved.hostPage?.matchesBoundUrl?.(
      new URL('http://127.0.0.1:49152/index.html'),
    ),
    false,
  )
  assert.equal(
    multiProviderResolved.hostPage?.matchesBoundUrl?.(
      new URL('http://127.0.0.1:55000/index.html'),
    ),
    true,
  )
  assert.equal(
    multiProviderResolved.hostPage?.matchesBoundUrl?.(
      new URL('http://127.0.0.1:61234/index.html'),
    ),
    true,
  )

  // 3. Loopback host fallback tries localhost when 127.0.0.1 cannot bind an eligible port, adopting localhost's hostPage/stops/pinnedHashes
  const fallbackRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Fallback Host Ext',
      version: '1.0.0',
      content_scripts: [
        {
          matches: ['http://127.0.0.1/*'],
          include_globs: ['http://127.0.0.1:49999/*'],
          js: ['content.js'],
        },
        {
          matches: ['http://localhost/*'],
          js: ['content.js'],
        },
      ],
    },
    {
      'ext/content.js': 'const x = 1\nconsole.log(x)\n',
    },
  )
  const fallbackDecl = await resolveChromeExtensionRun({
    repositoryRoot: fallbackRepo,
    configuration: parseChromeExtensionConfiguration(
      baseContentScriptConfig({
        acknowledgedPermissions: ['http://127.0.0.1/*', 'http://localhost/*'],
      }),
    ),
  })
  assert.equal(fallbackDecl.hostCandidates?.length, 2)
  const triedHosts: string[] = []
  const fallbackHarness = createRunHarness({
    resolved: {
      ...fallbackDecl,
      surfaceUrl: 'http://localhost:41234/index.html',
    },
    startHostPageServer: async (hostPage) => {
      triedHosts.push(hostPage.hostname)
      if (hostPage.hostname === '127.0.0.1') {
        throw new StudyError(
          'RUNTIME_FAILED',
          'Could not bind eligible 127.0.0.1 port.',
        )
      }
      return {
        origin: 'http://localhost:41234',
        url: 'http://localhost:41234/index.html',
        port: 41234,
        isRunning: () => true,
        close: async () => undefined,
      }
    },
  })
  await fallbackHarness.run.prepare()
  assert.deepEqual(triedHosts, ['127.0.0.1', 'localhost'])
  assert.equal(fallbackHarness.run.view().phase, 'ready')
  await fallbackHarness.run.stop()

  // 4. Non-regular custom pagePath (directory named .html) is refused before read with INVALID_CONFIGURATION
  const dirPageRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Dir Page Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['content.js'] },
      ],
    },
    { 'ext/content.js': 'const x = 1\nconsole.log(x)\n' },
  )
  await mkdir(join(dirPageRepo, 'fixtures', 'host.html'), { recursive: true })
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: dirPageRepo,
        configuration: parseChromeExtensionConfiguration(
          baseContentScriptConfig({
            surface: { kind: 'content-script', pagePath: 'fixtures/host.html' },
            acknowledgedPermissions: ['http://127.0.0.1/*'],
          }),
        ),
      }),
    (error: unknown) =>
      error instanceof StudyError &&
      error.code === 'INVALID_CONFIGURATION' &&
      /must name a regular file/.test(error.message),
  )

  // 5. Overlapping custom pagePath and stop file that changes mid-resolve is refused with SOURCE_CHANGED
  const raceRepo = await createUnpackedExtensionRepo(
    context,
    {
      manifest_version: 3,
      name: 'Overlap Pin Ext',
      version: '1.0.0',
      content_scripts: [
        { matches: ['http://127.0.0.1/*'], js: ['shared.html'] },
      ],
    },
    {
      'ext/shared.html': 'const v = 1\nconsole.log(v)\n',
    },
  )
  const raceSource = await prepareExtensionSource({
    repositoryRoot: raceRepo,
    configuration: parseChromeExtensionConfiguration(
      baseContentScriptConfig({
        surface: { kind: 'content-script', pagePath: 'ext/shared.html' },
        stops: [{ path: 'shared.html', line: 2, context: 'content-script' }],
        acknowledgedPermissions: ['http://127.0.0.1/*'],
      }),
    ),
  })
  let mutatedOnce = false
  const mutatingSource = {
    ...raceSource,
    async resolveStop(
      stop: Parameters<typeof raceSource.resolveStop>[0],
      position: number,
      environment: Parameters<typeof raceSource.resolveStop>[2],
    ) {
      if (!mutatedOnce) {
        mutatedOnce = true
        await writeFile(
          join(raceRepo, 'ext/shared.html'),
          'const v = 2\nconsole.log(v)\n',
        )
      }
      return raceSource.resolveStop(stop, position, environment)
    },
  }
  await assert.rejects(
    () =>
      resolveChromeExtensionRun({
        repositoryRoot: raceRepo,
        source: mutatingSource,
        configuration: parseChromeExtensionConfiguration(
          baseContentScriptConfig({
            surface: { kind: 'content-script', pagePath: 'ext/shared.html' },
            stops: [
              { path: 'shared.html', line: 2, context: 'content-script' },
            ],
            acknowledgedPermissions: ['http://127.0.0.1/*'],
          }),
        ),
      }),
    (error: unknown) =>
      error instanceof StudyError && error.code === 'SOURCE_CHANGED',
  )

  // 6. waitInitialDocumentComplete does not finish on pre-commit about:blank / empty URL even when readyState is 'complete'
  let readyPolls = 0
  const reloadRaceResolved = {
    ...resolvedHarnessRun({
      surface: {
        kind: 'content-script',
        path: CONTENT_SCRIPT_BUILTIN_HOST_PATH,
      },
      surfaceUrl: HOST_URL,
      stops: [
        {
          index: 1,
          path: 'ext/content.js',
          absolutePath: '/repo/ext/content.js',
          line: 2,
          sha256: sha256('const x = 1\nconsole.log(x)\n'),
          text: 'const x = 1\nconsole.log(x)\n',
          context: 'content-script',
        },
      ],
      clicks: [{ index: 1, title: 'Reload', kind: 'reload', inputs: [] }],
    }),
    hostPage: {
      kind: 'built-in' as const,
      hostname: '127.0.0.1' as const,
      pathname: '/index.html',
    },
  }
  const blankFirstHarness = createRunHarness({
    resolved: reloadRaceResolved,
    timings: { boundMs: 500, pollMs: 10, readTimeoutMs: 100, settleMs: 10 },
    surfaceAnswers: {
      'Runtime.evaluate': (params) => {
        if (
          params.expression ===
          '({ readyState: document.readyState, href: location.href })'
        ) {
          readyPolls += 1
          if (readyPolls === 1)
            return { result: { value: { readyState: 'complete', href: '' } } }
          if (readyPolls === 2)
            return {
              result: {
                value: { readyState: 'complete', href: 'about:blank' },
              },
            }
          return {
            result: { value: { readyState: 'complete', href: HOST_URL } },
          }
        }
        return { result: { value: true } }
      },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await blankFirstHarness.run.prepare()
  assert.equal(readyPolls, 3)
  await blankFirstHarness.run.stop()

  // 7. Pause opened and continued while Page.getFrameTree is pending during reload is still recorded (opened + closed), and a stale reply after commit does not double-advance generation
  const { store } = await openExtensionStore(context)
  const frameTreeGate = defer<Record<string, unknown>>()
  let frameTreeCalls = 0
  let studyId1 = ''
  let raceRecorder: ChromeExtensionHistoryRecorder | undefined
  const reloadRaceHarness = createRunHarness({
    resolved: reloadRaceResolved,
    timings: { boundMs: 500, pollMs: 10, readTimeoutMs: 100, settleMs: 10 },
    beginHistory: async (input) => {
      const headerInput = {
        ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
        surface: input.surface,
        declaredStops: [...input.declaredStops],
      }
      studyId1 = headerInput.studyId
      const begun = await ChromeExtensionHistoryRecorder.begin({
        start: () => store.start(headerInput),
        describeCause: String,
        summarize: async () => undefined,
        startBoundMs: 30_000,
      })
      if (!('recorder' in begun)) throw new Error('history begin failed')
      raceRecorder = begun.recorder
      return begun.recorder
    },
    surfaceAnswers: {
      'Page.getFrameTree': () => {
        frameTreeCalls += 1
        // Call 1 (prepare) returns loader-1; Call 2 (verifyReloadCommitBeforePause) waits on gate
        if (frameTreeCalls === 1) {
          return {
            frameTree: {
              frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
            },
          }
        }
        return frameTreeGate.promise
      },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await reloadRaceHarness.run.prepare()
  reloadRaceHarness.executorInput.current?.onDocumentReloadStarted?.()
  // Open declared pause during reload and continue it BEFORE Page.getFrameTree replies
  const racePause = reloadRaceHarness.openDeclaredPause(1, 'content-script')
  await waitUntil(
    () => frameTreeCalls >= 2,
    'verifyReloadCommitBeforePause sent',
  )
  reloadRaceHarness.pauses.close(racePause.sessionId, racePause.threadId)
  // Commit reload (loader-2) BEFORE the stale Page.getFrameTree(loader-1) reply resolves
  reloadRaceHarness.executorInput.current?.onDocumentReloadCommitted?.(
    'loader-2',
  )
  frameTreeGate.resolve({
    frameTree: {
      frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
    },
  })
  reloadRaceHarness.executorInput.current?.onDocumentReloadEnded?.()
  await reloadRaceHarness.run.stop()
  assert.ok(raceRecorder)
  await raceRecorder.seal({}, 5_000)
  const raceHistory = await store.read(studyId1)
  const pauseOpens = raceHistory.entries.filter((e) => e.type === 'pause-open')
  const pauseCloses = raceHistory.entries.filter(
    (e) => e.type === 'pause-close',
  )
  assert.equal(pauseOpens.length, 1)
  assert.equal(pauseOpens[0]?.generation, racePause.generation)
  // Stale loader-1 reply must NOT advance generation past 2
  assert.equal(pauseOpens[0]?.documentGeneration, 2)
  assert.equal(pauseCloses.length, 1)
  assert.equal(pauseCloses[0]?.reason, 'continue')

  // 8a. Unconfirmed reload pause (Page.getFrameTree fails) advances generation so a gen-1 stream frame never pairs onto it
  let unconfirmedCalls = 0
  let studyId2 = ''
  let unconfirmedRecorder: ChromeExtensionHistoryRecorder | undefined
  const unconfirmedHarness = createRunHarness({
    resolved: reloadRaceResolved,
    timings: { boundMs: 500, pollMs: 10, readTimeoutMs: 100, settleMs: 10 },
    beginHistory: async (input) => {
      const headerInput = {
        ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
        surface: input.surface,
        declaredStops: [...input.declaredStops],
      }
      studyId2 = headerInput.studyId
      const begun = await ChromeExtensionHistoryRecorder.begin({
        start: () => store.start(headerInput),
        describeCause: String,
        summarize: async () => undefined,
        startBoundMs: 30_000,
      })
      if (!('recorder' in begun)) throw new Error('history begin failed')
      unconfirmedRecorder = begun.recorder
      // Record a gen-1 stream frame before the unconfirmed reload pause
      begun.recorder.frameObserver.frame({
        data: pngOf(320, 200, 'gen1-before-unconfirmed').toString('base64'),
        elapsedMs: begun.recorder.frameObserver.elapsedMs(),
        kind: 'stream',
      })
      return begun.recorder
    },
    surfaceAnswers: {
      'Page.getFrameTree': () => {
        unconfirmedCalls += 1
        if (unconfirmedCalls === 1) {
          return {
            frameTree: {
              frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
            },
          }
        }
        throw new Error('Page.getFrameTree timed out')
      },
      'Page.captureScreenshot': () => {
        throw new Error('screenshot unavailable')
      },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await unconfirmedHarness.run.prepare()
  unconfirmedHarness.executorInput.current?.onDocumentReloadStarted?.()
  const unconfirmedPause = unconfirmedHarness.openDeclaredPause(
    1,
    'content-script',
  )
  await waitUntil(
    () => unconfirmedCalls >= 2,
    'unconfirmed verifyReloadCommitBeforePause sent',
  )
  unconfirmedHarness.pauses.close(
    unconfirmedPause.sessionId,
    unconfirmedPause.threadId,
  )
  unconfirmedHarness.executorInput.current?.onDocumentReloadEnded?.()
  await unconfirmedHarness.run.stop()
  assert.ok(unconfirmedRecorder)
  await unconfirmedRecorder.seal({}, 5_000)
  const unconfirmedHistory = await store.read(studyId2)
  const unconfirmedModel = buildExtensionReplayModel(unconfirmedHistory)
  const unconfirmedPauseMoment = unconfirmedModel.moments.find(
    (m) => m.event.type === 'pause-open',
  )
  assert.equal(unconfirmedPauseMoment?.stop?.documentGeneration, 2)
  // Gen-1 stream frame must NEVER be substituted onto the unconfirmed pause
  assert.equal(unconfirmedPauseMoment?.frame.state, 'none')

  // 8b. stop() arms the 10 s stop bound before pauseSyncChain settles and detaches late CDP replies so documentGeneration and history stay untouched
  let hungCalls = 0
  const hungGate = defer<Record<string, unknown>>()
  const hungTimers = manualClock()
  let detachedPauseOpens = 0
  let detachedDocCommits = 0
  const hungHarness = createRunHarness({
    resolved: reloadRaceResolved,
    clock: hungTimers.clock,
    beginHistory: async (input) => {
      const headerInput = {
        ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
        surface: input.surface,
        declaredStops: [...input.declaredStops],
      }
      const begun = await ChromeExtensionHistoryRecorder.begin({
        start: () => store.start(headerInput),
        describeCause: String,
        summarize: async () => undefined,
        startBoundMs: 30_000,
      })
      if (!('recorder' in begun)) throw new Error('history begin failed')
      const base = begun.recorder
      return {
        frameObserver: base.frameObserver,
        nowMs: () => base.nowMs(),
        pauseOpened: (pause): void => {
          detachedPauseOpens += 1
          base.pauseOpened(pause)
        },
        captured: (pauseId, capture): void => base.captured(pauseId, capture),
        pinned: (pauseId, pngBase64): void => base.pinned(pauseId, pngBase64),
        pinCaptureFailed: (pauseId): void => base.pinCaptureFailed(pauseId),
        documentCommitted: (): void => {
          detachedDocCommits += 1
          base.documentCommitted()
        },
        pauseClosed: (pauseId, reason, endedAtMs): void =>
          base.pauseClosed(pauseId, reason, endedAtMs),
        resultObserved: (observed): void => base.resultObserved(observed),
        surfaceEnded: (): void => base.surfaceEnded(),
        get livePartialCode() {
          return base.livePartialCode
        },
      }
    },
    surfaceAnswers: {
      'Page.getFrameTree': () => {
        hungCalls += 1
        if (hungCalls === 1) {
          return {
            frameTree: {
              frame: { id: 'main-frame', loaderId: 'loader-1', url: HOST_URL },
            },
          }
        }
        return hungGate.promise
      },
    },
    startHostPageServer: async () => ({
      origin: 'http://127.0.0.1:41234',
      url: HOST_URL,
      port: 41234,
      isRunning: () => true,
      close: async () => undefined,
    }),
  })
  await hungHarness.run.prepare()
  hungHarness.executorInput.current?.onDocumentReloadStarted?.()
  hungHarness.openDeclaredPause(1, 'content-script')
  await waitUntil(
    () => hungCalls >= 2,
    'hung verifyReloadCommitBeforePause sent',
  )
  const stopping = hungHarness.run.stop()
  // The 10 s stop bound must be armed immediately even while pauseSyncChain is still waiting on hungGate
  await waitUntil(
    () => hungTimers.pendingDelays().includes(10_000),
    'stop bound armed while pauseSyncChain pending',
  )
  hungTimers.fire(10_000)
  await stopping
  // Resolving hungGate after stop detached pauseSyncChain must NOT update documentGeneration or history
  hungGate.resolve({
    frameTree: {
      frame: { id: 'main-frame', loaderId: 'loader-2', url: HOST_URL },
    },
  })
  await new Promise((resolve) => setTimeout(resolve, 20)) // gstack-timing-ok: allow any detached microtask to settle before asserting zero mutations
  assert.equal(detachedPauseOpens, 0)
  assert.equal(detachedDocCommits, 0)

  // 9. Format-3 replay model evicts an unclosed gen-1 pause once a gen-2 stream frame arrives
  const format3ReplayHeader = parseExtensionHistoryHeader({
    ...extensionHistoryHeader(EXTENSION_WORKSPACE_KEY),
    formatVersion: 3,
    surface: { kind: 'content-script', path: CONTENT_SCRIPT_BUILTIN_HOST_PATH },
    declaredStops: [
      {
        index: 1,
        context: 'content-script',
        path: 'ext/content.js',
        line: 2,
      },
    ],
  })
  const evictionModel = buildExtensionReplayModel({
    header: format3ReplayHeader,
    status: 'partial',
    entries: [
      {
        type: 'frame',
        sequence: 1,
        elapsedMs: 10,
        kind: 'stream',
        hash: '1'.repeat(64),
        byteLength: 10,
        width: 100,
        height: 100,
        capturedAtMs: 10,
        documentGeneration: 1,
      },
      {
        type: 'pause-open',
        sequence: 2,
        elapsedMs: 20,
        pauseId: 'run:1:content-script:1',
        generation: 1,
        context: 'content-script',
        stopIndex: 1,
        targetUrl: HOST_URL,
        workerGeneration: 0,
        documentGeneration: 1,
      },
      {
        type: 'frame',
        sequence: 3,
        elapsedMs: 30,
        kind: 'stream',
        hash: '2'.repeat(64),
        byteLength: 10,
        width: 100,
        height: 100,
        capturedAtMs: 30,
        documentGeneration: 2,
      },
    ],
  })
  assert.equal(
    evictionModel.moments[1]?.stop?.pauseId,
    'run:1:content-script:1',
  )
  assert.equal(evictionModel.moments[2]?.stop, undefined)
  assert.equal(evictionModel.moments[2]?.frame.state, 'stream')
  if (evictionModel.moments[2]?.frame.state === 'stream') {
    assert.equal(evictionModel.moments[2].frame.frame.hash, '2'.repeat(64))
  }

  // 10. isEditableTextControlVisible rejects an input inside a disabled fieldset (:disabled) even when element.disabled is false
  const prevGetComputedStyle = globalThis.getComputedStyle
  try {
    globalThis.getComputedStyle = (() => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
    })) as unknown as typeof globalThis.getComputedStyle
    const fieldsetDisabledInput = {
      isConnected: true,
      disabled: false,
      readOnly: false,
      matches: (selector: string) => selector === ':disabled',
    } as unknown as HTMLInputElement
    assert.equal(
      isEditableTextControlVisible(fieldsetDisabledInput, {
        width: 120,
        height: 30,
      } as DOMRect),
      false,
    )
  } finally {
    globalThis.getComputedStyle = prevGetComputedStyle
  }
})

async function until(check: () => boolean): Promise<void> {
  await waitUntil(check, 'condition to hold', 2_000)
}
