import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import type {
  CapturedExtensionStop,
  ExtensionStopContext,
} from '../../chromeExtensionContracts'
import type { ExtensionHistoryHeader } from '../../chromeExtensionHistorySchemas'
import type { ExtensionHistoryIdentity } from '../../chromeExtensionHistorySink'
import type { ExtensionHistoryTypes } from '../../chromeExtensionHistoryTypes'
import type { ExtensionHistoryJournalLimits } from '../../chromeExtensionHistoryWriter'
import { createExtensionStorageDescriptor } from '../../chromeExtensionStorageDescriptor'
import { NodeHistoryStore } from '../../nodeTestHistoryStore'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import { sha256 } from '../../runtimeSupport/utils/sha256'

import { removeTestFolder } from './removeTestFolder'

/** The workspace key every extension history test uses. */
export const EXTENSION_WORKSPACE_KEY = sha256(
  'chrome-extension-history-test-workspace',
)

/** The executed file of the page stop, three lines. */
export const POPUP_SOURCE_TEXT =
  'document.querySelector("#ping").addEventListener("click", () => {\n  chrome.runtime.sendMessage({ type: "ping" })\n})\n'

/** The executed file of the service-worker stop, three lines. */
export const WORKER_SOURCE_TEXT =
  'chrome.runtime.onMessage.addListener((message, sender, reply) => {\n  reply({ pong: message.type })\n})\n'

/** The executed file of the stop in the extension's own server, three lines. */
export const SERVER_SOURCE_TEXT =
  "app.post('/links', (request, response) => {\n  response.status(201).json({ saved: request.body.url })\n})\n"

/**
 * Builds what a resolved declaration tells the history: the extension `Bookmark Notes 1.2.0`, a popup, a page stop at `popup.js:2` and a service-worker stop at `worker.js:2`.
 * @returns The identity the run hands its history starter.
 * @example const identity = extensionIdentity()
 */
export function extensionIdentity(): ExtensionHistoryIdentity {
  return {
    extension: {
      id: 'abcdefghijklmnopabcdefghijklmnop',
      name: 'Bookmark Notes',
      version: '1.2.0',
    },
    surface: { kind: 'popup', path: 'popup.html' },
    declaredStops: [
      { index: 1, path: 'popup.js', line: 2, context: 'page' },
      { index: 2, path: 'worker.js', line: 2, context: 'service-worker' },
    ],
    chromeVersion: 'Google Chrome 156.0.8078.74',
  }
}

/**
 * Builds what the declaration of a run with the extension's own server tells the history: that of {@link extensionIdentity}, the server on port 4230 and a stop in its route at `server/server.js:2`.
 * @returns The identity the run hands its history starter.
 * @example extensionServerIdentity().declaredStops[2]?.context // => 'api-server'
 */
export function extensionServerIdentity(): ExtensionHistoryIdentity {
  const identity = extensionIdentity()
  return {
    ...identity,
    declaredStops: [
      ...identity.declaredStops,
      { index: 3, path: 'server/server.js', line: 2, context: 'api-server' },
    ],
    apiServer: { packageRoot: 'server', entry: 'server.js', port: 4230 },
  }
}

/**
 * Builds the header input of an extension history, the way the run builds it.
 * @param workspaceKey - The workspace key.
 * @param identity - What the declaration told; the popup without a server when omitted.
 * @returns The header without its `formatVersion`, which the store stamps.
 * @example const header = extensionHistoryHeader(EXTENSION_WORKSPACE_KEY)
 */
export function extensionHistoryHeader(
  workspaceKey: string,
  identity: ExtensionHistoryIdentity = extensionIdentity(),
): Omit<ExtensionHistoryHeader, 'formatVersion'> {
  const instanceId = randomUUID()
  const runId = randomUUID()
  return {
    profile: 'chrome-extension',
    workspaceKey,
    studyId: `${instanceId}_${runId}`,
    instanceId,
    runId,
    createdAt: '2026-11-01T00:00:00.000Z',
    question: 'Extension run: Bookmark Notes',
    extension: identity.extension,
    surface: identity.surface,
    declaredStops: identity.declaredStops.map((stop) => ({ ...stop })),
    repositoryRevision: { revision: 'abc1234', dirty: false },
    chrome: { version: identity.chromeVersion },
    ...(identity.apiServer && { apiServer: identity.apiServer }),
  }
}

