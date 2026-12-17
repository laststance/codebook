// Bundled zero-dep `--test-reporter` module for `adapter: "node-native"` (`node --test`).
// Emits structured NDJSON (`test:start`, `test:pass`, `test:fail`, and terminal `test:complete`) into Codebook's private 0700 report destination, recovering original caller `file`/`line`/`column` from `nodeNativeTestBootstrap.ts` when `node:test`'s event file points to the shim.
// Uses `export =` so both `tsc` (`module: Node16`) and `esbuild --format=cjs` emit `module.exports = nodeNativeTestReporter`, which Node 24's `--test-reporter=<fileUrl>` loads directly as an async generator function.
import { fileURLToPath } from 'node:url'

import {
  NODE_NATIVE_TEST_CALLSITE_SYMBOL,
  NODE_NATIVE_TEST_TITLE_PATH_LIMIT,
  type NodeNativeCallSiteRegistry,
} from './nodeTestNativeConstants'

type RawNodeTestEvent = {
  type: string
  data?: Record<string, unknown>
}

type TrackedNode = {
  name: string
  parentId: number
  nesting: number
  isSuite: boolean
  hasChildren: boolean
  titlePath: string[]
  file: string | null
  line: number | null
  column: number | null
}

type ReporterState = {
  nodes: Map<number, TrackedNode>
  nestingStack: string[]
  registry: NodeNativeCallSiteRegistry | undefined
}

/**
 * Safely casts an unknown value to a plain string-keyed object record.
 * Called by payload readers across this reporter.
 *
 * @param value - Unknown input.
 * @returns The object record, or `undefined` when not a non-null object.
 * @example asRecord(data.details)
 */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

/**
 * Converts a `file://` URL string to a local filesystem path, keeping the raw string if URL decoding fails.
 * Called by {@link normalizeEventFile}.
 *
 * @param fileUrl - String starting with `file://`.
 * @returns Decoded filesystem path or original string.
 * @example fileUrlToPathSafe('file:///repo/a.test.mjs') // => '/repo/a.test.mjs'
 */
function fileUrlToPathSafe(fileUrl: string): string {
  try {
    return fileURLToPath(fileUrl)
  } catch {
    return fileUrl
  }
}

/**
 * Normalizes a `file://` URL or filesystem path reported by `node:test` into a plain path string.
 * Called by {@link resolveLocation}.
 *
 * @param value - Raw `event.data.file`.
 * @returns Normalized file path, or `null` when absent.
 * @example normalizeEventFile('file:///repo/a.test.mjs') // => '/repo/a.test.mjs'
 */
function normalizeEventFile(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  return value.startsWith('file://') ? fileUrlToPathSafe(value) : value
}

/**
 * Reads the optional in-process call-site registry installed by `nodeNativeTestBootstrap.ts`.
 * Called once per reporter invocation.
 *
 * @returns The call-site registry, or `undefined` when the bootstrap was not loaded.
 * @example readCallSiteRegistry()
 */
function readCallSiteRegistry(): NodeNativeCallSiteRegistry | undefined {
  return asRecord(Reflect.get(globalThis, NODE_NATIVE_TEST_CALLSITE_SYMBOL)) as
    NodeNativeCallSiteRegistry | undefined
}

/**
 * Walks tracked `parentId` links from a child node up to root `0` to collect enclosing titles in outermost-first order.
 * Called by {@link buildTitlePath}.
 *
 * @param nodes - Tracked nodes by `testId`.
 * @param name - Current item title.
 * @param parentId - Positive parent `testId`.
 * @returns Exact title path array.
 * @example walkParentChain(nodes, 'B', 1) // => ['A', 'B']
 */
function walkParentChain(
  nodes: ReadonlyMap<number, TrackedNode>,
  name: string,
  parentId: number,
): string[] {
  const chain: string[] = [name]
  let cursor = parentId
  for (let hop = 0; hop < NODE_NATIVE_TEST_TITLE_PATH_LIMIT + 4; hop += 1) {
    const parent = nodes.get(cursor)
    if (!parent) break
    chain.push(parent.name)
    cursor = parent.parentId
    if (cursor <= 0) break
  }
  return chain.reverse()
}

/**
 * Reconstructs the full enclosing title path for a test or suite event using `parentId` links when available, falling back to the nesting stack.
 * Called by {@link createTrackedNode}.
 *
 * @param nodes - Tracked nodes by `testId`.
 * @param nestingStack - Fallback stack indexed by `nesting`.
 * @param name - Current item title.
 * @param parentId - Parent `testId` (`0` for root).
 * @param nesting - Zero-based nesting depth.
 * @returns Exact title path array, outermost first.
 * @example buildTitlePath(nodes, stack, 'B', 1, 1) // => ['A', 'B']
 */
