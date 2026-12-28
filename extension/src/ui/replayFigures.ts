import type {
  ReplayFigureState,
  ReplayFiguresView,
  ReplayFigureView,
} from '../replayFigures/projectReplayFigures'

/** The style of a saved replay's figures in the Learning summary: the editor theme's own colours, one mark for the moment shown now, no motion. A table wider than the pane scrolls under its first column; its scroller holds the words for a screen reader too, which would else widen the page. A hover colour can be translucent, as in the high contrast themes, so it is laid over the page's, else the values would show through the first column; on the colour of a lit row the muted text would be too faint, so it takes the row's own. */
export const REPLAY_FIGURE_STYLES = `
.replay-figure{--ink:var(--vscode-descriptionForeground,#aaa);--line:var(--vscode-panel-border,#444);--mark:var(--vscode-focusBorder,#007fd4);--page:var(--vscode-editor-background,#181818);margin:20px 0 0;padding:12px 0 0;border-top:1px solid var(--line);font-size:13px;line-height:1.45}
.replay-figure figcaption strong{display:block;font-size:14px}.replay-figure p{margin:4px 0}.replay-figure small{display:block;font-size:11px;font-weight:400;color:var(--ink)}
.figure-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.replay-figure .figure-bar{margin:8px 0}.figure-bar button{min-height:28px;padding:2px 10px}.figure-now{flex:0 0 100%;color:var(--ink);font-variant-numeric:tabular-nums}
.figure-scroll{position:relative;overflow-x:auto;border:1px solid var(--line);border-radius:4px}.figure-scroll:focus-visible{outline:2px solid var(--mark);outline-offset:2px}
.replay-figure table{width:100%;border-collapse:separate;border-spacing:0}.replay-figure :is(th,td){min-width:84px;padding:6px 8px;border-top:1px solid var(--line);background:var(--ground,var(--page));text-align:left;vertical-align:top}.replay-figure thead th{border-top:0}
.replay-figure td{font-family:var(--vscode-editor-font-family,monospace);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.replay-figure tr>:first-child{position:sticky;left:0;z-index:1;width:108px;min-width:108px;border-right:1px solid var(--line)}.replay-figure tbody th{padding:0;font-weight:400}
[data-figure-part]{cursor:pointer}[data-figure-part]:hover{--over:var(--vscode-list-hoverBackground,var(--page));--ground:linear-gradient(var(--over),var(--over)),var(--page)}.figure-press{display:block;width:100%;min-height:0;padding:6px 8px;border:0;border-radius:0;background:none;color:inherit;font-weight:600;text-align:left}.replay-figure .figure-press[aria-disabled=true]{opacity:1}.figure-press:focus-visible{outline-offset:-2px}.figure-lit .figure-press:focus-visible{outline-color:currentColor}
.figure-ahead{color:var(--ink)}[data-figure-part].figure-lit{--ground:color-mix(in srgb,var(--mark) 20%,var(--page))}tr.figure-lit>th{box-shadow:inset 4px 0 var(--mark)}
.replay-figure .figure-changed{font-weight:700}.replay-figure .figure-gap{font:italic 12px/1.35 var(--vscode-font-family,system-ui);color:var(--ink)}.replay-figure .figure-lit :is(small,.figure-gap){color:inherit}
.replay-figure ol{list-style:none;margin:0;padding:0;counter-reset:step}.replay-figure li{position:relative;padding:0 0 10px 32px;counter-increment:step}.replay-figure li::before{content:counter(step);position:absolute;left:0;top:4px;width:22px;height:22px;border:1px solid var(--ink);border-radius:50%;font-size:12px;line-height:20px;text-align:center}.replay-figure li:not(:last-child)::after{content:"";position:absolute;left:11px;top:30px;bottom:0;border-left:1px solid var(--ink)}
.replay-figure li .figure-press{padding:4px 6px;border-radius:4px}.replay-figure li>:not(.figure-press){margin:4px 6px}.figure-value{padding:6px 10px;border:1px solid var(--line);border-left-width:4px;border-radius:4px;background:var(--ground,var(--page));font-family:var(--vscode-editor-font-family,monospace);font-size:14px;white-space:pre-wrap;overflow-wrap:anywhere}.replay-figure .figure-value.figure-gap{border-style:dashed}
.figure-lit .figure-value{border-color:var(--mark)}.replay-figure li.figure-lit::before{border-color:var(--vscode-contrastBorder,var(--vscode-button-background,#0e639c));background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff);font-weight:700}
.figure-machine{display:grid;grid-template-columns:52px minmax(0,1fr) 52px;margin:8px 0}.figure-machine svg{display:block;fill:none;stroke:var(--ink);stroke-width:1.5}.figure-machine svg polygon{fill:var(--ink);stroke:none}.figure-machine g:not(.figure-lit).figure-ahead{opacity:.45}.figure-machine g.figure-lit{stroke:var(--mark);stroke-width:3}.figure-machine g.figure-lit polygon{fill:var(--mark)}
.figure-state{display:flex;align-items:center;justify-content:center;box-sizing:border-box;height:36px;margin:0 0 12px;padding:0 8px;border:1px solid var(--line);border-radius:4px;background:var(--ground,var(--page));cursor:pointer}.figure-state:hover{--ground:var(--vscode-list-hoverBackground,var(--page))}.figure-state span{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;font-family:var(--vscode-editor-font-family,monospace);font-size:12px;line-height:16px;text-align:center;overflow-wrap:anywhere}.figure-state.figure-lit{border:2px solid var(--mark);font-weight:700;--ground:color-mix(in srgb,var(--mark) 20%,var(--page))}
.figure-change{font-family:var(--vscode-editor-font-family,monospace);font-size:12px;overflow-wrap:anywhere}.replay-figure li .figure-whole{font-size:12px}.replay-figure li:not(.figure-lit) .figure-whole{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip-path:inset(50%)}
.figure-choices{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.figure-choices button{min-height:32px;padding:4px 10px;border:2px solid transparent;font-family:var(--vscode-editor-font-family,monospace);white-space:pre-wrap;overflow-wrap:anywhere}.figure-choices button[data-mark]{border-color:var(--ink)}.figure-choices button[data-mark~=recorded]{border-color:var(--mark)}.figure-choices button[data-mark]{opacity:1}.replay-figure .figure-choices small{color:inherit;font-family:var(--vscode-font-family,system-ui)}.figure-answer .figure-press{padding:4px 6px}.figure-answer.figure-lit .figure-press{box-shadow:inset 4px 0 var(--mark)}
.replay-figure button[aria-pressed]{border:2px solid transparent}.replay-figure button[aria-pressed=true]{border-color:var(--mark);font-weight:700}.replay-figure li.figure-missing{color:var(--ink)}.replay-figure li.figure-missing::before{border-style:dashed}.figure-missing strong{font-weight:600}
.replay-figure .figure-chain li{padding:0 0 6px}.replay-figure .figure-chain li::before,.replay-figure .figure-chain li::after{content:none}.figure-chips{display:flex;flex-wrap:wrap;gap:4px}.figure-chips>*{padding:2px 8px;border:1px solid var(--line);border-radius:4px;background:var(--ground,var(--page));font-family:var(--vscode-editor-font-family,monospace);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}.figure-chips .figure-new{border-color:var(--ink);border-left-width:4px;font-weight:700}.figure-lit .figure-chips>*{border-color:var(--mark)}
.figure-ways strong{font-weight:600}.figure-ends{display:flex;justify-content:space-between;gap:12px;font-size:12px}.figure-ways .figure-lit .figure-change{font-weight:700}.figure-ways .figure-lit .figure-line::before{border-color:var(--ink)}.figure-line{position:relative;height:16px;margin:2px 0;overflow:hidden}.figure-line::before{content:"";position:absolute;inset:7px 6px auto 0;border-top:2px solid var(--line)}.figure-line::after{content:"";position:absolute;right:0;top:3px;border:5px solid transparent;border-left-color:var(--ink);border-right-width:0}.figure-line i{position:absolute;top:4px;width:8px;height:8px;box-sizing:border-box;border:2px solid var(--mark);border-radius:50%;background:var(--mark)}.figure-line i.figure-less{background:var(--page)}.figure-flowing .figure-line i{animation:figure-flow 4s linear infinite}@keyframes figure-flow{from{left:-8px}to{left:100%}}@media(prefers-reduced-motion:reduce){.figure-run{display:none}.figure-flowing .figure-line i{animation:none}}
/* The editor's own setting for reduced motion reaches a page as this class. */
.vscode-reduce-motion .figure-run{display:none}.vscode-reduce-motion .figure-flowing .figure-line i{animation:none}
@media(forced-colors:active){.replay-figure button[aria-pressed=true]{outline:2px solid Highlight}.figure-lit{outline:2px solid Highlight;outline-offset:-2px}}
`.trim()

