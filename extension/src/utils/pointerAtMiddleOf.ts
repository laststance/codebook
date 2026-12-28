import { scrollMiddleIntoView } from './scrollMiddleIntoView'

/** What a pointer at the middle of an element meets: the element or something inside it, its label (a press there operates the control), anything else, or `outside` for a middle outside the viewport, which the page cannot answer. */
type PointerTarget = {
  x: number
  y: number
  meets: 'element' | 'label' | 'other' | 'outside'
}

/**
 * Gives the text of a page function that takes {@link pointerAtMiddleOf} as its second argument and, where it needs it, {@link scrollMiddleIntoView} as its third, for `Runtime.callFunctionOn` on an element: the call passes only its first, serializable argument.
 * Called for {@link describeOperationControl} and {@link inspectInput}, by the operation engine, the text writer and the Chrome extension click executor.
 * @param pageFunction - The function, which reads the element as `this`.
 * @returns The declaration to send.
 * @example withPointerAtMiddle(inspectInput) // => 'function(input){…}'
 */
export function withPointerAtMiddle(
  pageFunction: (
    this: Element,
    input: never,
    pointerAt: typeof pointerAtMiddleOf,
    scrollIntoViewport: typeof scrollMiddleIntoView,
  ) => unknown,
): string {
  return `function(input){return (${pageFunction.toString()}).call(this,input,${pointerAtMiddleOf.toString()},${scrollMiddleIntoView.toString()})}`
}

/**
 * Tells, inside the owned page, what a pointer at the middle of an element meets; serialized with `toString()`, so everything it uses is declared inside it.
 *
 * Why it exists: many design systems draw a check box or a select themselves and lay the real control over or under the drawing with `opacity: 0`. A person clicks exactly there, so whether a control can be operated is asked of the page's hit test, never of the control's own opacity. Called by {@link configuredDomExpression}'s page code for click targets and `visible` conditions, by {@link describeOperationControl} and by {@link inspectInput}.
 *
 * @param element - A connected element.
 * @returns The middle in viewport points and what a pointer meets there. A link, button or field inside the label is `other`: a press on it does not operate the labelled control.
 * @example pointerAtMiddleOf(document.querySelector('.toggle')) // => { x: 20, y: 48, meets: 'label' } for a check box under its drawn label
 */
export function pointerAtMiddleOf(element: Element): PointerTarget {
  const rect = element.getBoundingClientRect(),
    x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2
  if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight)
    return { x, y, meets: 'outside' }
  const hit = document.elementFromPoint(x, y)
  if (hit && (hit === element || element.contains(hit)))
    return { x, y, meets: 'element' }
  // The nearest thing under the pointer that takes the press for itself, up to and including the label.
  const taker = hit?.closest(
    'label,a[href],button,input,select,textarea,summary,[contenteditable]',
  )
  // Only a label has a `control`: the one field a press on the label operates.
  const isOwnLabel =
    taker && 'control' in taker ? taker.control === element : false
  return { x, y, meets: isOwnLabel ? 'label' : 'other' }
}
