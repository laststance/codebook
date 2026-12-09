/** A frame's document as Chrome names it: the frame, and the loader of the document the frame committed (`Page.frameNavigated`, `Page.getFrameTree`). */
export type FrameDocument = { frameId: string; loaderId: string }

/**
 * Says whether two reads name the same committed document of the same frame.
 * Why it exists: a server stop's paint read may excuse the stop's image only for the document that was current when the server paused (Cycle 0170, `/gstack-ship` pass 2), so every later read of the main frame must name that document again. Called by {@link ConfiguredBrowserRun} where it binds the read to the pause's document and checks it after the read.
 * @param read - A later read of the frame's document; `undefined` when it could not be read.
 * @param expected - The document the read must name; `undefined` when it is not known.
 * @returns
 * - `true` when both are known and name the same frame and loader
 * - `false` when either is unknown, or the frame or the loader differs
 * @example
 * isSameFrameDocument({ frameId: 'main', loaderId: 'loader-1' }, { frameId: 'main', loaderId: 'loader-1' }) // => true
 * isSameFrameDocument({ frameId: 'main', loaderId: 'loader-2' }, { frameId: 'main', loaderId: 'loader-1' }) // => false
 * isSameFrameDocument(undefined, { frameId: 'main', loaderId: 'loader-1' }) // => false
 */
export function isSameFrameDocument(
  read: FrameDocument | undefined,
  expected: FrameDocument | undefined,
): boolean {
  // An unknown document matches nothing: no read proves it is the one expected.
  if (!read || !expected) return false
  return (
    read.frameId === expected.frameId && read.loaderId === expected.loaderId
  )
}
