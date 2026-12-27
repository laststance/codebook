import type { ShortcutHelpEntry } from './installShortcutHelp'
import type { keepIdFree } from './keepIdFree'

/**
 * Shows the one tooltip of a page's controls that have a shortcut: the action's name, then each of its keys in a frame, close to the control and inside the pane; called once by each page that has such a control, the served Wiki included.
 * It shows at the pointer and at the keyboard's visible focus, and leaves with the next key or press, so it never covers what that changes, and with a control that is scrolled out of the pane or has no words left.
 * The rows are read as the tooltip shows: the shared playback slider names the keys of the replay it plays now. What a page wants to say besides the keys, such as the exact time, it writes into `data-tooltip` of the control; an element that has only that shows it alone. A `title` on such a control is moved there, so the browser shows no tooltip of its own beside this one.
 * Written into a page as its source text, so it uses only its parameters and the page's globals.
 * @param entries - The page's shortcuts; one without a selector has no control and no tooltip.
 * @param keepFree - {@link keepIdFree}, handed over as the page's script cannot import it.
 * @example installShortcutTooltip([{ action: 'Keyboard shortcuts', keys: '?', context: 'Codebook', selector: '[data-shortcut-help]' }], keepIdFree)
 */
export function installShortcutTooltip(
  entries: ShortcutHelpEntry[],
  keepFree: typeof keepIdFree,
): void {
  const gapPx = 8
  const tooltip = document.createElement('div')
  tooltip.id = 'shortcut-tooltip'
  keepFree(tooltip)
  tooltip.className = 'shortcut-tooltip'
  tooltip.setAttribute('role', 'tooltip')
  tooltip.hidden = true
  document.body.append(tooltip)
  const controls = [
    '[data-tooltip]',
    ...entries.flatMap(({ selector }) => selector ?? []),
  ].join()
  let shown:
    | {
        control: HTMLElement
        /** Where the pointer entered a control as wide as the slider; the control's middle for the keyboard. */
        pointerX: number | undefined
        /** What described the control before. */
        describedBy: string | null
      }
    | undefined
  const drawElement = (
    tag: 'div' | 'span' | 'kbd',
    ...children: (Node | string)[]
  ): HTMLElement => {
    const element = document.createElement(tag)
    element.append(...children)
    return element
  }
  /** Draws one action: its name, then each key in a frame, apart by spaces for a screen reader. @example rowOf({ action: 'Next stop', keys: 'Page Up', … }) */
  const rowOf = ({ action, keys }: ShortcutHelpEntry): HTMLElement =>
    drawElement(
      'div',
      drawElement('span', action),
      ...keys.split(' / ').flatMap((key) => [' ', drawElement('kbd', key)]),
    )
  /** Takes over the `title` a page wrote on a control: its words go into the tooltip, but not those that name the shortcut again, as in a Wiki of an earlier Codebook. */
  const takeTitle = (
    control: HTMLElement,
    shortcuts: ShortcutHelpEntry[],
  ): void => {
    const { title } = control
    if (!title) return
    control.removeAttribute('title')
    if (!shortcuts.some(({ action }) => title.startsWith(action)))
      control.dataset.tooltip = title
  }
  /** Writes the tooltip for a control as the page has it now. */
  const write = (control: HTMLElement): void => {
    const shortcuts = entries.filter(
      ({ selector }) => selector && control.matches(selector),
    )
    takeTitle(control, shortcuts)
    const words = control.dataset.tooltip
    const rows = shortcuts.map(rowOf)
    // Many keys, as the slider's six, stand side by side: the strip at the bottom of the editor is low.
    tooltip.classList.toggle('shortcut-tooltip-wide', rows.length > 2)
    const lines = [...(words ? [drawElement('div', words)] : []), ...rows]
    // Apart by spaces, which a screen reader reads between the lines.
    tooltip.replaceChildren(
      ...lines.flatMap((line, index) => (index ? [' ', line] : [line])),
    )
  }
  /** Puts the tooltip below the control, above it where only that side has room, and never outside the pane. */
  const place = (control: HTMLElement, pointerX?: number): void => {
    const box = control.getBoundingClientRect()
    const { offsetWidth, offsetHeight } = tooltip
    const lastLeft = document.documentElement.clientWidth - offsetWidth - gapPx
    const lastTop = window.innerHeight - offsetHeight - gapPx
    const above = box.top - gapPx - offsetHeight
    const middle = pointerX ?? box.left + box.width / 2
    const isBelow = box.bottom + gapPx <= lastTop || above < gapPx
    tooltip.style.left = `${Math.max(gapPx, Math.min(lastLeft, middle - offsetWidth / 2))}px`
    tooltip.style.top = `${Math.max(gapPx, Math.min(lastTop, isBelow ? box.bottom + gapPx : above))}px`
  }
  // The slider changes its replay, and a page its words, under a tooltip that is shown. A control whose words the page took away has nothing to tell any more, and `leave` would no longer know it.
  const changes = new MutationObserver(() => {
    if (!shown?.control.matches(controls)) return hide()
    write(shown.control)
    place(shown.control, shown.pointerX)
  })
  const hide = (): void => {
    if (!shown) return
    const { control, describedBy } = shown
    shown = undefined
    changes.disconnect()
    tooltip.hidden = true
    if (describedBy === null) control.removeAttribute('aria-describedby')
    else control.setAttribute('aria-describedby', describedBy)
  }
  const show = (control: HTMLElement, pointerX?: number): void => {
    hide()
    const describedBy = control.getAttribute('aria-describedby')
    shown = { control, pointerX, describedBy }
    write(control)
    // An open dialog lies over the rest of the page, so its controls need the tooltip inside it.
    ;(control.closest('dialog') ?? document.body).append(tooltip)
    tooltip.hidden = false
    control.setAttribute(
      'aria-describedby',
      [describedBy, tooltip.id].filter(Boolean).join(' '),
    )
    place(control, pointerX)
    changes.observe(control, {
      attributeFilter: [
        'title',
        'data-tooltip',
        'data-replay-family',
        'data-replay-profile',
      ],
    })
  }
  const controlAt = (target: EventTarget | null): HTMLElement | null =>
    target instanceof Element ? target.closest<HTMLElement>(controls) : null
  document.addEventListener('pointerover', ({ target, clientX }) => {
    const control = controlAt(target)
    if (control && control !== shown?.control) show(control, clientX)
  })
  /** Hides the tooltip once the pointer or the keyboard leaves its control; what they leave elsewhere changes nothing here. */
  const leave = ({
    target,
    relatedTarget,
  }: PointerEvent | FocusEvent): void => {
    const left = controlAt(target)
    if (left === shown?.control && controlAt(relatedTarget) !== left) hide()
  }
  /** Says whether any part of a control can be seen in the pane. @example isInPane(control) // => false once it is scrolled away */
  const isInPane = (control: HTMLElement): boolean => {
    const { top, bottom, left, right } = control.getBoundingClientRect()
    const { innerHeight, innerWidth } = window
    return bottom > 0 && top < innerHeight && right > 0 && left < innerWidth
  }
  /** Keeps the tooltip at its control, as when Tab brings a control into view, and lets it go with a control that is scrolled away. */
  const follow = (): void => {
    if (!shown) return
    if (isInPane(shown.control)) place(shown.control, shown.pointerX)
    else hide()
  }
  document.addEventListener('pointerout', leave)
  document.addEventListener('focusin', ({ target }) => {
    const control = controlAt(target)
    if (control?.matches(':focus-visible')) show(control)
  })
  document.addEventListener('focusout', leave)
  for (const type of ['keydown', 'pointerdown'])
    document.addEventListener(type, hide, { capture: true, passive: true })
  document.addEventListener('scroll', follow, { capture: true, passive: true })
  window.addEventListener('resize', follow)
}
