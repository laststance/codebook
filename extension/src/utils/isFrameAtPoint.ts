/**
 * In-page function that tells whether what stands topmost at a place of the page is a frame.
 *
 * Why it exists: what a frame gets, its own page alone hears. An event that the page around it does not get there says nothing of the gesture, and the learner must not read that it was not accepted.
 * Sent by {@link GesturePage} into an isolated world before a right click, and before a drag is let go; it must stay self-contained because it is serialized with `toString()`.
 * @param x - The place in the visible part of the page.
 * @param y - The same, from the top.
 * @returns `true` for a frame, also for one in an open shadow root.
 * @example isFrameAtPoint(80, 120) // => true over an iframe
 */
export function isFrameAtPoint(x: number, y: number): boolean {
  let hit = document.elementFromPoint(x, y)
  // What an open shadow root draws lies deeper than its host.
  for (let next = hit; next !== null;) {
    hit = next
    const inner = hit.shadowRoot?.elementFromPoint(x, y) ?? null
    next = inner === hit ? null : inner
  }
  return ['iframe', 'frame', 'object', 'embed'].includes(hit?.localName ?? '')
}
