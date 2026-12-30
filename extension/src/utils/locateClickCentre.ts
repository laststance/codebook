/**
 * In-page function that finds where a trusted click on the retained element lands: it scrolls the element into view and answers the centre of its first box the click would reach, or why it cannot be clicked.
 * Sent to the extension surface by {@link createChromeExtensionActionExecutor} through `Runtime.callFunctionOn` with the element's object id; it must stay self-contained because it is serialized with `toString()`.
 * A wrapped inline element (a link over two lines) has one box per line, and the centre of its bounding box can fall between them on the parent, so each box's centre is tried in order.
 * @param keepsPlace - `true` measures the element where it stands, without scrolling; a drag's end is looked at so ({@link locateDragInPage}).
 * @returns
 * - `{ ready: true, x, y }` with the viewport coordinates of the centre of the first box where the element itself is hit
 * - `{ ready: false, reason }` when the element is detached, has no size or is covered by another element at every box
 * @example
 * locateClickCentre.call(button) // => { ready: true, x: 120, y: 48 }
 * locateClickCentre.call(wrappedLink) // => { ready: true, x: 417, y: 276 } (the centre of its first line)
 */
export function locateClickCentre(
  this: Element,
  keepsPlace = false,
): { ready: true; x: number; y: number } | { ready: false; reason: string } {
  if (!this.isConnected) return { ready: false, reason: 'element-detached' }
  // An instant scroll: a smooth one would still move while the centre is measured.
  if (!keepsPlace)
    this.scrollIntoView({
      block: 'center',
      inline: 'center',
      behavior: 'instant',
    })
  const boxes = Array.from(this.getClientRects()).filter(
    (box) => box.width > 0 && box.height > 0,
  )
  if (boxes.length === 0) return { ready: false, reason: 'element-has-no-size' }
  const matchesNodeOrSlot = (hit: Element): boolean => {
    // Walk composed ancestry (assignedSlot -> parentNode -> shadow host) so nested light-DOM descendants inside a <slot> (e.g. <button><slot></slot></button> with <span><b>Label</b></span>) still match.
    for (let cur: Node | null = hit; cur !== null;) {
      if (cur === this || this.contains(cur)) return true
      cur =
        (cur as Element).assignedSlot ??
        cur.parentNode ??
        ('host' in cur ? (cur as ShadowRoot).host : null)
    }
    return false
  }
  const reachesTarget = (x: number, y: number): boolean => {
    let hit: Element | null = document.elementFromPoint(x, y)
    // Check match (including <slot>-projected light-DOM labels) before descending open shadow roots so clicking a shadow host (<my-button>) or slotted button succeeds.
    while (hit) {
      if (matchesNodeOrSlot(hit)) return true
      const inner = hit.shadowRoot?.elementFromPoint(x, y) ?? null
      hit = inner === hit ? null : inner
    }
    return false
  }
  // The first box whose centre hits the element (or one of its children) takes the click.
  for (const box of boxes) {
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (reachesTarget(x, y)) return { ready: true, x, y }
  }
  return { ready: false, reason: 'element-obscured' }
}
