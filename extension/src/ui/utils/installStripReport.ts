import type { StripSize } from '../../studyWorkspace/replayPanelHeight'

/** The heights the strip of a replay's controls aims at, from {@link STUDY_UI_OPTIONS}. */
interface StripAims {
  /** The room for one sentence under the controls: a refused move, or how to see the values. */
  sentencePx: number
  /** The height the page should not have more of, and with marks of operations above the timeline. */
  limitPx: number
  limitWithMarksPx: number
}

/**
 * Lets the page of the bottom panel tell the host how high it is drawn and how high the replay's controls need it, because the editor tells an extension neither; {@link ReplayPanelHeight} makes the panel that high.
 * Called once by the page, and self-contained because the page receives it as source text. A report goes out after each Study message, and by itself when the panel or the controls change their size.
 * @param api - The page's way to the host.
 * @param transport - The part of the page with the replay's controls.
 * @param aims - The heights to aim at.
 * @param settledOpen - Names the open of a replay that finished loading; nothing while none is shown or one still loads, whose controls are not all there.
 * @returns The report, for the page to send after a message is drawn.
 * @example
 * const reportStrip = installStripReport(api, transport, options.strip, () => '3')
 * reportStrip() // { type: 'strip-size', heightPx: 258, widthPx: 1300, replay: { open: '3', neededPx: 76, roomyPx: 98, limitPx: 145 } }
 */
export function installStripReport(
  api: { postMessage(message: StripSize & { type: 'strip-size' }): unknown },
  transport: HTMLElement,
  aims: StripAims,
  settledOpen: () => string | undefined,
): () => void {
  /** Measures how far the question of a replay that waits for a press stands above the controls; 0 while none is asked. */
  const askedPx = (): number => {
    const question = document.getElementById('awaited-replay')
    return question?.checkVisibility()
      ? Math.max(
          0,
          transport.getBoundingClientRect().top -
            question.getBoundingClientRect().top,
        )
      : 0
  }
  /** Measures from the page's top edge to the lowest of some controls that are drawn, with the page's own edges. */
  const heightDownTo = (selector: string): number => {
    const top = transport.getBoundingClientRect().top - askedPx(),
      { paddingTop, paddingBottom } = getComputedStyle(document.body)
    const bottoms = Array.from(transport.querySelectorAll(selector))
      .filter((control) => control.checkVisibility())
      .map((control) => control.getBoundingClientRect().bottom - top)
    return Math.ceil(
      Math.max(0, ...bottoms) +
        Number.parseFloat(paddingTop) +
        Number.parseFloat(paddingBottom),
    )
  }
  /** Says what the controls need. A sentence below them is no control: it gets its room where there is some, and can be read by scrolling. */
  const measureReplay = (open: string): StripSize['replay'] => {
    const neededPx = heightDownTo('button,input,summary'),
      rowsPx = heightDownTo(
        ':is(.playback-row,.playback-status-row) :is(button,input,summary)',
      ),
      marks = transport.querySelector('.operation-mark'),
      limitPx = marks?.checkVisibility() ? aims.limitWithMarksPx : aims.limitPx
    return {
      open,
      neededPx,
      roomyPx: Math.max(neededPx, rowsPx + aims.sentencePx),
      limitPx: Math.ceil(limitPx + askedPx()),
    }
  }
  const report = (): void => {
    const open = settledOpen()
    api.postMessage({
      type: 'strip-size',
      heightPx: window.innerHeight,
      widthPx: window.innerWidth,
      ...(open === undefined ? {} : { replay: measureReplay(open) }),
    })
  }
  window.addEventListener('resize', report)
  new ResizeObserver(report).observe(transport)
  return report
}