/**
 * Draws the figures of a saved replay in the Learning summary and keeps them at the replay's one playhead.
 * Why: a figure explains with recorded values, so it must show the same moment as the application, the source and the debugger, also while the replay plays, goes back or crosses a gap. It has no moment of its own: pressing a row or a step gives the page's own click on a button that carries the moment, and the host's next message says where the figure stands.
 * A chat can save the figures again while the learner reads them or writes in the chat, so only the figures that changed are drawn again, and the keyboard's place goes to the same control of the new drawing by the page's own rules for a control that left.
 * Installed once by the Study page for each kind of replay, which receives this function as source text, so it reads nothing outside its arguments. Every text becomes a text node; no text of a record or a recording is ever read as markup.
 * @param container - The element the figures stand in.
 * @param carries - The `data-` field by which the page's click handler knows the moment of a press: an event of a history (`nodeHistorySequence`), or a time of a browser recording (`recordedMs`).
 * @param keyboard - The page's memory of the control the keyboard stands at, also while the learner is in another part of the editor, and its rule that places the focus of a control that left.
 * @param whenAnswered - Called after a guess when no question of the container is open any more.
 * @returns A function that shows the figures of a Study message, or none.
 * @example const showFigures = installReplayFigures(element('node-learning-figures'), 'nodeHistorySequence', { keyboardControl, moveFocusOf }); showFigures(message.replayFigures)
 */
