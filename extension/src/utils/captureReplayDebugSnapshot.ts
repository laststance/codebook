import * as path from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import { z } from 'zod'

import {
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  REDACTION_MASK,
  REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
  REPLAY_DEBUG_INTERNALS_NOT_RECORDED,
  REPLAY_DEBUG_MAX_DEPTH,
  REPLAY_DEBUG_MAX_FRAMES,
  REPLAY_DEBUG_MAX_SCOPES,
  REPLAY_DEBUG_MAX_VARIABLES,
  REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
  SECRET_SHAPE_SCAN_LIMIT_CHARS,
} from '../constants'
import {
  replayDebugSnapshotSchema,
  type ReplayDebugSnapshot,
} from '../replayDebugSchemas'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'

import { boundedClassNameOf } from './boundedClassNameOf'
import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import {
  cutMaskedTextSafely,
  secretSafeTruncationSuffix,
} from './formatMaskedBoundedText'
import { isEngineInternalVariable } from './isEngineInternalVariable'
import { isInsideFolder } from './isInsideFolder'
import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import { moduleScopePositionOf } from './moduleScopePositionOf'
import { redactSecretText } from './redactSecretText'
import {
  previewShowsCredentialShape,
  redactValuePreview,
} from './redactValuePreview'
import { findSecretSiblingIndexes } from './secretShapes'
import { shouldCaptureReplayScope } from './shouldCaptureReplayScope'
import { stripTerminalControls } from './stripTerminalControls'
import {
  isEnvironmentAliasName,
  withheldVariableValue,
} from './withheldVariableValue'

const scopeResponse = z.object({
  scopes: z.array(
    z.object({
      name: z.string(),
      presentationHint: z.string().optional(),
      expensive: z.boolean().optional(),
      variablesReference: z.number().int().nonnegative(),
    }),
  ),
})
const variableResponse = z.object({
  variables: z.array(
    z.object({
      name: z.string(),
      value: z.string(),
      type: z.string().optional(),
      variablesReference: z.number().int().nonnegative(),
    }),
  ),
})
interface CaptureInput {
  stack: DebugProtocol.StackTraceResponse['body']
  verifiedSource: NonNullable<ReplayDebugSnapshot['frames'][number]['source']>
  /** The top frame's recorded line and column when they differ from the debugger's (a library stop paused in its built file records the library source place). */
  topFrame?: { line: number; column: number }
  /** Translates a caller frame the frozen maps cover to its source name, path, line and column; a frame it leaves `undefined` keeps what the debugger reported. */
  translateFrame?(
    frame: DebugProtocol.StackFrame,
  ): { name: string; path: string; line: number; column: number } | undefined
  request(
    command: 'scopes' | 'variables',
    arguments_: Record<string, number>,
  ): PromiseLike<unknown>
  assertCurrent(): void
  signal?: AbortSignal
  /** The opened workspace folder: a caller frame's recorded path inside it is kept relative to it; any other path is dropped and only the name is kept, so no home or storage path is saved. Absent means no path is kept. */
  workspaceRoot?: string
  /** Masks the values a Vite run learned from its env files in every saved string; absent for a run without such values. */
  maskKnownText?(text: string): string
  /** The stop paused in its module's own top-level code (a module evaluation): the stopped frame's module scope ({@link moduleScopePositionOf}, js-debug's Eval scope of Next's eval-wrapped module) holds the stop's own values, so it is copied like local values, every top-level binding before any is expanded (one imported module object cannot use the whole budget). */
  moduleEvaluation?: boolean
  /** A Bun stop: Bun reports a function's own variables in the same kind of scope as an enclosing function's and the module's, so no variable of the top frame's scopes is copied (each scope is recorded by name as not captured) and one limitation says so; the stop's declared inspections are what the replay keeps. */
  savesNoScopeValues?: true
  limits?: {
    timeoutMs: number
    maxFrames: number
    maxVariables: number
    maxDepth: number
    includeScope?(frameIndex: number, scopeName: string): boolean
    /** Saves every top-level variable of the stopped frame's captured scopes before expanding any of them, so one large object (a page's `this`) cannot use the whole budget before the locals; the chrome-extension debugger asks for it. Accepted limit: top-level values are guaranteed, but the second pass still expands children in adapter order, so a huge first value can use the child budget before later locals' children (children are best effort within the budget). */
    topLevelFirst?: boolean
  }
}