function buildTitlePath(
  nodes: ReadonlyMap<number, TrackedNode>,
  nestingStack: readonly string[],
  name: string,
  parentId: number,
  nesting: number,
): string[] {
  return parentId > 0
    ? walkParentChain(nodes, name, parentId)
    : [...nestingStack.slice(0, nesting), name]
}

/**
 * Recovers the original user-code `{ file, line, column }` from the bootstrap registry when `node:test` attributed `rawFile` to the bootstrap shim.
 * Called by {@link resolveLocation}.
 *
 * @param rawFile - Normalized file path reported by `node:test`.
 * @param titlePath - Full title path of the node.
 * @param registry - Optional bootstrap call-site registry.
 * @returns Recovered caller location, or `undefined`.
 * @example recoverBootstrapCallSite(rawFile, ['A', 'B'], registry)
 */
function recoverBootstrapCallSite(
  rawFile: string | null,
  titlePath: readonly string[],
  registry: NodeNativeCallSiteRegistry | undefined,
): { file: string; line: number; column: number } | undefined {
  if (rawFile === null || registry === undefined) return undefined
  if (!registry.bootstrapFiles.has(rawFile)) return undefined
  return registry.consume(titlePath)
}

/**
 * Resolves the best `{ file, line, column }` for a node, substituting the bootstrap's V8 `CallSite` only when `node:test` attributed the registration to the bootstrap shim itself.
 * Called by {@link createTrackedNode}.
 *
 * @param data - Raw event payload.
 * @param titlePath - Full title path of the node.
 * @param registry - Optional bootstrap call-site registry.
 * @returns Normalized `{ file, line, column }`.
 * @example resolveLocation(data, ['A', 'B'], registry)
 */
function resolveLocation(
  data: Record<string, unknown>,
  titlePath: readonly string[],
  registry: NodeNativeCallSiteRegistry | undefined,
): { file: string | null; line: number | null; column: number | null } {
  const rawFile = normalizeEventFile(data.file)
  const recovered = recoverBootstrapCallSite(rawFile, titlePath, registry)
  if (recovered !== undefined) return recovered
  return {
    file: rawFile,
    line: typeof data.line === 'number' ? data.line : null,
    column: typeof data.column === 'number' ? data.column : null,
  }
}

/**
 * Tells whether a raw `node:test` event describes a suite (`describe`/`suite`) rather than a leaf test.
 * Called by {@link parseNodeEventMeta}.
 *
 * @param data - Raw event data object.
 * @returns `true` for suite events.
 * @example isSuitePayload(event.data)
 */
function isSuitePayload(data: Record<string, unknown>): boolean {
  const details = asRecord(data.details)
  return data.type === 'suite' || details?.type === 'suite'
}

/**
 * Reads integer field `key` from `data`, returning `fallback` when absent or non-numeric.
 * Called by {@link parseNodeEventMeta}.
 *
 * @param data - Raw event data object.
 * @param key - Field name.
 * @param fallback - Default integer value.
 * @returns Numeric value or `fallback`.
 * @example numberField(data, 'parentId', 0)
 */
function numberField(
  data: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const value = data[key]
  return typeof value === 'number' ? value : fallback
}

/**
 * Stores a newly created node by `testId` and marks its parent as having child nodes.
 * Called by {@link createTrackedNode}.
 *
 * @param state - Mutable reporter state.
 * @param testId - Event `testId` (or `-1`).
 * @param parentId - Parent `testId` (or `0`).
 * @param node - Newly created {@link TrackedNode}.
 * @example registerTrackedNode(state, 2, 1, node)
 */
function registerTrackedNode(
  state: ReporterState,
  testId: number,
  parentId: number,
  node: TrackedNode,
): void {
  if (testId > 0) state.nodes.set(testId, node)
  if (parentId <= 0) return
  const parent = state.nodes.get(parentId)
  if (parent) parent.hasChildren = true
}

/**
 * Reads a string property from an event data record with a default fallback.
 * Called by {@link createTrackedNode}.
 *
 * @param record - Event data record.
 * @param key - Property name.
 * @param fallback - Value returned when missing or non-string.
 * @returns String value.
 * @example stringField(data, 'name', '')
 */
function stringField(
  record: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  const value = record[key]
  return typeof value === 'string' ? value : fallback
}

/**
 * Creates, registers, and links a new {@link TrackedNode} in `state`.
 * Called by {@link upsertNode} when a `testId` has not been seen before.
 *
 * @param state - Mutable reporter state.
 * @param data - Raw event data object.
 * @param testId - Event `testId` (or `-1`).
 * @param isSuite - Whether the node is a suite.
 * @returns Newly registered {@link TrackedNode}.
 * @example createTrackedNode(state, event.data, 2, false)
 */
