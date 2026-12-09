import type { Protocol } from 'devtools-protocol'

import { frameDocumentOf } from './frameDocumentOf'
import type { FrameDocument } from './isSameFrameDocument'

/**
 * Gives the document a `Page.navigate` committed, as its answer names it: the frame it navigated and the loader of the new document.
 * Why it exists: in the entry load a server stop can pause before the run receives the main frame's commit event, though the navigation's answer already named the committed document, so the run binds that pause's paint read to the document its own navigation names (Cycle 0170, Cursor run d79bd917). Called by {@link ConfiguredBrowserRun} when the answer of its real entry load arrives.
 * @param answer - The navigation's answer; a debugger's proxy can answer with less than Chrome sends, or nothing.
 * @returns
 * - The frame's id and the new document's loader
 * - `undefined` for a navigation that failed or became a download, and for an answer without a frame id or a loader
 * @example
 * navigatedDocumentOf({ frameId: 'main', loaderId: 'loader-1' }) // => { frameId: 'main', loaderId: 'loader-1' }
 * navigatedDocumentOf({ frameId: 'main', loaderId: 'loader-1', errorText: 'net::ERR_ABORTED' }) // => undefined
 * navigatedDocumentOf({}) // => undefined
 */
export function navigatedDocumentOf(
  answer: Partial<Protocol.Page.NavigateResponse> | undefined,
): FrameDocument | undefined {
  // A failed navigation or a download committed no document of the requested page.
  if (!answer || answer.errorText !== undefined || answer.isDownload)
    return undefined
  return frameDocumentOf({ id: answer.frameId, loaderId: answer.loaderId })
}
