import { pathToFileURL } from 'node:url'

import type { OneBasedColumn, OneBasedLine, StopIndex } from '../domainTypes'
import type { Cdp } from '../runtimeSupport/cdp'

import { canonicalFsPath } from './canonicalFsPath'
import { untilAborted } from './untilAborted'

/** Minimal CDP surface the Bun script entry gate requires, narrowing {@link Cdp} so unit tests can inject fakes. */
export type BunScriptGateCdp = Pick<
  Cdp,
  'requestQuietly' | 'subscribe' | 'on' | 'close'
> & { readonly closed?: boolean }

/** One verified declared stop location read from `OwnedRepositoryBreakpoint.boundPlace()` right after arming at the Bun script entry gate. */
type PromotedGateStopPlace = {
  declaredStopIndex: StopIndex
  file: string
  line: OneBasedLine
  column?: OneBasedColumn
  declaredColumn?: OneBasedColumn
}

/** Whether a positively owned Bun script entry-gate pause stands on zero, one, or multiple verified declared stops. */
type GateDeclaredStopMatch =
  | { kind: 'none' }
  | { kind: 'unique'; declaredStopIndex: StopIndex }
  | { kind: 'ambiguous' }

/**
 * Deduplicates canonical `file://` URLs for the temporary Bun script entry-gate breakpoints (`[entry, ...stopFiles]`) while preserving order.
 * Called by `VscodeNodeServerDebugger.prepareBunScriptGate` before installing `0:0` gate breakpoints.
 *
 * @param entryFile - Canonical real path of the script entry file.
 * @param stopFiles - Canonical real paths of every declared stop file.
 * @returns Unique `file://` URLs in declaration order.
 * @example
 * ```ts
 * bunScriptGateUrls('/repo/run.ts', ['/repo/run.ts', '/repo/helper.ts'])
 * // => ['file:///repo/run.ts', 'file:///repo/helper.ts']
 * ```
 */
export function bunScriptGateUrls(
  entryFile: string,
  stopFiles: readonly string[],
): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const file of [entryFile, ...stopFiles]) {
    const url = pathToFileURL(file).href
    if (seen.has(url)) continue
    seen.add(url)
    urls.push(url)
  }
  return urls
}

/**
 * Removes every temporary Bun script entry-gate breakpoint sequentially and requires acknowledgement for each ID before ordinary DAP arming begins.
 * Called by `VscodeNodeServerDebugger.prepareBunScriptGate` right after the gate pause arrives (and on partial-install rollback).
 *
 * @param cdp - Bound session's CDP proxy connection.
 * @param breakpointIds - CDP breakpoint IDs previously returned by {@link installBunScriptGateBreakpoints}.
 * @param signal - Preparation cancellation and attach deadline.
 * @throws When cancellation aborts the removal or any `Debugger.removeBreakpoint` request fails or times out.
 * @example
 * ```ts
 * await removeBunScriptGateBreakpoints(cdp, ['bp-1', 'bp-2'], signal)
 * ```
 */
export async function removeBunScriptGateBreakpoints(
  cdp: BunScriptGateCdp,
  breakpointIds: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  for (const breakpointId of breakpointIds) {
    signal.throwIfAborted()
    await untilAborted(
      cdp.requestQuietly('Debugger.removeBreakpoint', { breakpointId }),
      signal,
    )
  }
}

/**
 * Installs temporary CDP `0:0` gate breakpoints on each deduplicated script URL sequentially so partial failures track every acquired breakpoint ID.
 * If an installation fails while still live, cleans up previously acquired IDs before rethrowing; if aborted, closes CDP immediately without hanging.
 * Called by `VscodeNodeServerDebugger.prepareBunScriptGate` before releasing the pre-entry hold.
 *
 * @param cdp - Bound session's CDP proxy connection.
 * @param urls - Deduplicated `file://` URLs from {@link bunScriptGateUrls}.
 * @param signal - Preparation cancellation and attach deadline.
 * @returns Acquired CDP `breakpointId`s in installation order.
 * @throws When aborted, when `Debugger.setBreakpointByUrl` fails, or when the adapter returns an empty breakpoint ID.
 * @example
 * ```ts
 * const ids = await installBunScriptGateBreakpoints(cdp, ['file:///repo/run.ts'], signal)
 * ```
 */
export async function installBunScriptGateBreakpoints(
  cdp: BunScriptGateCdp,
  urls: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  const installed: string[] = []
  try {
    for (const url of urls) {
      signal.throwIfAborted()
      const answer = await untilAborted(
        cdp.requestQuietly('Debugger.setBreakpointByUrl', {
          url,
          lineNumber: 0,
          columnNumber: 0,
        }),
        signal,
      )
      const breakpointId = answer?.breakpointId
      if (typeof breakpointId !== 'string' || !breakpointId)
        throw new Error(
          'The Bun debugger returned no breakpoint identifier for the temporary entry gate.',
        )
      installed.push(breakpointId)
    }
    return installed
  } catch (error) {
    // On cancellation close CDP immediately so teardown never waits on an unresponsive adapter.
    if (signal.aborted) {
      cdp.close()
      throw error
    }
    if (installed.length > 0)
      await removeBunScriptGateBreakpoints(cdp, installed, signal).catch(
        () => undefined,
      )
    throw error
  }
}

