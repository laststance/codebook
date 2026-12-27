// Bundled zero-dep `--test-reporter` module for `adapter: "node-native"` (`node --test`).
// Emits structured NDJSON (`test:start`, `test:pass`, `test:fail`, and terminal `test:complete`) into Codebook's private 0700 report destination, recovering original caller `file`/`line`/`column` from `nodeNativeTestBootstrap.ts` when `node:test`'s event file points to the shim.
// Uses `export =` so both `tsc` (`module: Node16`) and `esbuild --format=cjs` emit `module.exports = nodeNativeTestReporter`, which Node 24's `--test-reporter=<fileUrl>` loads directly as an async generator function.
import { fileURLToPath } from 'node:url'

import type { OneBasedColumn, OneBasedLine } from './domainTypes'
import {
  NODE_NATIVE_TEST_CALLSITE_SYMBOL,
  NODE_NATIVE_TEST_TITLE_PATH_LIMIT,
  type NodeNativeCallSite,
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
  line: OneBasedLine | null
  column: OneBasedColumn | null
}

type ReporterState = {
  nodes: Map<number, TrackedNode>
  pendingByTitlePath: Map<string, TrackedNode[]>
  nestingStack: string[]
  ancestorNodes: TrackedNode[]
  registry: NodeNativeCallSiteRegistry | undefined
}

type NodeLookupMode = 'enqueue' | 'reuse' | 'finish'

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

const REQUIRED_REGISTRY_METHODS = [
  'isBootstrapFile',
  'consume',
  'consumeHookFailure',
] as const

/**
 * Checks that a candidate object exposes every required {@link NodeNativeCallSiteRegistry} method.
 * Called by {@link readCallSiteRegistry}.
 *
 * @param candidate - Plain record read from `globalThis[NODE_NATIVE_TEST_CALLSITE_SYMBOL]`.
 * @returns `true` when all registry methods are functions.
 * @example hasCallSiteRegistryMethods(candidate)
 */
function hasCallSiteRegistryMethods(
  candidate: Record<string, unknown>,
): candidate is NodeNativeCallSiteRegistry {
  return REQUIRED_REGISTRY_METHODS.every(
    (method) => typeof candidate[method] === 'function',
  )
}

/**
 * Reads the optional in-process call-site registry installed by `nodeNativeTestBootstrap.ts`.
 * Called once per reporter invocation.
 *
 * @returns The call-site registry, or `undefined` when the bootstrap was not loaded.
 * @example readCallSiteRegistry()
 */
function readCallSiteRegistry(): NodeNativeCallSiteRegistry | undefined {
  const candidate = asRecord(
    Reflect.get(globalThis, NODE_NATIVE_TEST_CALLSITE_SYMBOL),
  )
  return candidate && hasCallSiteRegistryMethods(candidate)
    ? candidate
    : undefined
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
 * Returns `value` when it is a positive integer (1-based source line or column), or `null` otherwise.
 * Called by {@link resolveLocation}.
 *
 * @param value - Raw line or column number from a test event or call-site.
 * @returns Positive integer or `null`.
 * @example positiveIntegerOrNull(0) // => null
 */
function positiveIntegerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null
}

/**
 * Consumes the next recovered caller location from `registry`, preferring top-level hook-failure sites when `isHookFailure` is set.
 * Called by {@link recoverBootstrapCallSite}.
 *
 * @param registry - Active bootstrap call-site registry.
 * @param titlePath - Full title path of the node.
 * @param isHookFailure - `true` for a `test:fail` event carrying `failureType: 'hookFailed'`.
 * @returns Recovered caller location, or `undefined`.
 * @example consumeRecoveredCallSite(registry, ['A', 'B'], false)
 */
function consumeRecoveredCallSite(
  registry: NodeNativeCallSiteRegistry,
  titlePath: readonly string[],
  isHookFailure: boolean,
): NodeNativeCallSite | undefined {
  const hookSite = isHookFailure ? registry.consumeHookFailure() : undefined
  return hookSite ?? registry.consume(titlePath)
}

/**
 * Recovers the original user-code `{ file, line, column }` from the bootstrap registry when `node:test` attributed `rawFile` to the bootstrap shim.
 * Called by {@link resolveLocation}.
 *
 * @param rawFile - Normalized file path reported by `node:test`.
 * @param titlePath - Full title path of the node.
 * @param registry - Optional bootstrap call-site registry.
 * @param isHookFailure - `true` for a `test:fail` event carrying `failureType: 'hookFailed'`.
 * @returns Recovered caller location, or `undefined`.
 * @example recoverBootstrapCallSite(rawFile, ['A', 'B'], registry, false)
 */
