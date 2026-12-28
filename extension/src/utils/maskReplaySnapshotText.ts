import {
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
} from '../constants'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import {
  createSnapshotTextMask,
  type TextRule,
} from './formatMaskedBoundedText'
import { hideTrailingRootPrefix } from './hideTrailingRootPrefix'
import { maskSavedDebugSnapshot } from './maskSavedDebugSnapshot'
import type { CauseRoots } from './sanitizeCause'

/**
 * Masks a run's known values in one debugger frame, and keeps the verified `source.name` and the SHA-256-sealed `source.text`, so a value that is one letter or an ordinary word never parts the frame from its recorded source.
 *
 * @param frame - Captured replay stack frame.
 * @param maskBoundedText - Bounded snapshot-field masker ({@link createSnapshotTextMask}).
 * @returns Frame copy with runtime strings masked, bounded, and source identity intact.
 */
function maskSnapshotFrame(
  frame: ReplayDebugSnapshot['frames'][number],
  maskBoundedText: (text: string) => string,
): ReplayDebugSnapshot['frames'][number] {
  return {
    ...frame,
    name: maskBoundedText(frame.name),
    ...(frame.sourceUnavailable === undefined
      ? {}
      : { sourceUnavailable: maskBoundedText(frame.sourceUnavailable) }),
    ...(frame.recordedLocation
      ? {
          recordedLocation: {
            name: maskBoundedText(frame.recordedLocation.name),
            ...(frame.recordedLocation.path === undefined
              ? {}
              : { path: maskBoundedText(frame.recordedLocation.path) }),
          },
        }
      : {}),
    ...(frame.unavailable === undefined
      ? {}
      : { unavailable: maskBoundedText(frame.unavailable) }),
    scopes: frame.scopes.map((scope) => ({
      ...scope,
      name: maskBoundedText(scope.name),
      ...(scope.unavailable === undefined
        ? {}
        : {
            // Preserve Codebook's static policy sentinel verbatim so no masked value breaks `isPresentableServerStop`.
            unavailable:
              scope.unavailable === REPLAY_SCOPE_NOT_CAPTURED_TEXT
                ? scope.unavailable
                : maskBoundedText(scope.unavailable),
          }),
    })),
  }
}

/**
 * Classifies secret variable names, sibling records, and `process.env` aliases via {@link maskSavedDebugSnapshot} BEFORE masking the values a run knows (a sensitive CLI argument, a typed password) across every frame, scope, nested variable, and limitation of a {@link ReplayDebugSnapshot}, preserving verified source text and paths and bounding every masked text field last ({@link createSnapshotTextMask}).
 * Called by {@link maskStopCaptureText} for a stop on its way to the history, and by {@link OwnedNodeScriptRun} for the one its view shows.
 *
 * @param snapshot - Captured debugger snapshot.
 * @param maskText - Hides the run's values in one text.
 * @param roots - Frozen private roots for hiding root fragments left at a truncation boundary; none for a snapshot whose roots are hidden elsewhere.
 * @returns Classified, masked, and length-bounded snapshot copy.
 * @example
 * ```ts
 * // Masks runtime variable values (`"secret-1"`) while keeping SHA-256-verified `frame.source` intact:
 * maskReplaySnapshotText(snapshot, (t) => t.replace('secret-1', '[masked]'), roots)
 * // => { ...snapshot, frames: [{ ...frame, source: frame.source }], variables: [{ name: 'arg', value: '[masked]' }] }
 * ```
 */
export function maskReplaySnapshotText(
  snapshot: ReplayDebugSnapshot,
  maskText: (text: string) => string,
  roots: CauseRoots = { storage: [] },
): ReplayDebugSnapshot {
  const rule: TextRule = (text) => maskText(hideTrailingRootPrefix(text, roots))
  // The variables are judged by their raw names BEFORE the rule can rewrite identifiers such as `AWS_ACCOUNT_ID` or `accessToken`.
  const redactedSnapshot = maskSavedDebugSnapshot(snapshot, rule)
  const maskBoundedText = createSnapshotTextMask(rule)
  return {
    ...redactedSnapshot,
    frames: redactedSnapshot.frames.map((frame) =>
      maskSnapshotFrame(frame, maskBoundedText),
    ),
    limitations: redactedSnapshot.limitations.map((limitation) =>
      limitation === BUN_SCOPES_NOT_SAVED_LIMITATION
        ? limitation
        : maskBoundedText(limitation),
    ),
  }
}
