import { randomUUID } from 'node:crypto'

import type * as vscode from 'vscode'
import type { z } from 'zod'

import { UNPLACED_IFRAME_HEIGHT_PX } from '../constants'
import { webviewFocusReceiptSchema } from '../webviewFocusSchemas'

import { settledWithin } from './settledWithin'

/** An editor pane whose document answers an inspection. */
type InspectablePane = Pick<vscode.WebviewPanel, 'visible' | 'onDidDispose'> & {
  webview: Pick<vscode.Webview, 'html' | 'onDidReceiveMessage' | 'postMessage'>
}

/** What a pane's document answers of itself. */
type PaneObservation = Pick<
  z.infer<typeof webviewFocusReceiptSchema>,
  'focused' | 'height' | 'windowHeight'
>

/** How high a pane is drawn, and the window it stands in, in the pixels each of them counts. */
export interface PaneSize {
  heightPx: number
  windowPx: number
}

/**
 * Reads actual owned-document keyboard focus before automatic Application retirement; {@link WorkspaceClosing.closeApplicationPaneOfEndedRun} calls it without revealing the pane.
 *
 * @param panel - The existing owned pane, whose current document must answer this request.
 * @param timeoutMs - The maximum wait for both delivery and the scoped document receipt.
 * @returns
 * - `true` or `false` when the same visible document confirms its keyboard focus.
 * - `undefined` when delivery, receipt, visibility or document lifetime cannot be confirmed.
 * @example
 * await readWebviewFocus(panel, 1_000) // => false while an outside input holds the keyboard
 */
export async function readWebviewFocus(
  panel: InspectablePane,
  timeoutMs: number,
): Promise<boolean | undefined> {
  return (await inspectVisiblePane(panel, timeoutMs))?.focused
}

/**
 * Reads how high a pane's document is drawn; {@link StudyWorkspace} asks before and after the bottom panel opens, because no API tells whether that panel was open already.
 * @param panel - The pane; a document that is still loading answers once it runs.
 * @param timeoutMs - The maximum wait for the answer.
 * @returns The height with the window's own; `undefined` for a hidden, closed or silent pane, and for a document that still has {@link UNPLACED_IFRAME_HEIGHT_PX}. A pane that is really that high reads as silent too: its caller then claims nothing.
 * @example await readWebviewSize(panel, 500) // => { heightPx: 620, windowPx: 1_080 }
 */
export async function readWebviewSize(
  panel: InspectablePane,
  timeoutMs: number,
): Promise<PaneSize | undefined> {
  const seen = await inspectVisiblePane(panel, timeoutMs)
  return seen && seen.height !== UNPLACED_IFRAME_HEIGHT_PX
    ? { heightPx: seen.height, windowPx: seen.windowHeight }
    : undefined
}

/** Asks a visible pane's document what it observes; the shared step of {@link readWebviewFocus} and {@link readWebviewSize}. */
async function inspectVisiblePane(
  panel: InspectablePane,
  timeoutMs: number,
): Promise<PaneObservation | undefined> {
  try {
    // A hidden pane supplies no current document observation.
    if (!panel.visible) return undefined
    return await inspectFocusDocument(panel, timeoutMs)
  } catch {
    // Inspection is a courtesy: unavailable transport keeps the caller's established fallback.
    return undefined
  }
}

/**
 * Owns one scoped receipt and its bounded transport lifetime; {@link inspectVisiblePane} calls it for a visible pane.
 * @param timeoutMs - The shared budget for delivery and document observation.
 * @returns The confirmed observation, or `undefined` for an unconfirmed lifecycle.
 * @example await inspectFocusDocument(panel, 1_000) // => { focused: true, height: 620, windowHeight: 1_080 } for its focused document
 */
async function inspectFocusDocument(
  panel: InspectablePane,
  timeoutMs: number,
): Promise<PaneObservation | undefined> {
  const requestId = randomUUID(),
    documentHtml = panel.webview.html
  let observation: PaneObservation | undefined,
    disposed = false,
    delivered = false,
    received = (): void => {}
  const receipt = new Promise<void>((resolve) => {
    received = resolve
  })
  const messages = panel.webview.onDidReceiveMessage((value: unknown) => {
    const parsed = webviewFocusReceiptSchema.safeParse(value)
    // Only this inspection's prepared-shaped receipt is an observation; focus-operation receipts are ignored.
    if (
      !parsed.success ||
      parsed.data.requestId !== requestId ||
      parsed.data.phase !== 'prepared'
    )
      return
    observation = parsed.data
    received()
  })
  let disposal: vscode.Disposable | undefined
  try {
    disposal = panel.onDidDispose(() => {
      disposed = true
      received()
    })
    const delivery = Promise.resolve(
      panel.webview.postMessage({
        type: 'codebook-focus',
        phase: 'inspect',
        requestId,
      }),
    ).then((accepted) => {
      delivered = accepted
      // Refused delivery owes no document receipt.
      if (!accepted) received()
    })
    const observed = await settledWithin(
      Promise.all([delivery, receipt]),
      timeoutMs,
    )
    // A hidden, closed or replaced document cannot authorize retirement keyboard effects.
    if (
      !hasConfirmedInspection(observed, delivered, disposed) ||
      !isCurrentInspectionDocument(panel, documentHtml)
    )
      return undefined
    return observation
  } finally {
    messages.dispose()
    disposal?.dispose()
  }
}

/**
 * Requires a delivered receipt from a surviving pane; {@link inspectFocusDocument} uses it after its wait.
 * @returns `true` only when neither transport nor disposal invalidates the observation.
 * @example hasConfirmedInspection(true, true, false) // => true
 */
function hasConfirmedInspection(
  observed: boolean,
  delivered: boolean,
  disposed: boolean,
): boolean {
  return observed && delivered && !disposed
}

/**
 * Rejects a reply whose visible document was replaced; {@link inspectFocusDocument} checks it before returning focus.
 * @param documentHtml - The exact document at inspection entry.
 * @returns `true` while that same document is visible.
 * @example isCurrentInspectionDocument(panel, oldHtml) // => false after replacement
 */
function isCurrentInspectionDocument(
  panel: InspectablePane,
  documentHtml: string,
): boolean {
  return panel.visible && panel.webview.html === documentHtml
}
