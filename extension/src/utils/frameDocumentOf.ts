import type { FrameDocument } from './isSameFrameDocument'

/**
 * Gives a frame's committed document from what Chrome reports of the frame (`Page.frameNavigated`, `Page.getFrameTree`).
 * Why it exists: a server stop's paint read is bound to the main frame's document when the server paused (Cycle 0170, `/gstack-ship` pass 2), and a report without a loader names no document, so it binds nothing. Called by {@link ConfiguredBrowserRun} for each main-frame commit it observes and for each read of the frame tree, and by {@link navigatedDocumentOf} for a navigation's answer.
 * @param frame - The frame as Chrome reported it; `undefined` when no frame was read. A debugger's proxy can report it without an id or a loader.
 * @returns
 * - The frame's id and the loader of its committed document
 * - `undefined` when the frame is missing or names no id or loader
 * @example
 * frameDocumentOf({ id: 'main', loaderId: 'loader-1' }) // => { frameId: 'main', loaderId: 'loader-1' }
 * frameDocumentOf({ id: 'main' }) // => undefined
 */
export function frameDocumentOf(
  frame: { id?: string; loaderId?: string } | undefined,
): FrameDocument | undefined {
  // A report without an identity proves nothing about which document a read answered for.
  return frame?.id && frame.loaderId
    ? { frameId: frame.id, loaderId: frame.loaderId }
    : undefined
}