function createTrackedNode(
  state: ReporterState,
  data: Record<string, unknown>,
  testId: number,
  isSuite: boolean,
): TrackedNode {
  const name = stringField(data, 'name', '')
  const nesting = numberField(data, 'nesting', 0)
  const parentId = numberField(data, 'parentId', 0)
  const titlePath = buildTitlePath(
    state.nodes,
    state.nestingStack,
    name,
    parentId,
    nesting,
  )
  state.nestingStack.length = nesting
  state.nestingStack[nesting] = name
  const node: TrackedNode = {
    name,
    parentId,
    nesting,
    isSuite,
    hasChildren: false,
    titlePath,
    ...resolveLocation(data, titlePath, state.registry),
  }
  registerTrackedNode(state, testId, parentId, node)
  return node
}

/**
 * Registers or updates a tracked suite/test node from `test:enqueue`, `test:start`, `test:pass`, `test:fail`, or `test:complete`.
 * Called by {@link formatReporterEvent}.
 *
 * @param state - Mutable reporter state.
 * @param data - Raw event data object.
 * @returns The tracked node record.
 * @example upsertNode(state, event.data)
 */
function upsertNode(
  state: ReporterState,
  data: Record<string, unknown>,
): TrackedNode {
  const testId = numberField(data, 'testId', -1)
  const isSuite = isSuitePayload(data)
  const existing = testId > 0 ? state.nodes.get(testId) : undefined
  if (existing) {
    if (isSuite) existing.isSuite = true
    return existing
  }
  return createTrackedNode(state, data, testId, isSuite)
}

/**
 * Checks whether a Node test event `skip` or `todo` flag is enabled (boolean `true` or string reason).
 * Called by {@link outcomeFlags}.
 *
 * @param value - Raw `data.skip` or `data.todo` property.
 * @returns `true` when the test was marked skipped or TODO.
 * @example isActiveFlag('pending') // => true
 */
function isActiveFlag(value: unknown): boolean {
  return value === true || typeof value === 'string'
}

/**
 * Reads `failureType` from a normalized error object when it is a string.
 * Called by {@link extractFailureType}.
 *
 * @param error - Normalized `details.error` record.
 * @returns Failure type string or `undefined`.
 * @example failureTypeOf(error)
 */
function failureTypeOf(
  error: Record<string, unknown> | undefined,
): string | undefined {
  if (!error) return undefined
  return typeof error.failureType === 'string' ? error.failureType : undefined
}

/**
 * Extracts `failureType` from a `test:fail` event's `details.error` payload when present.
 * Called by {@link outcomeFlags}.
 *
 * @param type - `'test:pass'` or `'test:fail'`.
 * @param data - Raw outcome event data.
 * @returns Failure type string or `undefined`.
 * @example extractFailureType('test:fail', event.data)
 */
function extractFailureType(
  type: 'test:pass' | 'test:fail',
  data: Record<string, unknown>,
): string | undefined {
  if (type !== 'test:fail') return undefined
  const details = asRecord(data.details)
  if (!details) return undefined
  return failureTypeOf(asRecord(details.error))
}

/**
 * Extracts optional `skip`, `todo`, and `failureType` flags for a `test:pass` or `test:fail` NDJSON record.
 * Called by {@link formatOutcomeRecord}.
 *
 * @param type - `'test:pass'` or `'test:fail'`.
 * @param data - Raw event payload.
 * @returns Optional flag properties.
 * @example outcomeFlags('test:fail', event.data)
 */
function outcomeFlags(
  type: 'test:pass' | 'test:fail',
  data: Record<string, unknown>,
): Record<string, unknown> {
  const flags: Record<string, unknown> = {}
  if (isActiveFlag(data.skip)) flags.skip = true
  if (isActiveFlag(data.todo)) flags.todo = true
  const failureType = extractFailureType(type, data)
  if (failureType !== undefined) flags.failureType = failureType
  return flags
}

/**
 * Formats a `test:pass` or `test:fail` event into one NDJSON line.
 * Called by {@link formatReporterEvent}.
 *
 * @param type - `'test:pass'` or `'test:fail'`.
 * @param node - Tracked suite/test node.
 * @param data - Raw event payload.
 * @returns Serialized NDJSON line ending with `\n`.
 * @example formatOutcomeRecord('test:pass', node, event.data)
 */
