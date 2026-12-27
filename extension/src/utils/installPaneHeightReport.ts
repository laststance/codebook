/** What a pane's page tells when it gets another height; {@link isPaneHeightReport} reads it. */
interface PaneHeightReport {
  type: 'pane-height'
  heightPx: number
}

/**
 * Lets the page of the Application pane tell the host that it is drawn at another height, because the editor tells an extension nothing when the bottom panel below the pane opens, closes or is moved; {@link ReplayPanelHeight.notePaneHeight} then looks at the pane.
 * Called once by each page the pane can show, and self-contained because the page receives it as source text. A pane that only gets wider or narrower tells nothing.
 * @param api - The page's way to the host.
 * @example `(${installPaneHeightReport.toString()})(api)` // { type: 'pane-height', heightPx: 630 } at once and at each new height
 */
export function installPaneHeightReport(api: {
  postMessage(message: PaneHeightReport): unknown
}): void {
  let toldPx: number | undefined
  const report = (): void => {
    if (window.innerHeight === toldPx) return
    toldPx = window.innerHeight
    api.postMessage({ type: 'pane-height', heightPx: toldPx })
  }
  window.addEventListener('resize', report)
  report()
}

/** Says whether a pane's message tells of a new height. @example isPaneHeightReport({ type: 'ready' }) // => false */
export function isPaneHeightReport(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    'type' in message &&
    message.type === 'pane-height'
  )
}