export function installReplayFigures(
  container: HTMLElement,
  carries: 'nodeHistorySequence' | 'recordedMs',
  {
    keyboardControl,
    moveFocusOf,
  }: {
    keyboardControl: () => HTMLElement | undefined
    moveFocusOf: (
      leaving: Element,
      target: () => HTMLElement | null | undefined,
    ) => void
  },
  whenAnswered?: () => void,
): (view: ReplayFiguresView | undefined) => void {
  type Part = { element: HTMLElement; press: HTMLButtonElement }
  type DrawnBody = {
    body: HTMLElement
    parts: Part[]
    /** The element a table that does not fit scrolls in. */
    scroller?: HTMLElement
    /** What the line under the figure says besides how to move the replay. */
    note?: string
    /** Set for a figure that shows its recorded moment later than itself: it has no Back, no Next and no line about the playhead, which would lead there first. */
    isGuess?: true
    /** Says whether the learner has answered; given by a figure that asks. */
    isAnswered?: () => boolean
    /** Marks what else of the figure stands at the playhead than its parts. */
    follow?: (state: ReplayFigureState) => void
  }
  type DrawnFigure = Pick<
    DrawnBody,
    'follow' | 'isAnswered' | 'parts' | 'scroller'
  > & {
    /** What the figure was drawn from. */
    key: string
    element: HTMLElement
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
  /** Lets a button select a moment of the replay, or keeps it focusable without one, so the keyboard's place is never lost. */
  const aimAt = (
    button: HTMLButtonElement,
    sequence: number | undefined,
    selected?: number,
  ): void => {
    if (sequence === undefined) delete button.dataset[carries]
    else button.dataset[carries] = String(sequence)
    button.setAttribute(
      'aria-disabled',
      String(sequence === undefined || sequence === selected),
    )
  }
  /** Lets a path wrap behind a dot, a slash or an underscore of a name, and not inside a word or a number. */
  const wrappable = (path: string): (Node | string)[] =>
    path.split(/(?<=[./_])(?=[^\d])/).flatMap((piece) => [piece, draw('wbr')])
  /** Draws the button of a row or a step: what happens there, with its time and its line; without words of the chat these two name it. */
  const drawPress = ({
    label,
    when,
    wholePlace,
    sequence,
  }: {
    label?: string
    when: string
    wholePlace: string
    sequence?: number
  }): HTMLButtonElement => {
    const press = drawButton('figure-press')
    if (label === undefined) press.append(...wrappable(when))
    else press.append(label, ' ', draw('small', '', ...wrappable(when)))
    press.title = `Move the replay to ${when} (${wholePlace})`
    aimAt(press, sequence)
    return press
  }
  const drawValue = (
    element: HTMLElement,
    cell: { text: string; isGap?: true; isChanged?: true; hint?: string },
    changed = 'changed',
  ): HTMLElement => {
    element.textContent = cell.text === '' ? '(empty text)' : cell.text
    element.classList.toggle('figure-gap', cell.isGap === true)
    element.classList.toggle('figure-changed', cell.isChanged === true)
    if (cell.isChanged)
      element.append(draw('span', 'visually-hidden', ` (${changed})`))
    if (cell.hint !== undefined) element.title = cell.hint
    return element
  }
  // A table that does not fit is a named place of its own for the keyboard, which scrolls it with the arrow keys; one that fits is no tab stop.
  const markTabStop = (scroller: Element): void => {
    if (scroller.scrollWidth > scroller.clientWidth) {
      scroller.setAttribute('tabindex', '0')
      scroller.setAttribute('role', 'region')
    } else {
      scroller.removeAttribute('tabindex')
      scroller.removeAttribute('role')
    }
  }
  const scrollers = new ResizeObserver((entries) => {
    for (const { target } of entries) markTabStop(target)
  })

  const drawTraceTable = (
    figure: Extract<ReplayFigureView, { kind: 'trace-table' }>,
    titleId: string,
  ): DrawnBody => {
    const heads = figure.columns.map(({ label, fact }) => {
      const head = draw('th', '', label)
      head.scope = 'col'
      // The path names the value in the debugger, so it stands under a label that says it otherwise.
      if (fact !== label) head.append(draw('small', '', ...wrappable(fact)))
      return head
    })
    const corner = draw('th', '', 'Moment')
    corner.scope = 'col'
    const parts = figure.rows.map((row) => {
      const press = drawPress(row)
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
    const hasChange = figure.rows.some(({ cells }) =>
      cells.some((cell) => cell.isChanged),
    )
    return {
      body,
      parts,
      scroller: body,
      ...(hasChange
        ? {
            note: 'Bold: a recorded change since the row above, in the same function.',
          }
        : {}),
    }
  }
  const drawCarry = (
    figure: Extract<ReplayFigureView, { kind: 'carry' }>,
  ): DrawnBody => {
    const parts = figure.steps.map((step) => {
      const press = drawPress(step)
      const element = draw(
        'li',
        '',
        press,
        drawValue(draw('div', 'figure-value'), step.cell),
        ...(step.note === undefined ? [] : [draw('p', '', step.note)]),
        draw('small', '', ...wrappable(step.fact)),
      )
      return { element, press }
    })
    return {
      body: draw('ol', '', ...parts.map(({ element }) => element)),
      parts,
    }
  }
  /** Marks one thing a figure draws as standing at the playhead, or as still ahead of it. */
  const mark = (
    element: Element,
    { isLit, isAhead }: { isLit: boolean; isAhead: boolean },
  ): void => {
    element.classList.toggle('figure-lit', isLit)
    element.classList.toggle('figure-ahead', !isLit && isAhead)
  }
  /** Draws one element of a drawing with its attributes. @example drawShape('path', { d: 'M0 0H9' }) */
  const drawShape = (
    tag: 'svg' | 'g' | 'path' | 'polygon',
    attributes: Record<string, number | string>,
    ...children: Element[]
  ): SVGElement => {
    const shape = document.createElementNS('http://www.w3.org/2000/svg', tag)
    for (const [name, value] of Object.entries(attributes))
      shape.setAttribute(name, String(value))
    shape.append(...children)
    return shape
  }
  const drawStateMachine = (
    figure: Extract<ReplayFigureView, { kind: 'state-machine-replay' }>,
  ): DrawnBody => {
    const pitch = 48,
      middle = 18,
      gutter = 52
    /** Draws the whole value of a state whose label is shortened: seen at the event the replay stands at, and always there for a screen reader. */
    const drawWhole = (state: number | undefined): HTMLElement[] => {
      const { whole } = figure.states[state ?? -1] ?? {}
      return whole === undefined
        ? []
        : [draw('div', 'figure-value figure-whole', whole)]
    }
    const parts = figure.events.map((event) => {
      const press = drawPress(event)
      return {
        element: draw(
          'li',
          '',
          press,
          draw(
            'div',
            `figure-change${event.state === undefined ? ' figure-gap' : ''}`,
            event.change,
          ),
          ...drawWhole(event.state),
        ),
        press,
      }
    })
    const boxes = figure.states.map(({ label, whole = label }, place) => {
      const first = figure.events.findIndex((event) => event.state === place)
      const box = draw('div', 'figure-state', draw('span', '', label))
      box.title = `${whole} · first recorded at ${figure.events[first]?.when ?? ''}`
      // For the mouse alone: the list below has the same press for the keyboard.
      box.addEventListener('click', () => parts[first]?.press.click())
      return box
    })
    // An arrow down runs along the right side of the states, an arrow back up along the left one.
    const arrows = figure.moves.map(({ from, to, events }) => {
      const isDown = to > from
      // Each length of an arrow has a reach of its own, up to what the strip holds, so no two lie on each other.
      const reach =
        20 + Math.abs(to - from) * Math.min(9, 44 / (figure.states.length - 1))
      const x = (distance: number): number =>
        isDown ? distance : gutter - distance
      const leaves = from * pitch + middle + (isDown ? 5 : -5),
        arrives = to * pitch + middle + (isDown ? -5 : 5)
      return {
        isDown,
        events,
        shape: drawShape(
          'g',
          {},
          drawShape('path', {
            d: `M${x(1)} ${leaves}C${x(reach)} ${leaves} ${x(reach)} ${arrives} ${x(7)} ${arrives}`,
          }),
          drawShape('polygon', {
            points: `${x(1)},${arrives} ${x(9)},${arrives - 5} ${x(9)},${arrives + 5}`,
          }),
        ),
      }
    })
    const drawSide = (isDown: boolean): SVGElement =>
      drawShape(
        'svg',
        { width: gutter, height: figure.states.length * pitch - 12 },
        ...arrows
          .filter((arrow) => arrow.isDown === isDown)
          .map(({ shape }) => shape),
      )
    const drawing = draw('div', 'figure-machine')
    drawing.append(drawSide(false), draw('div', '', ...boxes), drawSide(true))
    // The list under it says every state and every change in words.
    drawing.setAttribute('aria-hidden', 'true')
    return {
      body: draw(
        'div',
        '',
        drawing,
        draw('ol', '', ...parts.map(({ element }) => element)),
      ),
      parts,
      note: `The states are the recorded values of ${figure.fact}. An arrow leads from one stop to the next; a state between two stops is not recorded.`,
      follow: ({ current, reached }): void => {
        boxes.forEach((box, state) =>
          mark(box, {
            isLit: current.some(
              (event) => figure.events[event]?.state === state,
            ),
            isAhead:
              figure.events.findIndex((event) => event.state === state) >=
              reached,
          }),
        )
        for (const { shape, events } of arrows)
          mark(shape, {
            isLit: events.some((event) => current.includes(event)),
            isAhead: (events[0] ?? 0) >= reached,
          })
      },
    }
  }
  /** Asks first and shows the recorded value once the reader chose: what they chose stays in this page alone, is sent nowhere and is gone with the page. */
  const drawBets = (
    figure: Extract<ReplayFigureView, { kind: 'place-your-bets' }>,
  ): DrawnBody => {
    const press = drawPress({
      ...figure.answer,
      label: 'See it in the replay',
    })
    const answer = draw(
      'div',
      'figure-answer',
      press,
      draw('div', 'figure-value', figure.choices[figure.recorded] ?? ''),
      draw('small', '', ...wrappable(figure.fact)),
    )
    const again = drawButton('', 'Guess again')
    const hidden = draw('div', '', answer, again)
    const verdict = draw('p')
    verdict.setAttribute('role', 'status')
    const buttons = figure.choices.map((choice) =>
      drawButton('', choice === '' ? '(empty text)' : choice),
    )
    /** Shows what follows from a choice, or the question again without one. */
    const show = (chosen: number | undefined): void => {
      buttons.forEach((button, index) => {
        const words = [
          ...(chosen === index ? ['your guess'] : []),
          ...(chosen !== undefined && index === figure.recorded
            ? ['recorded']
            : []),
        ]
        button.querySelector('small')?.remove()
        delete button.dataset.mark
        if (words.length > 0) {
          button.dataset.mark = words.join(' ')
          button.append(' ', draw('small', '', words.join(', ')))
        }
        button.setAttribute('aria-disabled', String(chosen !== undefined))
      })
      const isRight = chosen === figure.recorded
      verdict.textContent =
        chosen === undefined
          ? ''
          : `${isRight ? 'Right.' : 'Not this time.'} The recording holds ${figure.choices[figure.recorded] ?? ''}. ${figure.reason}`
      hidden.hidden = chosen === undefined
    }
    buttons.forEach((button, index) =>
      button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') === 'true') return
        show(index)
        if (drawn.every(({ isAnswered }) => isAnswered?.() ?? true))
          whenAnswered?.()
      }),
    )
    again.addEventListener('click', () => {
      show(undefined)
      buttons[0]?.focus()
    })
    show(undefined)
    const question = draw('p', '', draw('strong', '', figure.question))
    const choices = draw('div', 'figure-choices', ...buttons)
    question.id = `${container.id}-${figure.id}-question`
    choices.setAttribute('role', 'group')
    choices.setAttribute('aria-labelledby', question.id)
    return {
      body: draw('div', '', question, choices, verdict, hidden),
      parts: [{ element: answer, press }],
      isGuess: true,
      isAnswered: () => !hidden.hidden,
      note: 'Choose an answer first; the recorded one comes after it. Your answer is not saved.',
    }
  }
  /** Shows one scenario at a time over the same lines of code. The reader turns to one with its button, and the figure turns to the one the replay comes to; neither moves the other. */
  const drawScenarios = (
    figure: Extract<ReplayFigureView, { kind: 'scenario-switch' }>,
  ): DrawnBody => {
    const panels = figure.scenarios.map(({ given, passes }) => {
      const parts: Part[] = []
      const items = figure.lines.map(({ label, place, fact }, line) => {
        const pass = passes.find((passed) => passed.line === line)
        if (!pass)
          return draw(
            'li',
            'figure-missing',
            draw('strong', '', label),
            draw('small', '', ...wrappable(place)),
            draw('p', 'figure-gap', figure.noStop),
          )
        const press = drawPress({ ...pass, label })
        const element = draw('li', '', press)
        if (pass.cell)
          element.append(
            drawValue(
              draw('div', 'figure-value'),
              pass.cell,
              'another value than in another scenario',
            ),
            draw('small', '', ...wrappable(fact ?? '')),
          )
        parts.push({ element, press })
        return element
      })
      const panel = draw(
        'div',
        '',
        draw('p', '', 'Given ', draw('code', '', given)),
        draw('ol', '', ...items),
      )
      return { panel, parts }
    })
    const buttons = figure.scenarios.map(({ label }) => drawButton('', label))
    const turnTo = (scenario: number): void => {
      const held = keyboardControl()
      const isLeaving = panels.some(
        ({ panel }, index) =>
          index !== scenario && held !== undefined && panel.contains(held),
      )
      panels.forEach(({ panel }, index) => {
        panel.hidden = index !== scenario
        buttons[index]?.setAttribute('aria-pressed', String(!panel.hidden))
      })
      // What held the keyboard is gone from the page, so the button of what took its place holds it.
      if (held && isLeaving) moveFocusOf(held, () => buttons[scenario])
    }
    buttons.forEach((button, scenario) =>
      button.addEventListener('click', () => turnTo(scenario)),
    )
    turnTo(0)
    const bar = draw('div', 'figure-bar figure-scenarios', ...buttons)
    bar.setAttribute('role', 'group')
    bar.setAttribute('aria-label', 'Scenario')
    const scenarioOf = panels.flatMap(({ parts }, scenario) =>
      parts.map(() => scenario),
    )
    const hasOther = figure.scenarios.some(({ passes }) =>
      passes.some(({ cell }) => cell?.isChanged),
    )
    let stoodAt: { part: number; selected: number | undefined } | undefined
    return {
      body: draw('div', '', bar, ...panels.map(({ panel }) => panel)),
      parts: panels.flatMap(({ parts }) => parts),
      note: `${hasOther ? 'Bold: another value than in another scenario. ' : ''}Every scenario ran in this recording.`,
      follow: ({ current: [part], selected }): void => {
        // Only a move of the replay turns the figure: the reader may look at another scenario while it stands, also when the same moment is shown again, as after a hidden pane.
        if (part === undefined) {
          if (selected !== stoodAt?.selected) stoodAt = undefined
          return
        }
        if (part !== stoodAt?.part) turnTo(scenarioOf[part] ?? 0)
        stoodAt = { part, selected }
      },
    }
  }
  /** Draws what a thing holds after an operation: one chip for each member, or its value as one. Called by {@link drawChain}. */
  const drawMembers = ({
    members,
    more,
    cell,
  }: Extract<
    ReplayFigureView,
    { kind: 'operation-state-chain' }
  >['states'][number]): HTMLElement[] => {
    if (!members) return [drawValue(draw('span'), cell)]
    const chips = members.map(({ name, text, isNew }) =>
      draw(
        'span',
        isNew ? 'figure-new' : '',
        `${name === undefined ? '' : `${name}: `}${text}`,
        ...(isNew ? [draw('span', 'visually-hidden', ' (new)')] : []),
      ),
    )
    if (more !== undefined)
      chips.push(draw('span', 'figure-gap', `and ${more} more`))
    return chips.length > 0 ? chips : [draw('span', 'figure-gap', 'empty')]
  }
  /** Draws one thing after each operation: the operation beside its arrow, what the thing holds then as one chip for each member. */
  const drawChain = (
    figure: Extract<ReplayFigureView, { kind: 'operation-state-chain' }>,
  ): DrawnBody => {
    const parts = figure.states.map((state) => {
      const { operation, note, notCompared } = state
      const press = drawPress({ ...state, label: operation })
      if (operation !== undefined) {
        const arrow = draw('span', '', '↓ ')
        arrow.setAttribute('aria-hidden', 'true')
        press.prepend(arrow)
      }
      const element = draw(
        'li',
        '',
        press,
        draw('div', 'figure-chips', ...drawMembers(state)),
        ...(notCompared === undefined ? [] : [draw('small', '', notCompared)]),
        ...(note === undefined ? [] : [draw('p', '', note)]),
      )
      return { element, press }
    })
    const hasNew = figure.states.some(({ members }) =>
      members?.some(({ isNew }) => isNew),
    )
    return {
      body: draw('ol', 'figure-chain', ...parts.map(({ element }) => element)),
      parts,
      note: `Each state is the recorded value of ${figure.fact}.${hasNew ? ' Bold: not so in the state before.' : ''}`,
    }
  }
  /** Draws how much goes which way: dots on a line for each way, in proportion to the recorded counts, which move only when the reader lets them. */
  const drawFlow = (
    figure: Extract<ReplayFigureView, { kind: 'flow-dots' }>,
  ): DrawnBody => {
    const parts = figure.ways.map((way) => {
      const { from, to, label, count, dots, fact } = way
      const press = drawPress({ ...way, label: label ?? `${from} → ${to}` })
      const hasLess = dots === 0 && count !== '0'
      const line = draw(
        'div',
        'figure-line',
        ...Array.from({ length: hasLess ? 1 : dots }, (_, place) => {
          const dot = draw('i', hasLess ? 'figure-less' : '')
          dot.style.left = `${place * 11}px`
          // While they move, the dots of a way stand evenly over its line, so the way with more of them is the denser one.
          dot.style.animationDelay = `${(-4 * place) / Math.max(1, dots)}s`
          return dot
        }),
      )
      line.setAttribute('aria-hidden', 'true')
      const element = draw(
        'li',
        '',
        press,
        draw(
          'div',
          'figure-ends',
          draw('strong', '', from),
          draw('strong', '', to),
        ),
        line,
        draw('div', 'figure-change', `${figure.unit}: ${count}`),
        draw('small', '', ...wrappable(fact)),
      )
      return { element, press }
    })
    const run = drawButton('figure-run', 'Let it flow')
    run.setAttribute('aria-pressed', 'false')
    const body = draw(
      'div',
      'figure-ways',
      draw('p', 'figure-bar', run),
      draw('ol', 'figure-chain', ...parts.map(({ element }) => element)),
    )
    run.addEventListener('click', () => {
      const isFlowing = body.classList.toggle('figure-flowing')
      run.setAttribute('aria-pressed', String(isFlowing))
    })
    const hasLess = figure.ways.some(
      ({ dots, count }) => dots === 0 && count !== '0',
    )
    return {
      body,
      parts,
      note: `${figure.perDot === 1 ? `One dot for each of the ${figure.unit}.` : `One dot for every ${figure.perDot} ${figure.unit}, rounded${hasLess ? '; an empty dot is less than half of that' : ''}.`} How fast they move says nothing about time.`,
    }
  }
  const drawBody = (
    figure: Exclude<ReplayFigureView, { kind: 'notice' }>,
    titleId: string,
  ): DrawnBody => {
    switch (figure.kind) {
      case 'trace-table':
        return drawTraceTable(figure, titleId)
      case 'carry':
        return drawCarry(figure)
      case 'state-machine-replay':
        return drawStateMachine(figure)
      case 'place-your-bets':
        return drawBets(figure)
      case 'scenario-switch':
        return drawScenarios(figure)
      case 'operation-state-chain':
        return drawChain(figure)
      case 'flow-dots':
        return drawFlow(figure)
    }
  }
  // Counts the drawings, so a title that is drawn again beside figures that stay has an id of its own.
  let drawings = 0
  const drawFigure = (figure: ReplayFigureView, key: string): DrawnFigure => {
    const title = draw('strong', '', figure.title)
    title.id = `${container.id}-${drawings++}`
    const caption = draw('figcaption', '', title)
    if (figure.point !== undefined) caption.append(draw('p', '', figure.point))
    const element = draw('figure', 'replay-figure', caption)
    element.dataset.figure = figure.id
    element.setAttribute('aria-labelledby', title.id)
    // A figure of a newer Codebook, or one that no longer fits, says so in its place.
    if (figure.kind === 'notice') {
      element.append(draw('p', 'muted', figure.notice))
      return { key, element, parts: [] }
    }
    const {
      body,
      parts,
      isGuess,
      isAnswered,
      note,
      scroller,
      follow: followBody,
    } = drawBody(figure, title.id)
    for (const part of parts) part.element.dataset.figurePart = ''
    if (isGuess) {
      element.append(body, draw('small', '', note ?? ''))
      return { key, element, parts, isAnswered, follow: followBody }
    }
    const back = drawButton('', 'Back'),
      next = drawButton('', 'Next'),
      now = draw('span', 'figure-now')
    element.append(
      draw('p', 'figure-bar', back, next, now),
      body,
      draw(
        'small',
        '',
        `Values come from the recording. Press ${/^[aeiou]/.test(figure.part) ? 'an' : 'a'} ${figure.part} to move the replay there.${note === undefined ? '' : ` ${note}`}`,
      ),
    )
    return {
      ...{ key, element, parts, scroller },
      follow: followBody,
      bar: { back, next, now },
    }
  }
  /** Marks where the replay's playhead stands in a figure, on what is drawn already, so a move keeps the keyboard's place and the scroll position. */
  const follow = (
    { parts, bar, follow: followBody }: DrawnFigure,
    state: ReplayFigureState | undefined,
  ): void => {
    if (!state) return
    parts.forEach(({ element, press }, index) => {
      const isCurrent = state.current.includes(index)
      mark(element, { isLit: isCurrent, isAhead: index >= state.reached })
      if (isCurrent) press.setAttribute('aria-current', 'step')
      else press.removeAttribute('aria-current')
      const moment = press.dataset[carries]
      aimAt(
        press,
        moment === undefined ? undefined : Number(moment),
        state.selected,
      )
    })
    followBody?.(state)
    if (!bar) return
    aimAt(bar.back, state.previous)
    aimAt(bar.next, state.next)
    if (bar.now.textContent !== state.now) bar.now.textContent = state.now
  }

  let drawn: DrawnFigure[] = []
  /** Lists what the keyboard can stand on in a figure: its buttons and its table's scroller. */
  const controlsOf = ({ element }: DrawnFigure): HTMLElement[] =>
    Array.from(element.querySelectorAll<HTMLElement>('button,.figure-scroll'))
  /** Names the figure's control the keyboard stands at by what stays the same in a new drawing: the figure's id and the control's place in it. */
  const keyboardPlace = ():
    | { control: HTMLElement; id: string | undefined; place: number }
    | undefined => {
    const control = keyboardControl()
    const figure =
      control && drawn.find(({ element }) => element.contains(control))
    return figure
      ? {
          control,
          id: figure.element.dataset.figure,
          place: controlsOf(figure).indexOf(control),
        }
      : undefined
  }
  /** Finds the control at a place in what is drawn now. A table that fits now is no tab stop, so its first row stands in for its scroller. */
  const controlAt = (
    id: string | undefined,
    place: number,
  ): HTMLElement | null | undefined => {
    const figure = drawn.find(({ element }) => element.dataset.figure === id)
    const control = figure && controlsOf(figure)[place]
    return control?.matches('button,[tabindex]')
      ? control
      : control?.querySelector('button')
  }
  /** Draws the figures that are new or changed, and leaves the others as they stand. A table keeps its scroll position in a new drawing too. */
  const redraw = (figures: readonly ReplayFigureView[]): void => {
    const held = keyboardPlace()
    const scrolledTo = new Map(
      drawn.map(({ element, scroller }) => [
        element.dataset.figure,
        scroller?.scrollLeft ?? 0,
      ]),
    )
    const leaving = drawn
    drawn = figures.map((figure) => {
      const key = JSON.stringify(figure)
      const place = leaving.findIndex((one) => one.key === key)
      const [same] = place < 0 ? [] : leaving.splice(place, 1)
      return same ?? drawFigure(figure, key)
    })
    // These leave first, so that a figure that stays is not moved, which would take its focus and its scroll position.
    for (const { element, scroller } of leaving) {
      element.remove()
      if (scroller) scrollers.unobserve(scroller)
    }
    drawn.forEach(({ element, scroller }, index) => {
      const standsHere = container.children[index] ?? null
      if (standsHere === element) return
      container.insertBefore(element, standsHere)
      if (!scroller) return
      // Measured at once: a scroller takes the focus only as a tab stop.
      markTabStop(scroller)
      scroller.scrollLeft = scrolledTo.get(element.dataset.figure) ?? 0
      scrollers.observe(scroller)
    })
    if (held && document.activeElement !== held.control)
      moveFocusOf(held.control, () => controlAt(held.id, held.place))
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
  return (view): void => {
    const figures = view?.figures ?? []
    const key = JSON.stringify(figures)
    // The same figures stay as they are drawn; only their state moves.
    if (key !== drawnKey) {
      drawnKey = key
      redraw(figures)
    }
    drawn.forEach((figure, index) => follow(figure, view?.states[index]))
  }
}