/** A top-level variable saved without its children, waiting for the second pass of a top-level-first capture. */
type PendingExpansion = {
  index: number
  variable: z.infer<typeof variableResponse>['variables'][number]
  scopeHandle: number
  /** Whether a neighbour in its scope names it secret ({@link findSecretSiblingIndexes}), so its children are never read. */
  isMaskedSibling: boolean
}

/**
 * Says whether a frame's reported name is a place rather than a bare file name: an absolute path of either host, a URL or a drive path.
 *
 * Called by {@link recordedLocationOf}.
 *
 * @param name - The name the debugger reported.
 * @returns `true` for `/home/me/x.js`, `C:\\Users\\me\\x.js`, `file:///Users/me/x.js` and `http://localhost/x.js`; `false` for `x.js` and `src/x.js`.
 * @example namesALocationOutsideTheWorkspace('file:///Users/me/x.js') // => true
 */
function namesALocationOutsideTheWorkspace(name: string): boolean {
  return (
    path.isAbsolute(name) ||
    path.win32.isAbsolute(name) ||
    // A scheme (`file:`, `http:`, `webpack:`) or a drive letter (`C:`).
    /^[a-z][a-z0-9+.-]*:/i.test(name)
  )
}

/**
 * Cuts a place down to its last segment, without a URL's query or fragment.
 *
 * Called by {@link recordedLocationOf}.
 *
 * @param name - A name {@link namesALocationOutsideTheWorkspace} accepted.
 * @returns The last non-empty segment, split at `/` and `\\`; only a URL loses its `?` query and `#` fragment first, since a file path may hold `?` or `#` in a folder name.
 * @example
 * lastSegmentOf('C:\\Users\\me\\x.js') // => 'x.js'
 * lastSegmentOf('/home/me/c#/x.js') // => 'x.js'
 * lastSegmentOf('http://localhost/x.js?v=2') // => 'x.js'
 */