/**
 * Builds a PNG-shaped buffer the frame writer accepts: the real signature and header chunk with the given size, then `salt` bytes so two frames of one size differ.
 * @param width - The frame width in pixels.
 * @param height - The frame height in pixels.
 * @param salt - Text appended after the header; equal salts make identical frames.
 * @returns The buffer.
 * @example pngOf(720, 640, 'a').byteLength // => 25
 */
export function pngOf(width: number, height: number, salt: string): Buffer {
  const header = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(header)
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  return Buffer.concat([header, Buffer.from(salt)])
}

/** What a stop of each context stands in: its file with its text, the function and one local of it, and the address of what runs it. */
const STOP_PLACES: Record<
  ExtensionStopContext,
  {
    path: string
    text: string
    functionName: string
    local: { name: string; value: string }
    targetUrl: string
  }
> = {
  page: {
    path: 'popup.js',
    text: POPUP_SOURCE_TEXT,
    functionName: 'onClick',
    local: { name: 'type', value: '"ping"' },
    targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
  },
  'content-script': {
    path: 'content.js',
    text: POPUP_SOURCE_TEXT,
    functionName: 'onClick',
    local: { name: 'type', value: '"ping"' },
    targetUrl: 'http://127.0.0.1:41234/index.html',
  },
  'service-worker': {
    path: 'worker.js',
    text: WORKER_SOURCE_TEXT,
    functionName: 'onMessage',
    local: { name: 'pong', value: '"ping"' },
    targetUrl: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/worker.js',
  },
  'api-server': {
    path: 'server/server.js',
    text: SERVER_SOURCE_TEXT,
    functionName: 'saveLink',
    local: { name: 'url', value: '"https://example.com/article"' },
    targetUrl: 'http://127.0.0.1:4230/',
  },
}

/**
 * Builds the run's capture of one stop with a presentable snapshot: the top frame at the stop's line with its source text, a local scope and one variable.
 * @param options - Which stop, its context and file, the executed text and the worker generation.
 * @returns A capture the recorder journals.
 * @example recorder.captured(pauseId, capturedStop({ stopIndex: 1, context: 'page' }))
 */
export function capturedStop(options: {
  stopIndex: number
  context: ExtensionStopContext
  workerGeneration?: number
  targetUrl?: string
  text?: string
}): CapturedExtensionStop {
  const place = STOP_PLACES[options.context]
  const text = options.text ?? place.text
  const { path } = place
  const hash = sha256(text)
  const snapshot: ReplayDebugSnapshot = {
    version: 1,
    frames: [
      {
        name: place.functionName,
        line: 2,
        column: 1,
        source: { name: path, text, hash, line: 2 },
        scopes: [{ name: 'Local', variables: [0] }],
      },
    ],
    variables: [
      {
        ...place.local,
        type: 'string',
        children: [],
      },
    ],
    limitations: [],
  }
  return {
    stopIndex: options.stopIndex,
    path,
    line: 2,
    context: options.context,
    workerGeneration:
      options.workerGeneration ??
      (options.context === 'service-worker' ? 1 : 0),
    targetUrl: options.targetUrl ?? place.targetUrl,
    sha256: hash,
    capturedAtMs: 0,
    snapshot,
  }
}

/**
 * Makes a private learning directory and an extension history store over it, both removed when the test ends.
 * @param context - The test whose end removes the directory.
 * @param now - The run clock the store's writers stamp entries with; the real one when omitted.
 * @returns The store and its directory.
 * @example const { store } = await openExtensionStore(context)
 */
export async function openExtensionStore(
  context: TestContext,
  now?: () => number,
  limits?: ExtensionHistoryJournalLimits,
): Promise<{
  store: NodeHistoryStore<ExtensionHistoryTypes>
  learningDirectory: string
}> {
  const learningDirectory = await mkdtemp(
    join(tmpdir(), 'codebook-extension-history-'),
  )
  context.after(() => removeTestFolder(learningDirectory))
  const store = new NodeHistoryStore(
    createExtensionStorageDescriptor({
      ...(now ? { now } : {}),
      ...(limits ? { limits } : {}),
    }),
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
  )
  return { store, learningDirectory }
}