function recoverBootstrapCallSite(
  rawFile: string | null,
  titlePath: readonly string[],
  registry: NodeNativeCallSiteRegistry | undefined,
  isHookFailure: boolean,
): NodeNativeCallSite | undefined {
  if (rawFile === null || registry === undefined) return undefined
  return registry.isBootstrapFile(rawFile)
    ? consumeRecoveredCallSite(registry, titlePath, isHookFailure)
    : undefined
}

/**
 * Resolves the best `{ file, line, column }` for a node, substituting the bootstrap's V8 `CallSite` only when `node:test` attributed the registration to the bootstrap shim itself, and normalizing non-positive or non-integer line/column values to `null`.
 * Called by {@link createTrackedNode}.
 *
 * @param data - Raw event payload.
 * @param titlePath - Full title path of the node.
 * @param registry - Optional bootstrap call-site registry.
 * @param isHookFailure - `true` for a `test:fail` event carrying `failureType: 'hookFailed'`.
 * @returns Normalized `{ file, line, column }`.
 * @example resolveLocation(data, ['A', 'B'], registry, false)
 */
function resolveLocation(
  data: Record<string, unknown>,
  titlePath: readonly string[],
  registry: NodeNativeCallSiteRegistry | undefined,
  isHookFailure: boolean,
): {
  file: string | null
  line: OneBasedLine | null
  column: OneBasedColumn | null
} {
  const rawFile = normalizeEventFile(data.file)
  const recovered = recoverBootstrapCallSite(
    rawFile,
    titlePath,
    registry,
    isHookFailure,
  )
  if (recovered !== undefined)
    return {
      file: recovered.file,
      line: positiveIntegerOrNull(recovered.line),
      column: positiveIntegerOrNull(recovered.column),
    }
  return {
    file: rawFile,
    line: positiveIntegerOrNull(data.line),
    column: positiveIntegerOrNull(data.column),
  }
}

/**
 * Checks whether a raw event name (either filesystem path or `file://` URL) points to the bootstrap shim file.
 * Called by {@link resolveTrackedNodeName}.
 *
 * @param rawName - Raw `event.data.name`.
 * @param registry - Optional bootstrap call-site registry.
 * @returns `true` when `rawName` identifies the bootstrap preload.
 * @example isBootstrapEventName('/ext/nodeNativeTestBootstrap.js', registry) // => true
 */
function isBootstrapEventName(
  rawName: string,
  registry: NodeNativeCallSiteRegistry | undefined,
): boolean {
  if (registry === undefined) return false
  if (registry.isBootstrapFile(rawName)) return true
  const normalizedName = normalizeEventFile(rawName)
  return normalizedName !== null && registry.isBootstrapFile(normalizedName)
}

/**
 * Replaces a hook-failure node name equal to the bootstrap file with its recovered caller file so the bootstrap path never leaks into `name` or `titlePath`.
 * Called by {@link createTrackedNode}.
 *
 * @param rawName - Raw `event.data.name`.
 * @param recoveredFile - Resolved `file` path for the node.
 * @param registry - Optional bootstrap call-site registry.
 * @param isHookFailure - `true` for a `test:fail` event carrying `failureType: 'hookFailed'`.
 * @returns Sanitized node name.
 * @example resolveTrackedNodeName('/ext/nodeNativeTestBootstrap.js', '/repo/a.test.mjs', registry, true) // => '/repo/a.test.mjs'
 */