function lastSegmentOf(name: string): string {
  // A URL scheme has two characters or more; a one-letter `C:` is a drive path.
  const isUrl = /^[a-z][a-z0-9+.-]+:/i.test(name)
  const withoutQuery = isUrl ? (name.split(/[?#]/, 1)[0] ?? name) : name
  const segments = withoutQuery.split(/[/\\]/).filter(Boolean)
  return segments.at(-1) ?? name
}

/**
 * Keeps the source name and path a live debugger reported for one stack frame, for the replay Call Stack of frames whose executed text was not verified.
 *
 * Called by {@link captureReplayDebugSnapshot} for every frame below the top one.
 *
 * @param source - The DAP source of the frame, absent when the debugger gave none.
 * @param shorten - The capture's masking and length cut applied to each text.
 * @param workspaceRoot - The opened workspace folder; a path outside it (or any path without it) is not kept.
 * @returns `{ recordedLocation }` with the name (and a workspace-relative path when the source lies inside the workspace), or an empty object when the frame had no named source.
 * @example
 * recordedLocationOf({ name: 'app.ts', path: '/repo/src/app.ts' }, (text) => text, '/repo') // => { recordedLocation: { name: 'app.ts', path: 'src/app.ts' } }
 * recordedLocationOf({ name: 'x.js', path: '/Users/me/x.js' }, (text) => text, '/repo') // => { recordedLocation: { name: 'x.js' } }
 * recordedLocationOf(undefined, (text) => text) // => {}
 */
function recordedLocationOf(
  source: DebugProtocol.Source | undefined,
  shorten: (value: string) => string,
  workspaceRoot?: string,
): Pick<ReplayDebugSnapshot['frames'][number], 'recordedLocation'> {
  // A name that is itself an absolute path, a URL or a drive path (any host's) would carry the home folder or an address, so only its last segment is kept.
  const reportedName = source?.name ?? source?.path
  const name =
    reportedName && namesALocationOutsideTheWorkspace(reportedName)
      ? lastSegmentOf(reportedName)
      : reportedName
  // A frame without any reported name or path has no location to keep
  if (!source || !name) return {}
  // Only a path inside the workspace is kept, relative to it; home, storage and URL paths are dropped.
  const keptPath =
    workspaceRoot !== undefined &&
    source.path !== undefined &&
    // A relative or URL-like path would resolve against the host's working folder, so only an absolute one is compared.
    path.isAbsolute(source.path) &&
    isInsideFolder(workspaceRoot, source.path)
      ? path.relative(workspaceRoot, source.path).split(path.sep).join('/')
      : undefined
  return {
    recordedLocation: {
      name: shorten(name),
      ...(keptPath !== undefined && { path: shorten(keptPath) }),
    },
  }
}

/**
 * Decides the saved preview of a variable the capture reads normally: its class name when the preview is too long to scan or shows a credential on a parent, else the preview with its secret members and credential shapes masked.
 *
 * Called by the capture's `saveVariable` for every variable that is not withheld.
 *
 * @param variable - The adapter's variable.
 * @returns The text to shorten and save. A raw value longer than {@link SECRET_SHAPE_SCAN_LIMIT_CHARS} fails closed as its class name and is never scanned, so a huge hostile value cannot stall the capture.
 * @example
 * previewValueOf({ name: 'cart', value: "{id: 7, theme: 'dark'}", variablesReference: 3 }) // => "{id: 7, theme: 'dark'}"
 * previewValueOf({ name: 'html', value: `'${'x'.repeat(20_000)}'`, type: 'string', variablesReference: 0 }) // => 'string'
 */
function previewValueOf(variable: {
  value: string
  type?: string | undefined
  variablesReference: number
}): string {
  // The scanners read the value whole; a longer one is not read at all.
  if (variable.value.length > SECRET_SHAPE_SCAN_LIMIT_CHARS)
    return boundedClassNameOf(variable)
  return variable.variablesReference > 0 &&
    previewShowsCredentialShape(variable.value)
    ? boundedClassNameOf(variable)
    : redactValuePreview(variable.value)
}

/**
 * Chooses the line and column a stack frame is recorded at: the debugger's own, except a library stop's top frame (the caller's override) and a caller frame the caller's maps translate to the library source.
 *
 * Called by {@link captureReplayDebugSnapshot} for every frame.
 * @param index - The frame's place in the stack; 0 is the stopped frame.
 * @param frame - The debugger's frame.
 * @param input - The capture input with the optional `topFrame` and `translateFrame`.
 * @returns The place to record, and the translation when the frame was translated.
 * @example recordedPlaceOfFrame(0, { id: 1, name: 'f', line: 9, column: 1 }, { ...input, topFrame: { line: 3, column: 3 } }) // => { place: { line: 3, column: 3 } }
 */
function recordedPlaceOfFrame(
  index: number,
  frame: DebugProtocol.StackFrame,
  input: Pick<CaptureInput, 'topFrame' | 'translateFrame'>,
): {
  place: { line: number; column: number }
  translated?: ReturnType<NonNullable<CaptureInput['translateFrame']>>
} {
  if (index === 0) return { place: input.topFrame ?? frame }
  const translated = input.translateFrame?.(frame)
  return { place: translated ?? frame, translated }
}

/**
 * Builds the saved frame of one stack frame before its scopes are read: its name and place, and for the stopped frame the verified source, for a caller frame the location the debugger (or the caller's maps) named.
 *
 * Called by {@link captureReplayDebugSnapshot} for every frame.
 * @param index - The frame's place in the stack; 0 is the stopped frame.
 * @param frame - The debugger's frame.
 * @param input - The capture input.
 * @param shorten - The capture's masking and length cut applied to each text.
 * @returns The frame with empty scopes.
 * @example savedFrameHeaderOf(1, { id: 2, name: 'caller', line: 4, column: 1 }, input, (text) => text) // => { name: 'caller', line: 4, column: 1, scopes: [], sourceUnavailable: '…' }
 */
function savedFrameHeaderOf(
  index: number,
  frame: DebugProtocol.StackFrame,
  input: CaptureInput,
  shorten: (value: string) => string,
): ReplayDebugSnapshot['frames'][number] {
  const { place, translated } = recordedPlaceOfFrame(index, frame, input)
  const header = {
    name: shorten(frame.name),
    line: Math.max(1, place.line),
    column: Math.max(1, place.column),
    scopes: [],
  }
  if (index === 0) return { ...header, source: input.verifiedSource }
  return {
    ...header,
    sourceUnavailable: 'Executed source was not verified for this frame.',
    ...(translated
      ? {
          recordedLocation: {
            name: shorten(translated.name),
            path: shorten(translated.path),
          },
        }
      : // The location the debugger itself reported is kept so the replay Call Stack can name the file; nothing is invented when the debugger gave none.
        recordedLocationOf(frame.source, shorten, input.workspaceRoot)),
  }
}

/**
 * Says whether a capture saves every top-level value of the stopped frame before expanding any; called by {@link captureReplayDebugSnapshot}.
 * @param input - The capture's input: a caller's `topLevelFirst` limit, or a module evaluation, whose module scope holds whole imported module objects.
 * @returns `true` when either asks for it.
 * @example isTopLevelFirstCapture({ ...input, moduleEvaluation: true }) // => true
 */
function isTopLevelFirstCapture(input: CaptureInput): boolean {
  return Boolean(input.limits?.topLevelFirst || input.moduleEvaluation)
}

/**
 * Finds a frame's module scope to copy: only the stopped frame of a module evaluation has one ({@link moduleScopePositionOf}); called by {@link captureReplayDebugSnapshot} for each frame.
 * @param frameIndex - The recorded stack-frame position.
 * @param isModuleEvaluation - Whether the stop paused in its module's own top-level code.
 * @param scopes - The frame's scopes as the adapter answered them.
 * @returns The scope's position, or `undefined` for every other frame and pause.
 * @example ownModuleScopePositionOf(0, true, [{}, { presentationHint: 'arguments' }]) // => 0
 */
function ownModuleScopePositionOf(
  frameIndex: number,
  isModuleEvaluation: boolean | undefined,
  scopes: Parameters<typeof moduleScopePositionOf>[0],
): number | undefined {
  return frameIndex === 0 && isModuleEvaluation
    ? moduleScopePositionOf(scopes)
    : undefined
}

/**
 * Says whether the capture copies no scope value of a frame; called by {@link captureReplayDebugSnapshot} for every scope.
 * @param frameIndex - The recorded stack-frame position.
 * @param input - The capture input.
 * @returns `true` for the top frame of a Bun stop, `false` for every other frame and every other runtime.
 * @example savesNoValuesOf(0, { savesNoScopeValues: true }) // => true
 */
function savesNoValuesOf(
  frameIndex: number,
  input: Pick<CaptureInput, 'savesNoScopeValues'>,
): boolean {
  return frameIndex === 0 && input.savesNoScopeValues === true
}

/**
 * Builds the text shortener for one snapshot capture: strips terminal controls, masks credentials and known run secrets, and bounds the result to {@link REPLAY_DEBUG_TEXT_LIMIT_CHARS} without splitting `[masked]` or re-introducing a masked short argument via the truncation suffix.
 *
 * Called by {@link captureReplayDebugSnapshot}.
 *
 * @param maskKnownText - Optional run-scoped masker for known secrets or CLI arguments.
 * @returns Shortener that strips controls, masks secrets, and cuts safely to the saved text limit.
 * @example
 * createSnapshotTextShortener()('plain') // => 'plain'
 */
function createSnapshotTextShortener(
  maskKnownText?: (text: string) => string,
): (value: string) => string {
  if (!maskKnownText) {
    return (value: string): string =>
      cutToSavedTextLimit(redactSecretText(stripTerminalControls(value)))
  }
  return (value: string): string => {
    const plain = stripTerminalControls(value)
    // Redact credential shapes before known-text masking so 1-char CLI args never split `Bearer ` or query keys, then run known-text masking before truncation so secrets straddling 4,096 chars leave no fragment.
    const masked = redactSecretText(maskKnownText(redactSecretText(plain)))
    if (masked.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS) return masked
    const suffix = secretSafeTruncationSuffix(maskKnownText)
    return cutMaskedTextSafely(
      masked,
      REPLAY_DEBUG_TEXT_LIMIT_CHARS,
      suffix,
      maskKnownText,
    )
  }
}

/**
 * Prepares a captured variable's value before {@link maskSavedDebugSnapshot} classifies raw variable names and types: withheld entries keep their raw mask or class name, values within the saved text limit stay uncorrupted by `maskKnownText` until post-classification masking, and values longer than {@link REPLAY_DEBUG_TEXT_LIMIT_CHARS} run `shorten` ahead of truncation so a known secret straddling the 4,096-character boundary leaves no partial fragment.
 *
 * Called by {@link captureReplayDebugSnapshot}'s `saveVariable`.
 *
 * @param plainVariable - The adapter variable with terminal controls already stripped from `value`.
 * @param withheld - The withheld mask or class name, or `undefined` when saved normally.
 * @param shorten - Known-text masking and secret-safe truncation helper.
 * @returns The pre-classification value stored in `snapshot.variables`.
 * @example
 * preMaskVariableValue({ value: "'ok'", variablesReference: 0 }, undefined, (text) => text) // => "'ok'"
 */
function preMaskVariableValue(
  plainVariable: {
    value: string
    type?: string | undefined
    variablesReference: number
  },
  withheld: string | undefined,
  shorten: (value: string) => string,
): string {
  if (withheld === REDACTION_MASK) return withheld
  if (withheld !== undefined) return stripTerminalControls(withheld)
  const preview = redactSecretText(previewValueOf(plainVariable))
  return preview.length <= REPLAY_DEBUG_TEXT_LIMIT_CHARS
    ? preview
    : shorten(preview)
}

/**
 * Shapes one captured scope entry without leaking internal capture fields into the strict snapshot schema.
 *
 * Called by {@link captureReplayDebugSnapshot}.
 *
 * @param name - Shortened scope label.
 * @param captured - Captured variable indices and optional unavailability reason.
 * @returns Schema-valid scope record.
 * @example
 * savedScopeOf('Local', { variables: [0] }) // => { name: 'Local', variables: [0] }
 */
function savedScopeOf(
  name: string,
  captured: { variables: number[]; unavailable?: string },
): ReplayDebugSnapshot['frames'][number]['scopes'][number] {
  return {
    name,
    variables: captured.variables,
    ...(captured.unavailable !== undefined && {
      unavailable: captured.unavailable,
    }),
  }
}

/**
 * Applies known-text masking, secret redaction, and secret-safe length bounds to every saved variable field after {@link maskSavedDebugSnapshot} finishes classifying raw variable names and types.
 *
 * Why it exists: running `maskKnownText` on variable names or types before {@link maskSavedDebugSnapshot} corrupts names like `AWS_ACCOUNT_ID` or `accessToken` when a run passes short CLI arguments (`_`, `A`, `E`, `tok`). Called by {@link captureReplayDebugSnapshot}.
 *
 * @param snapshot - Snapshot already classified and redacted by {@link maskSavedDebugSnapshot}.
 * @param shorten - Known-text masking and secret-safe truncation helper.
 * @returns Snapshot copy with masked, length-bounded variable fields.
 * @example
 * maskSnapshotVariables(snapshot, (text) => text) // => snapshot with shortened variables
 */
function maskSnapshotVariables(
  snapshot: ReplayDebugSnapshot,
  shorten: (value: string) => string,
): ReplayDebugSnapshot {
  return {
    ...snapshot,
    variables: snapshot.variables.map((variable) => ({
      ...variable,
      name: shorten(variable.name),
      value:
        variable.value === REDACTION_MASK
          ? REDACTION_MASK
          : shorten(variable.value),
      ...(variable.type === undefined ? {} : { type: shorten(variable.type) }),
      ...(variable.unavailable === undefined
        ? {}
        : { unavailable: shorten(variable.unavailable) }),
    })),
  }
}

/** Called at a verified live pause to persist bounded values, never live DAP handles; stale pauses abort the whole capture. Only the stopped frame's local scopes are copied ({@link shouldCaptureReplayScope}), and a module evaluation's own module scope ({@link moduleScopePositionOf}). @example await captureReplayDebugSnapshot({ stack, verifiedSource, request, assertCurrent }) */
export async function captureReplayDebugSnapshot(
  input: CaptureInput,
): Promise<ReplayDebugSnapshot> {
  const snapshot: ReplayDebugSnapshot = {
    version: 1,
    frames: [],
    variables: [],
    limitations: [],
  }
  const timeoutMs = Math.min(
    input.limits?.timeoutMs ?? REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
    REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
  )
  const maxFrames = Math.min(
    input.limits?.maxFrames ?? REPLAY_DEBUG_MAX_FRAMES,
    REPLAY_DEBUG_MAX_FRAMES,
  )
  const maxVariables = Math.min(
    input.limits?.maxVariables ?? REPLAY_DEBUG_MAX_VARIABLES,
    REPLAY_DEBUG_MAX_VARIABLES,
  )
  const maxDepth = Math.min(
    input.limits?.maxDepth ?? REPLAY_DEBUG_MAX_DEPTH,
    REPLAY_DEBUG_MAX_DEPTH,
  )
  // Every stop copies only its own local values (a module evaluation's own module scope included); a caller filter can only narrow that policy, never widen it.
  const includeScope = (
    frameIndex: number,
    scopeName: string,
    presentationHint: string | undefined,
    isOwnFunctionOrModuleScope: boolean,
  ) =>
    // A Bun top frame copies no scope value, whatever the scope's label or position.
    !savesNoValuesOf(frameIndex, input) &&
    (isOwnFunctionOrModuleScope ||
      shouldCaptureReplayScope(frameIndex, scopeName, presentationHint)) &&
    (input.limits?.includeScope?.(frameIndex, scopeName) ?? true)
  const isTopLevelFirst = isTopLevelFirstCapture(input)
  const deadline = performance.now() + timeoutMs
  // Masks secrets before the cut, for every field: a secret straddling the cut would otherwise leave a fragment shorter than any pattern's minimum.
  // Terminal controls go first: js-debug colors a DOM node's preview with ANSI SGR codes (`\u001b[34m<button …`), which are display noise in a saved value and would otherwise split a secret pattern.
  const shorten = createSnapshotTextShortener(input.maskKnownText)
  const read = async (
    command: 'scopes' | 'variables',
    arguments_: Record<string, number>,
  ) => {
    input.assertCurrent()
    input.signal?.throwIfAborted()
    const remaining = deadline - performance.now()
    if (remaining <= 0)
      throw new Error('Historical debugger capture time limit reached.')
    const result = await awaitResponse(
      input.request(command, arguments_),
      `historical ${command}`,
      input.signal,
      remaining,
    )
    input.assertCurrent()
    input.signal?.throwIfAborted()
    return result
  }
  const unavailable = (error: unknown) => {
    // A target resume/cancellation is not a partial snapshot of the old pause.
    input.assertCurrent()
    input.signal?.throwIfAborted()
    return shorten(error instanceof Error ? error.message : String(error))
  }
  const captureVariables = async (
    handle: number,
    depth: number,
    ancestors: Set<number>,
    parentName?: string,
  ): Promise<{
    variables: number[]
    rawNames: string[]
    unavailable?: string
  }> => {
    if (handle === 0) return { variables: [], rawNames: [] }
    if (ancestors.has(handle))
      return {
        variables: [],
        rawNames: [],
        unavailable: 'Cyclic debugger reference was not expanded.',
      }
    if (depth >= maxDepth)
      return {
        variables: [],
        rawNames: [],
        unavailable: 'Historical variable depth limit reached.',
      }
    if (snapshot.variables.length >= maxVariables)
      return {
        variables: [],
        rawNames: [],
        unavailable: 'Historical variable count limit reached.',
      }
    try {
      const response = variableResponse.parse(
        await read('variables', {
          variablesReference: handle,
          start: 0,
          count: maxVariables + 1,
        }),
      )
      const variables: number[] = [],
        rawNames: string[] = [],
        nextAncestors = new Set(ancestors).add(handle)
      // A member a neighbour names secret (`value` beside a secret `name`, the element after `Cookie`) is masked, and its children are never read.
      const maskedSiblings = findSecretSiblingIndexes(response.variables)
      for (const [position, variable] of response.variables.entries()) {
        if (snapshot.variables.length >= maxVariables)
          return {
            variables,
            rawNames,
            unavailable: 'Historical variable count limit reached.',
          }
        const isMaskedSibling = maskedSiblings.has(position)
        const index = saveVariable(variable, parentName, isMaskedSibling)
        variables.push(index)
        rawNames.push(variable.name)
        await expandVariable(index, variable, depth + 1, nextAncestors, {
          parentName,
          isMaskedSibling,
        })
      }
      return { variables, rawNames }
    } catch (error) {
      return { variables: [], rawNames: [], unavailable: unavailable(error) }
    }
  }
  /** Saves one adapter variable without its children and returns its index; raw variable names and types stay unmasked by `maskKnownText` until after {@link maskSavedDebugSnapshot}. */
  const saveVariable = (
    variable: PendingExpansion['variable'],
    parentName: string | undefined,
    isMaskedSibling: boolean,
  ): number => {
    // Redaction contract: a secret-named variable, or one a neighbour names secret, keeps its name and type but reads [masked]; a cookie or header store, a socket, a response and process.env keep their class name; their subtree is neither read nor saved. A parent whose preview shows a credential shape keeps only its class name; any other value is masked where a secret-named member shows in its preview or where it looks like a credential. Masking comes before shortening.
    const plainVariable = {
      ...variable,
      value: stripTerminalControls(variable.value),
    }
    const withheld = withheldVariableValue(
      plainVariable,
      parentName,
      isMaskedSibling,
    )
    snapshot.variables.push({
      name: stripTerminalControls(variable.name),
      value: preMaskVariableValue(plainVariable, withheld, shorten),
      type: variable.type && stripTerminalControls(variable.type),
      children: [],
    })
    return snapshot.variables.length - 1
  }
  /** Reads a saved variable's children into it; the subtree of a variable the capture withholds, or of an engine internal ({@link isEngineInternalVariable}), is never read. */
  const expandVariable = async (
    index: number,
    variable: PendingExpansion['variable'],
    depth: number,
    ancestors: Set<number>,
    context: { parentName: string | undefined; isMaskedSibling: boolean },
  ): Promise<void> => {
    const plainVariable = {
      ...variable,
      value: stripTerminalControls(variable.value),
    }
    if (
      withheldVariableValue(
        plainVariable,
        context.parentName,
        context.isMaskedSibling,
      ) !== undefined
    )
      return
    // A function's members and a prototype chain are engine internals: no request reads them, and an entry that had children says they are not recorded.
    if (isEngineInternalVariable(variable)) {
      if (variable.variablesReference > 0)
        snapshot.variables[index]!.unavailable =
          REPLAY_DEBUG_INTERNALS_NOT_RECORDED
      return
    }
    const firstChildIndex = snapshot.variables.length
    const nested = await captureVariables(
      variable.variablesReference,
      depth,
      ancestors,
      variable.name,
    )
    const saved = snapshot.variables[index]!
    // A variable named env whose members are environment variable names is an alias of process.env: classify against raw unmasked child names so short CLI args never hide SCREAMING_SNAKE_CASE keys, then drop the read members.
    const asEnvironment = isEnvironmentAliasName(variable.name)
      ? withheldVariableValue(
          plainVariable,
          context.parentName,
          context.isMaskedSibling,
          nested.rawNames,
        )
      : undefined
    if (asEnvironment !== undefined) {
      snapshot.variables.length = firstChildIndex
      saved.value = stripTerminalControls(asEnvironment)
      saved.children = []
      saved.unavailable = undefined
      return
    }
    saved.children = nested.variables
    saved.unavailable = nested.unavailable
  }
  /** Saves one scope's own variables without their children, for the first pass of a top-level-first capture. */
  const captureScopeShallow = async (
    handle: number,
  ): Promise<{
    variables: number[]
    pending: PendingExpansion[]
    unavailable?: string
  }> => {
    const variables: number[] = [],
      pending: PendingExpansion[] = []
    // As captureVariables: a scope without a handle is empty, and a spent budget sends no request.
    if (handle === 0) return { variables, pending }
    if (snapshot.variables.length >= maxVariables)
      return {
        variables,
        pending,
        unavailable: 'Historical variable count limit reached.',
      }
    try {
      const response = variableResponse.parse(
        await read('variables', {
          variablesReference: handle,
          start: 0,
          count: maxVariables + 1,
        }),
      )
      const maskedSiblings = findSecretSiblingIndexes(response.variables)
      for (const [position, variable] of response.variables.entries()) {
        if (snapshot.variables.length >= maxVariables)
          return {
            variables,
            pending,
            unavailable: 'Historical variable count limit reached.',
          }
        const isMaskedSibling = maskedSiblings.has(position)
        const index = saveVariable(variable, undefined, isMaskedSibling)
        variables.push(index)
        pending.push({
          index,
          variable,
          scopeHandle: handle,
          isMaskedSibling,
        })
      }
      return { variables, pending }
    } catch (error) {
      return { variables, pending, unavailable: unavailable(error) }
    }
  }
  if (input.savesNoScopeValues === true)
    snapshot.limitations.push(BUN_SCOPES_NOT_SAVED_LIMITATION)
  if (
    (input.stack.totalFrames ?? input.stack.stackFrames.length) >
    Math.min(input.stack.stackFrames.length, maxFrames)
  )
    snapshot.limitations.push('Call stack is truncated.')
  for (const [index, frame] of input.stack.stackFrames
    .slice(0, maxFrames)
    .entries()) {
    const saved = savedFrameHeaderOf(index, frame, input, shorten)
    snapshot.frames.push(saved)
    try {
      const response = scopeResponse.parse(
        await read('scopes', { frameId: frame.id }),
      )
      if (response.scopes.length > REPLAY_DEBUG_MAX_SCOPES)
        saved.unavailable = 'Historical scope count limit reached.'
      const pending: PendingExpansion[] = []
      const ownModuleScope = ownModuleScopePositionOf(
        index,
        input.moduleEvaluation,
        response.scopes,
      )
      for (const [position, scope] of response.scopes
        .slice(0, REPLAY_DEBUG_MAX_SCOPES)
        .entries()) {
        if (
          !includeScope(
            index,
            scope.name,
            scope.presentationHint,
            position === ownModuleScope,
          )
        ) {
          saved.scopes.push({
            name: shorten(scope.name),
            variables: [],
            unavailable: REPLAY_SCOPE_NOT_CAPTURED_TEXT,
          })
          continue
        }
        if (isTopLevelFirst) {
          const shallow = await captureScopeShallow(scope.variablesReference)
          pending.push(...shallow.pending)
          saved.scopes.push(savedScopeOf(shorten(scope.name), shallow))
          continue
        }
        const captured = await captureVariables(
          scope.variablesReference,
          0,
          new Set(),
        )
        saved.scopes.push(savedScopeOf(shorten(scope.name), captured))
      }
      // Every top-level value is kept before any is expanded; the expansions share what the budget leaves.
      for (const entry of pending)
        await expandVariable(
          entry.index,
          entry.variable,
          1,
          new Set([entry.scopeHandle]),
          { parentName: undefined, isMaskedSibling: entry.isMaskedSibling },
        )
    } catch (error) {
      saved.unavailable = unavailable(error)
    }
  }
  input.assertCurrent()
  input.signal?.throwIfAborted()
  // The saved-history rule runs over raw variable names and types first, then known-text masking bounds every variable field so short CLI args never break secret-name or env-alias classification.
  return replayDebugSnapshotSchema.parse(
    maskSnapshotVariables(maskSavedDebugSnapshot(snapshot), shorten),
  )
}
