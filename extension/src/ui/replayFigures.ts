import type {
  ReplayFigureState,
  ReplayFiguresView,
  ReplayFigureView,
} from '../replayFigures/projectReplayFigures'

/** The style of a saved replay's figures in the Learning summary: the editor theme's own colours, one mark for the moment shown now, no motion. A table wider than the pane scrolls under its first column; its scroller holds the words for a screen reader too, which would else widen the page. */
export const REPLAY_FIGURE_STYLES = `
.replay-figure{--ink:var(--vscode-descriptionForeground,#aaa);--line:var(--vscode-panel-border,#444);--mark:var(--vscode-focusBorder,#007fd4);--page:var(--vscode-editor-background,#181818);margin:20px 0 0;padding:12px 0 0;border-top:1px solid var(--line);font-size:13px;line-height:1.45}
.replay-figure figcaption strong{display:block;font-size:14px}.replay-figure p{margin:4px 0}.replay-figure small{display:block;font-size:11px;font-weight:400;color:var(--ink)}
.figure-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.replay-figure .figure-bar{margin:8px 0}.figure-bar button{min-height:28px;padding:2px 10px}.figure-now{flex:0 0 100%;color:var(--ink);font-variant-numeric:tabular-nums}
.figure-scroll{position:relative;overflow-x:auto;border:1px solid var(--line);border-radius:4px}.figure-scroll:focus-visible{outline:2px solid var(--mark);outline-offset:2px}
.replay-figure table{width:100%;border-collapse:separate;border-spacing:0}.replay-figure :is(th,td){min-width:84px;padding:6px 8px;border-top:1px solid var(--line);background:var(--ground,var(--page));text-align:left;vertical-align:top}.replay-figure thead th{border-top:0}
.replay-figure td{font-family:var(--vscode-editor-font-family,monospace);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.replay-figure tr>:first-child{position:sticky;left:0;z-index:1;width:108px;min-width:108px;border-right:1px solid var(--line)}.replay-figure tbody th{padding:0;font-weight:400}
[data-figure-part]{cursor:pointer}[data-figure-part]:hover{--ground:var(--vscode-list-hoverBackground,var(--page))}.figure-press{display:block;width:100%;min-height:0;padding:6px 8px;border:0;border-radius:0;background:none;color:inherit;font-weight:600;text-align:left}.replay-figure .figure-press[aria-disabled=true]{opacity:1}.figure-press:focus-visible{outline-offset:-2px}
.figure-ahead{color:var(--ink)}[data-figure-part].figure-lit{--ground:color-mix(in srgb,var(--mark) 20%,var(--page))}tr.figure-lit>th{box-shadow:inset 4px 0 var(--mark)}
.replay-figure .figure-changed{font-weight:700}.replay-figure .figure-gap{font:italic 12px/1.35 var(--vscode-font-family,system-ui);color:var(--ink)}
.replay-figure ol{list-style:none;margin:0;padding:0;counter-reset:step}.replay-figure li{position:relative;padding:0 0 10px 32px;counter-increment:step}.replay-figure li::before{content:counter(step);position:absolute;left:0;top:4px;width:22px;height:22px;border:1px solid var(--ink);border-radius:50%;font-size:12px;line-height:20px;text-align:center}.replay-figure li:not(:last-child)::after{content:"";position:absolute;left:11px;top:30px;bottom:0;border-left:1px solid var(--ink)}
.replay-figure li .figure-press{padding:4px 6px;border-radius:4px}.replay-figure li>:not(.figure-press){margin:4px 6px}.figure-value{padding:6px 10px;border:1px solid var(--line);border-left-width:4px;border-radius:4px;background:var(--ground,var(--page));font-family:var(--vscode-editor-font-family,monospace);font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}.replay-figure .figure-value.figure-gap{border-style:dashed}
li.figure-lit .figure-value{border-color:var(--mark)}.replay-figure li.figure-lit::before{border-color:var(--vscode-button-background,#0e639c);background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff);font-weight:700}
@media(forced-colors:active){.figure-lit{outline:2px solid Highlight;outline-offset:-2px}}
`.trim()

/**
 * Draws the figures of a saved replay in the Learning summary and keeps them at the replay's one playhead.
 * Why: a figure explains with recorded values, so it must show the same moment as the application, the source and the debugger, also while the replay plays, goes back or crosses a gap. It has no moment of its own: pressing a row or a step gives the page's own `node-history-event` message, by the sequence its button carries, and the host's next message says where the figure stands.
 * Installed once by the Study page, which receives this function as source text, so it reads nothing outside its argument. Every text becomes a text node; no text of a record or a recording is ever read as markup.
 * @param container - The element the figures stand in.
 * @returns A function that shows the figures of a Study message, or none.
 * @example const showFigures = installReplayFigures(element('node-learning-figures')); showFigures(message.nodeHistoryFigures)
 */