/**
 * Positively checks whether a CDP `Debugger.paused` event's `hitBreakpoints` belong exclusively to Codebook's temporary entry-gate breakpoints.
 * Rejects empty arrays (exceptions, `debugger` statements, learner pauses) and mixed arrays (where a non-gate breakpoint also fired).
 * Called by `VscodeNodeServerDebugger.prepareBunScriptGate` before authorizing gate promotion or continuation.
 *
 * @param hitBreakpoints - `Debugger.paused` `hitBreakpoints` array from Bun via `js-debug`'s CDP proxy.
 * @param installedGateIds - Set of CDP breakpoint IDs installed by {@link installBunScriptGateBreakpoints}.
 * @returns `true` only when `hitBreakpoints` is non-empty and every entry is in `installedGateIds`.
 * @example
 * ```ts
 * isPositiveBunScriptGateHit(['1:0:0:file:///repo/run.ts'], new Set(['1:0:0:file:///repo/run.ts'])) // => true
 * isPositiveBunScriptGateHit([], new Set(['1:0:0:file:///repo/run.ts']))                            // => false
 * ```
 */
export function isPositiveBunScriptGateHit(
  hitBreakpoints: readonly string[] | undefined,
  installedGateIds: ReadonlySet<string>,
): boolean {
  if (!Array.isArray(hitBreakpoints) || hitBreakpoints.length === 0)
    return false
  return hitBreakpoints.every((id) => installedGateIds.has(id))
}

/** Classifies how a gate pause column matches one same-file, same-line verified declared stop. */
function classifyPromotedColumn(
  frameColumn: number,
  place: PromotedGateStopPlace,
): 'match' | 'none' | 'ambiguous' {
  if (place.column !== undefined)
    return frameColumn === place.column ? 'match' : 'none'
  // Adapter omitted verified column: match line-start stops or exact declared column, continue past strictly earlier columns, and fail closed otherwise.
  if (
    place.declaredColumn === undefined ||
    place.declaredColumn === 1 ||
    frameColumn === place.declaredColumn
  )
    return 'match'
  if (place.declaredColumn > 1 && frameColumn < place.declaredColumn)
    return 'none'
  return 'ambiguous'
}

/**
 * Matches a positively owned Bun script entry-gate pause's top frame against freshly verified declared stops (`OwnedRepositoryBreakpoint.boundPlace()`).
 * Distinguishes no match (safe to continue), a unique match (promote to that declared stop), and multiple matches on the same place (fail closed, keep held).
 * Called by `VscodeNodeServerDebugger.releaseBunScriptGate` after `armStops()` verified every declared stop.
 *
 * @param frame - Paused top stack frame from DAP `stackTrace`.
 * @param verifiedPlaces - Verified declared stop places (file, line, optional column).
 * @returns Discriminated match outcome (`none`, `unique`, or `ambiguous`).
 * @example
 * ```ts
 * matchPromotedGateDeclaredStop(
 *   { source: { path: '/repo/run.ts' }, line: 1, column: 1 },
 *   [{ declaredStopIndex: 0, file: '/repo/run.ts', line: 1, column: 1 }],
 * ) // => { kind: 'unique', declaredStopIndex: 0 }
 * ```
 */
export function matchPromotedGateDeclaredStop(
  frame: {
    source?: { path?: string }
    line: OneBasedLine
    column?: OneBasedColumn
  },
  verifiedPlaces: readonly PromotedGateStopPlace[],
): GateDeclaredStopMatch {
  const framePath = frame.source?.path
  if (!framePath) return { kind: 'none' }
  const canonicalFramePath = canonicalFsPath(framePath)
  const sameLine = verifiedPlaces.filter(
    (place) =>
      canonicalFsPath(place.file) === canonicalFramePath &&
      frame.line === place.line,
  )
  if (sameLine.length === 0) return { kind: 'none' }
  // Without a valid 1-based paused column on a line holding declared stops, fail closed instead of mis-promoting or continuing past.
  if (
    frame.column === undefined ||
    !Number.isInteger(frame.column) ||
    frame.column <= 0
  )
    return { kind: 'ambiguous' }
  const matches: PromotedGateStopPlace[] = []
  for (const place of sameLine) {
    const verdict = classifyPromotedColumn(frame.column, place)
    if (verdict === 'ambiguous') return { kind: 'ambiguous' }
    if (verdict === 'match') matches.push(place)
  }
  if (matches.length === 0) return { kind: 'none' }
  if (matches.length === 1)
    return { kind: 'unique', declaredStopIndex: matches[0]!.declaredStopIndex }
  return { kind: 'ambiguous' }
}