function formatOutcomeRecord(
  type: 'test:pass' | 'test:fail',
  node: TrackedNode,
  data: Record<string, unknown>,
): string {
  return `${JSON.stringify({
    type,
    name: node.name,
    nesting: node.nesting,
    titlePath: node.titlePath,
    isSuite: node.isSuite,
    hasChildren: node.hasChildren,
    file: node.file,
    line: node.line,
    column: node.column,
    ...outcomeFlags(type, data),
  })}\n`
}

/**
 * Formats Node 24's terminal `test:summary` event into the required `test:complete` sentinel line.
 * Called by {@link formatReporterEvent}.
 *
 * @param data - Raw `test:summary` payload.
 * @returns Serialized `test:complete` NDJSON line ending with `\n`.
 * @example formatCompleteRecord(event.data)
 */
function formatCompleteRecord(data: Record<string, unknown>): string {
  const counts = asRecord(data.counts) ?? {}
  const record = {
    type: 'test:complete' as const,
    success: data.success === true,
    counts: {
      tests: numberField(counts, 'tests', 0),
      failed: numberField(counts, 'failed', 0),
      passed: numberField(counts, 'passed', 0),
      cancelled: numberField(counts, 'cancelled', 0),
      skipped: numberField(counts, 'skipped', 0),
      todo: numberField(counts, 'todo', 0),
      topLevel: numberField(counts, 'topLevel', 0),
      suites: numberField(counts, 'suites', 0),
    },
  }
  return `${JSON.stringify(record)}\n`
}

/**
 * Formats a `test:start` event into one NDJSON line.
 * Called by {@link formatReporterEvent}.
 *
 * @param node - Tracked suite/test node.
 * @returns Serialized `test:start` NDJSON line ending with `\n`.
 * @example formatStartRecord(node)
 */
function formatStartRecord(node: TrackedNode): string {
  return `${JSON.stringify({
    type: 'test:start',
    name: node.name,
    nesting: node.nesting,
    titlePath: node.titlePath,
    isSuite: node.isSuite,
    file: node.file,
    line: node.line,
    column: node.column,
  })}\n`
}

const EVENT_HANDLERS: Record<
  string,
  (state: ReporterState, data: Record<string, unknown>) => string | undefined
> = {
  'test:enqueue': (state, data) => {
    upsertNode(state, data)
    return undefined
  },
  'test:complete': (state, data) => {
    upsertNode(state, data)
    return undefined
  },
  'test:start': (state, data) => formatStartRecord(upsertNode(state, data)),
  'test:pass': (state, data) =>
    formatOutcomeRecord('test:pass', upsertNode(state, data), data),
  'test:fail': (state, data) =>
    formatOutcomeRecord('test:fail', upsertNode(state, data), data),
  'test:summary': (_state, data) => formatCompleteRecord(data),
}

/**
 * Processes one Node test-runner event, updating node state and returning any NDJSON line to emit.
 * Called by {@link nodeNativeTestReporter}.
 *
 * @param state - Mutable reporter state.
 * @param event - Raw Node test-runner event.
 * @returns NDJSON line ending with `\n`, or `undefined` when nothing is emitted.
 * @example formatReporterEvent(state, event)
 */
function formatReporterEvent(
  state: ReporterState,
  event: RawNodeTestEvent,
): string | undefined {
  const handler = EVENT_HANDLERS[event.type]
  if (!handler) return undefined
  return handler(state, event.data ?? {})
}

/**
 * Streams Node 24 test-runner events as structured NDJSON lines (`test:start`, `test:pass`, `test:fail`, and terminal `test:complete`) into Codebook's private report file.
 *
 * Why it exists: TAP text parsing is fragile and conflates suite/leaf nesting or stdout output; a dedicated zero-dep `--test-reporter` isolates structured test outcomes and exact `titlePath` arrays into an extension-owned private file.
 * Loaded directly by Node 24 via `--test-reporter=<fileUrl> --test-reporter-destination=<absPath>`.
 *
 * @param source - Async iterable of Node test-runner events.
 * @yields One NDJSON line per emitted test lifecycle or terminal summary event.
 * @example node --test --test-reporter=file:///.../nodeNativeTestReporter.js --test-reporter-destination=/tmp/.../report.ndjson a.test.mjs
 */
async function* nodeNativeTestReporter(
  source: AsyncIterable<RawNodeTestEvent>,
): AsyncGenerator<string, void, undefined> {
  const state: ReporterState = {
    nodes: new Map<number, TrackedNode>(),
    nestingStack: [],
    registry: readCallSiteRegistry(),
  }
  for await (const event of source) {
    const line = formatReporterEvent(state, event)
    if (line !== undefined) yield line
  }
}

export = nodeNativeTestReporter
