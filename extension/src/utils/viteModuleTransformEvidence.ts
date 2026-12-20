import { VITE_LAUNCHER_MESSAGES } from '../constants'
import type { DevelopmentApp } from '../developmentServerAdapter'
import type { ViteModuleTransformEvidenceCommand } from '../viteLauncherProtocol'

import { sendSerializedLauncherRequest } from './serializeLauncherRequests'

/** Result of asking the owned Vite launcher whether a direct plain-JS module's served body is a verified ESM import-specifier rewrite. */
type ViteModuleTransformEvidence = {
  verified: boolean
  changedLines?: number[]
}

/** Callback passed to Vite stop sealers so each seal verifies direct plain-JS import rewrites against the running launcher over IPC. */
export type ViteImportRewriteVerifier = (
  request: Pick<
    ViteModuleTransformEvidenceCommand,
    'modulePath' | 'expectedRealPath' | 'expectedPreHash' | 'expectedPostHash'
  >,
) => Promise<ViteModuleTransformEvidence>

/**
 * Asks the owned Vite launcher whether one direct plain-JS module's served text differs from checked-out disk bytes exclusively in `vite:import-analysis` ESM specifier rewrites.
 *
 * Why it exists: binds the extension's disk source hash and fetched module body hash to the launcher's pre-`vite:import-analysis` observation and Vite's own ESTree AST check, serialized on the launcher's IPC channel ({@link sendSerializedLauncherRequest}). Called by {@link ConfiguredBrowserRun} for `vite-dev` stop sealing.
 *
 * @param app - The started, listening Vite launcher process.
 * @param request - Module URL path, canonical stop file path, disk SHA-256, and served body SHA-256.
 * @param timeoutMs - Maximum time to wait for the IPC answer.
 * @param signal - Ends the wait when the run is cancelled.
 * @returns `{ verified: true, changedLines }` when every invariant holds; `{ verified: false }` when unverified.
 * @throws When the launcher exits, times out, returns malformed IPC, or the run is cancelled.
 * @example
 * await requestViteModuleTransformEvidence(app, { modulePath: '/src/a.js', expectedRealPath: '/r/src/a.js', expectedPreHash: pre, expectedPostHash: post }, 10_000, signal)
 */
export async function requestViteModuleTransformEvidence(
  app: Pick<DevelopmentApp, 'send' | 'nextMessage'>,
  request: Pick<
    ViteModuleTransformEvidenceCommand,
    'modulePath' | 'expectedRealPath' | 'expectedPreHash' | 'expectedPostHash'
  >,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ViteModuleTransformEvidence> {
  return sendSerializedLauncherRequest(
    app,
    (requestId) => ({
      type: VITE_LAUNCHER_MESSAGES.moduleTransformEvidence,
      requestId,
      modulePath: request.modulePath,
      expectedRealPath: request.expectedRealPath,
      expectedPreHash: request.expectedPreHash,
      expectedPostHash: request.expectedPostHash,
    }),
    (report, requestId) =>
      report.type === VITE_LAUNCHER_MESSAGES.moduleTransformEvidenceResult &&
      report.requestId === requestId
        ? {
            verified: report.verified,
            ...(report.changedLines === undefined
              ? {}
              : { changedLines: report.changedLines }),
          }
        : undefined,
    timeoutMs,
    signal,
  )
}