function resolveTrackedNodeName(
  rawName: string,
  recoveredFile: string | null,
  registry: NodeNativeCallSiteRegistry | undefined,
  isHookFailure: boolean,
): string {
  if (!isHookFailure || recoveredFile === null) return rawName
  return isBootstrapEventName(rawName, registry) ? recoveredFile : rawName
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
 * Pushes an id-less node onto the FIFO queue for its serialized `titlePath` so later lifecycle events reuse its recovered `CallSite`.
 * Called by {@link registerTrackedNode}.
 *
 * @param state - Mutable reporter state.
 * @param node - Newly created {@link TrackedNode}.
 * @example pushPendingNode(state, node)
 */
function pushPendingNode(state: ReporterState, node: TrackedNode): void {
  const key = JSON.stringify(node.titlePath)
  const queue = state.pendingByTitlePath.get(key)
  if (queue) queue.push(node)
  else state.pendingByTitlePath.set(key, [node])
}

/**
 * Peeks or shifts the oldest pending id-less node matching `key`, removing emptied queues from the map.
 * Called by {@link findTrackedNode}.
 *
 * @param state - Mutable reporter state.
 * @param key - Serialized `titlePath` key.
 * @param consume - `true` for terminal `test:pass`/`test:fail` events; `false` for `test:start`/`test:complete`.
 * @returns Pending {@link TrackedNode}, or `undefined` when none is queued.
 * @example takePendingNode(state, '["A","B"]', false)
 */
function takePendingNode(
  state: ReporterState,
  key: string,
  consume: boolean,
): TrackedNode | undefined {
  const queue = state.pendingByTitlePath.get(key)
  if (!queue || queue.length === 0) return undefined
  if (!consume) return queue[0]
  const node = queue.shift()
  if (queue.length === 0) state.pendingByTitlePath.delete(key)
  return node
}

/**
 * Marks the immediate parent node as having children via `parentId` when present, falling back to `ancestorNodes[nesting - 1]` when `parentId` is omitted.
 * Called by {@link syncNestingCursor}.
 *
 * @param state - Mutable reporter state.
 * @param parentId - Parent `testId` (or `0` when absent).
 * @param nesting - Zero-based nesting depth of the child node.
 * @example markParentHasChildren(state, 0, 1)
 */
function markParentHasChildren(
  state: ReporterState,
  parentId: number,
  nesting: number,
): void {
  if (parentId > 0) {
    const parent = state.nodes.get(parentId)
    if (parent) parent.hasChildren = true
    return
  }
  if (nesting <= 0) return
  const ancestor = state.ancestorNodes[nesting - 1]
  if (ancestor) ancestor.hasChildren = true
}

/**
 * Updates `nestingStack` and `ancestorNodes` to reflect an active or finished node, marking its parent as having children first.
 * Called by {@link registerTrackedNode} and {@link upsertNode}.
 *
 * @param state - Mutable reporter state.
 * @param node - Current {@link TrackedNode}.
 * @param popped - `true` when the node has finished (`test:pass`/`test:fail`), popping it from the active stack.
 * @example syncNestingCursor(state, node, false)
 */
function syncNestingCursor(
  state: ReporterState,
  node: TrackedNode,
  popped: boolean,
): void {
  markParentHasChildren(state, node.parentId, node.nesting)
  state.nestingStack.length = node.nesting
  state.ancestorNodes.length = node.nesting
  if (popped) return
  state.nestingStack[node.nesting] = node.name
  state.ancestorNodes[node.nesting] = node
}

/**
 * Stores a newly created node by `testId` (or in `pendingByTitlePath` when `testId` is omitted and the node is not already finishing) and synchronizes the active nesting stack.
 * Called by {@link createTrackedNode}.
 *
 * @param state - Mutable reporter state.
 * @param testId - Event `testId` (or `-1`).
 * @param node - Newly created {@link TrackedNode}.
 * @param mode - Event lifecycle lookup mode.
 * @example registerTrackedNode(state, 2, node, 'enqueue')
 */
function registerTrackedNode(
  state: ReporterState,
  testId: number,
  node: TrackedNode,
  mode: NodeLookupMode,
): void {
  if (testId > 0) state.nodes.set(testId, node)
  // On Node 24 releases omitting testId, queue non-terminal nodes so start/complete/outcome reuse the recovered CallSite.
  else if (mode !== 'finish') pushPendingNode(state, node)
  syncNestingCursor(state, node, mode === 'finish')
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
 * Called by {@link upsertNode} when no existing node matches the event.
 *
 * @param state - Mutable reporter state.
 * @param data - Raw event data object.
 * @param testId - Event `testId` (or `-1`).
 * @param isSuite - Whether the node is a suite.
 * @param mode - Event lifecycle lookup mode.
 * @param isHookFailure - `true` for a `test:fail` event carrying `failureType: 'hookFailed'`.
 * @returns Newly registered {@link TrackedNode}.
 * @example createTrackedNode(state, event.data, 2, false, 'enqueue', false)
 */
function createTrackedNode(
  state: ReporterState,
  data: Record<string, unknown>,
  testId: number,
  isSuite: boolean,
  mode: NodeLookupMode,
  isHookFailure: boolean,
): TrackedNode {
  const rawName = stringField(data, 'name', '')
  const nesting = Math.max(0, numberField(data, 'nesting', 0))
  const parentId = numberField(data, 'parentId', 0)
  const initialTitlePath = buildTitlePath(
    state.nodes,
    state.nestingStack,
    rawName,
    parentId,
    nesting,
  )
  const location = resolveLocation(
    data,
    initialTitlePath,
    state.registry,
    isHookFailure,
  )
  const name = resolveTrackedNodeName(
    rawName,
    location.file,
    state.registry,
    isHookFailure,
  )
  const titlePath =
    name === rawName
      ? initialTitlePath
      : [...initialTitlePath.slice(0, -1), name]
  const node: TrackedNode = {
    name,
    parentId,
    nesting,
    isSuite,
    hasChildren: false,
    titlePath,
    ...location,
  }
  registerTrackedNode(state, testId, node, mode)
  return node
}

/**
 * Looks up an already-tracked node by `testId` when positive, or from the FIFO `pendingByTitlePath` map when `testId` is omitted.
 * Called by {@link upsertNode}.
 *
 * @param state - Mutable reporter state.
 * @param data - Raw event data object.
 * @param testId - Event `testId` (or `-1`).
 * @param mode - Event lifecycle lookup mode (`'enqueue'` never reuses a pending id-less node).
 * @returns Existing {@link TrackedNode}, or `undefined`.
 * @example findTrackedNode(state, event.data, -1, 'reuse')
 */
function findTrackedNode(
  state: ReporterState,
  data: Record<string, unknown>,
  testId: number,
  mode: NodeLookupMode,
): TrackedNode | undefined {
  if (testId > 0) return state.nodes.get(testId)
  if (mode === 'enqueue') return undefined
  const rawName = stringField(data, 'name', '')
  const nesting = Math.max(0, numberField(data, 'nesting', 0))
  const parentId = numberField(data, 'parentId', 0)
  const titlePath = buildTitlePath(
    state.nodes,
    state.nestingStack,
    rawName,
    parentId,
    nesting,
  )
  return takePendingNode(state, JSON.stringify(titlePath), mode === 'finish')
}

/**
 * Registers or updates a tracked suite/test node from `test:enqueue`, `test:start`, `test:pass`, `test:fail`, or `test:complete`.
 * Called by {@link formatReporterEvent}.
 *
 * @param state - Mutable reporter state.
 * @param data - Raw event data object.
 * @param mode - Lifecycle mode (`'enqueue'`, `'reuse'`, or `'finish'`).
 * @param isHookFailure - `true` when invoked for a `test:fail` event carrying `failureType: 'hookFailed'`.
 * @returns The tracked node record.
 * @example upsertNode(state, event.data, 'reuse', false)
 */
function upsertNode(
  state: ReporterState,
  data: Record<string, unknown>,
  mode: NodeLookupMode,
  isHookFailure = false,
): TrackedNode {
  const testId = numberField(data, 'testId', -1)
  const isSuite = isSuitePayload(data)
  const existing = findTrackedNode(state, data, testId, mode)
  if (existing) {
    if (isSuite) existing.isSuite = true
    if (testId <= 0) syncNestingCursor(state, existing, mode === 'finish')
    return existing
  }
  return createTrackedNode(state, data, testId, isSuite, mode, isHookFailure)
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
  return typeof error.failureType === 'string' && error.failureType.length > 0
    ? error.failureType
    : undefined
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
    upsertNode(state, data, 'enqueue')
    return undefined
  },
  'test:complete': (state, data) => {
    upsertNode(state, data, 'reuse')
    return undefined
  },
  'test:start': (state, data) =>
    formatStartRecord(upsertNode(state, data, 'reuse')),
  'test:pass': (state, data) =>
    formatOutcomeRecord('test:pass', upsertNode(state, data, 'finish'), data),
  'test:fail': (state, data) => {
    const isHookFailure = extractFailureType('test:fail', data) === 'hookFailed'
    return formatOutcomeRecord(
      'test:fail',
      upsertNode(state, data, 'finish', isHookFailure),
      data,
    )
  },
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
    pendingByTitlePath: new Map<string, TrackedNode[]>(),
    nestingStack: [],
    ancestorNodes: [],
    registry: readCallSiteRegistry(),
  }
  for await (const event of source) {
    const line = formatReporterEvent(state, event)
    if (line !== undefined) yield line
  }
}

export = nodeNativeTestReporter
