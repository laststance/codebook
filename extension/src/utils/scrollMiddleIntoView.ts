import type { pointerAtMiddleOf } from './pointerAtMiddleOf'

/**
 * Scrolls an element to the middle of the viewport, at once, when its middle lies outside it, inside the owned page; serialized with `toString()`, so everything it uses is declared inside it or handed in.
 *
 * Why it exists: {@link pointerAtMiddleOf} answers viewport points only, so a button or a field below the fold can be neither clicked nor hit-tested where it lies. An element already inside the viewport is left where it is, so no scroll fires the page's own scroll or visibility handlers for it. Called by the click step ({@link configuredScrollExpression}) and by {@link inspectInput} before it gives a field the focus.
 *
 * @param element - A connected element.
 * @param pointerAt - {@link pointerAtMiddleOf}, as the page has it.
 * @returns Whether the page was asked to scroll; whether the element then is inside the viewport is the next hit test's to say.
 * @example scrollMiddleIntoView(document.querySelector('#title'), pointerAtMiddleOf) // => true for a field 1,500 px down a 720 px viewport
 */
export function scrollMiddleIntoView(
  element: Element,
  pointerAt: typeof pointerAtMiddleOf,
): boolean {
  if (pointerAt(element).meets !== 'outside') return false
  // At once, also where the page's CSS asks for smooth scrolling: the hit test that follows reads the place now.
  element.scrollIntoView({
    block: 'center',
    inline: 'center',
    behavior: 'instant',
  })
  return true
}