export function installReplayFigures(
  container: HTMLElement,
): (view: ReplayFiguresView | undefined) => void {
  type Part = { element: HTMLElement; press: HTMLButtonElement }
  type DrawnFigure = {
    element: HTMLElement
    parts: Part[]
    bar?: {
      back: HTMLButtonElement
      next: HTMLButtonElement
      now: HTMLElement
    }
  }
  /** Draws one element with its children. @example draw('p', 'figure-now', 'At row 1 of 3') */
  const draw = <Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    className = '',
    ...children: (Node | string)[]
  ): HTMLElementTagNameMap[Tag] => {
    const element = document.createElement(tag)
    if (className) element.className = className
    element.append(...children)
    return element
  }
  const drawButton = (
    className: string,
    ...children: (Node | string)[]
  ): HTMLButtonElement => {
    const button = draw('button', className, ...children)
    button.type = 'button'
    return button
  }
  /** Lets a button select an event of the replay, or keeps it focusable without one, so the keyboard's place is never lost. */
  const aimAt = (
    button: HTMLButtonElement,
    sequence: number | undefined,
    selected?: number,
  ): void => {
    if (sequence === undefined) delete button.dataset.nodeHistorySequence
    else button.dataset.nodeHistorySequence = String(sequence)
    button.setAttribute(
      'aria-disabled',
      String(sequence === undefined || sequence === selected),
    )
  }
  /** Lets a path wrap behind a dot, a slash or an underscore, and not inside a name. */
  const drawPath = (path: string, whole = path): HTMLElement => {
    const shown = draw('small')
    shown.title = whole
    for (const piece of path.split(/(?<=[./_])/))
      shown.append(piece, draw('wbr'))
    return shown
  }
  /** Draws the button of a row or a step: what happens there, and its moment. */
  const drawPress = ({
    label,
    when,
    sequence,
  }: {
    label?: string
    when: string
    sequence?: number
  }): HTMLButtonElement => {
    const press = drawButton('figure-press', label ?? when)
    if (label !== undefined) press.append(' ', draw('small', '', when))
    press.title = `Move the replay to ${when}`
    aimAt(press, sequence)
    return press
  }
  const drawValue = (
    element: HTMLElement,
    cell: { text: string; isGap?: true; isChanged?: true; hint?: string },
  ): HTMLElement => {
    element.textContent = cell.text === '' ? '(empty text)' : cell.text
    element.classList.toggle('figure-gap', cell.isGap === true)
    element.classList.toggle('figure-changed', cell.isChanged === true)
    if (cell.isChanged)
      element.append(draw('span', 'visually-hidden', ' (changed)'))
    if (cell.hint !== undefined) element.title = cell.hint
    return element
  }
  // A table that does not fit is a named place of its own for the keyboard, which scrolls it with the arrow keys; one that fits is no tab stop.
  const scrollers = new ResizeObserver((entries) => {
    for (const { target } of entries) {
      if (target.scrollWidth > target.clientWidth) {
        target.setAttribute('tabindex', '0')
        target.setAttribute('role', 'region')
      } else {
        target.removeAttribute('tabindex')
        target.removeAttribute('role')
      }
    }
  })

  const drawTraceTable = (
    figure: Extract<ReplayFigureView, { kind: 'trace-table' }>,
    titleId: string,
  ): { body: HTMLElement; parts: Part[] } => {
    const heads = figure.columns.map(({ label, fact }) => {
      const head = draw('th', '', label)
      head.scope = 'col'
      // The path names the value in the debugger, so it stands under a label that says it otherwise.
      if (fact !== label) head.append(drawPath(fact))
      return head
    })
    const corner = draw('th', '', 'Moment')
    corner.scope = 'col'
    const parts = figure.rows.map((row) => {
      const press = drawPress(row)
      press.append(' ', drawPath(row.place, row.wholePlace))
      const head = draw('th', '', press)
      head.scope = 'row'
      return {
        element: draw(
          'tr',
          '',
          head,
          ...row.cells.map((cell) => drawValue(draw('td'), cell)),
        ),
        press,
      }
    })
    const table = draw(
      'table',
      '',
      draw('thead', '', draw('tr', '', corner, ...heads)),
      draw('tbody', '', ...parts.map(({ element }) => element)),
    )
    table.setAttribute('aria-labelledby', titleId)
    const body = draw('div', 'figure-scroll', table)
    body.setAttribute('aria-labelledby', titleId)
    scrollers.observe(body)
    return { body, parts }
  }
  const drawCarry = (
    figure: Extract<ReplayFigureView, { kind: 'carry' }>,
  ): { body: HTMLElement; parts: Part[] } => {
    const parts = figure.steps.map((step) => {
      const press = drawPress(step)
      const element = draw(
        'li',
        '',
        press,
        drawValue(draw('div', 'figure-value'), step.cell),
        ...(step.note === undefined ? [] : [draw('p', '', step.note)]),
        drawPath(
          `${step.fact} · ${step.place}`,
          `${step.fact} · ${step.wholePlace}`,
        ),
      )
      return { element, press }
    })
    return {
      body: draw('ol', '', ...parts.map(({ element }) => element)),
      parts,
    }
  }
  const drawFigure = (figure: ReplayFigureView, index: number): DrawnFigure => {
    const title = draw('strong', '', figure.title)
    title.id = `node-learning-figure-${index}`
    const caption = draw('figcaption', '', title)
    if (figure.point !== undefined) caption.append(draw('p', '', figure.point))
    const element = draw('figure', 'replay-figure', caption)
    element.dataset.figure = figure.id
    element.setAttribute('aria-labelledby', title.id)
    // A figure of a newer Codebook, or one that no longer fits, says so in its place.
    if (figure.kind === 'notice') {
      element.append(draw('p', 'muted', figure.notice))
      return { element, parts: [] }
    }
    const { body, parts } =
      figure.kind === 'trace-table'
        ? drawTraceTable(figure, title.id)
        : drawCarry(figure)
    for (const part of parts) part.element.dataset.figurePart = ''
    const back = drawButton('', 'Back'),
      next = drawButton('', 'Next'),
      now = draw('span', 'figure-now')
    const part = figure.kind === 'trace-table' ? 'row' : 'step'
    const hasChange =
      figure.kind === 'trace-table' &&
      figure.rows.some(({ cells }) => cells.some((cell) => cell.isChanged))
    element.append(
      draw('p', 'figure-bar', back, next, now),
      body,
      draw(
        'small',
        '',
        `Values come from the recording. Press a ${part} to move the replay there.${hasChange ? ' Bold: changed since the row above.' : ''}`,
      ),
    )
    return { element, parts, bar: { back, next, now } }
  }
  /** Marks where the replay's playhead stands in a figure, on what is drawn already, so a move keeps the keyboard's place and the scroll position. */
  const follow = (
    { parts, bar }: DrawnFigure,
    state: ReplayFigureState | undefined,
  ): void => {
    if (!state) return
    parts.forEach(({ element, press }, index) => {
      const isCurrent = state.current.includes(index)
      element.classList.toggle('figure-lit', isCurrent)
      element.classList.toggle(
        'figure-ahead',
        !isCurrent && index >= state.reached,
      )
      if (isCurrent) press.setAttribute('aria-current', 'step')
      else press.removeAttribute('aria-current')
      const { nodeHistorySequence } = press.dataset
      aimAt(
        press,
        nodeHistorySequence === undefined
          ? undefined
          : Number(nodeHistorySequence),
        state.selected,
      )
    })
    if (!bar) return
    aimAt(bar.back, state.previous)
    aimAt(bar.next, state.next)
    if (bar.now.textContent !== state.now) bar.now.textContent = state.now
  }

  /** Finds the button that holds the keyboard in a figure, by what it stands for, so the same one can take it back in a new drawing. */
  const focusedPress = (): string | undefined => {
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || !container.contains(focused))
      return undefined
    const figure = focused.closest<HTMLElement>('.replay-figure')
    const place = figure
      ? Array.from(figure.querySelectorAll('button')).findIndex(
          (button) => button === focused,
        )
      : -1
    return JSON.stringify([figure?.dataset.figure, place])
  }
  const focusPress = (press: string | undefined): void => {
    if (press === undefined) return
    const [id, place]: [string | undefined, number] = JSON.parse(press)
    const figure = Array.from(
      container.querySelectorAll<HTMLElement>('.replay-figure'),
    ).find((one) => one.dataset.figure === id)
    figure
      ?.querySelectorAll<HTMLButtonElement>('button')
      [place]?.focus({ preventScroll: true })
  }

  // A press anywhere on a row or a step counts, but not the end of a selection of its text.
  container.addEventListener('click', ({ target }) => {
    if (!(target instanceof Element) || target.closest('button')) return
    if (String(window.getSelection() ?? '') !== '') return
    target
      .closest('[data-figure-part]')
      ?.querySelector<HTMLButtonElement>('.figure-press')
      ?.click()
  })

  let drawnKey = ''
  let drawn: DrawnFigure[] = []
  return (view): void => {
    const figures = view?.figures ?? []
    const key = JSON.stringify(figures)
    // The same figures stay as they are drawn; only their state moves.
    if (key !== drawnKey) {
      const press = focusedPress()
      scrollers.disconnect()
      drawnKey = key
      drawn = figures.map(drawFigure)
      container.replaceChildren(...drawn.map(({ element }) => element))
      focusPress(press)
    }
    drawn.forEach((figure, index) => follow(figure, view?.states[index]))
  }
}
