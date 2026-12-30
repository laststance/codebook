import type {
  ExtensionStopContext,
  ExtensionSurfaceKind,
} from '../chromeExtensionContracts'
import { extensionObservationResult } from '../chromeExtensionObservation'
import type { StopNumber } from '../domainTypes'
import type { ChromeExtensionPhase, ChromeExtensionView } from '../runtime'

import { classifyChromeExtensionFailure } from './classifyChromeExtensionFailure'
import { extensionContextLabel } from './extensionContextLabel'

/** The fixed next-step line of a failure: pre-launch refusals, refused clicks and ended runs each have their own. */
export type ChromeExtensionFailureKind =
  'before-launch' | 'refused-click' | 'ended'

/** What the status texts are computed from; the run fills it from its view. */
export type ChromeExtensionStatusInput = {
  phase: ChromeExtensionPhase
  /** What builds the extension while `phase` is `building`: `WXT 0.21.4` or `script build`. */
  buildingWith?: string
  /** Whether the editor's box waits for a value that the learner types. */
  asksForValue?: true
  surfaceKind: ExtensionSurfaceKind
  clicksDeclared: number
  clicksPerformed: number
  /** Title of the click a call has dispatched and whose work goes on, or of the last performed click when no further click waits. */
  dispatchedClickTitle?: string
  /** Whether that click's work goes on, as between two stops of one drag: it is not performed yet. */
  isClickGoingOn?: boolean
  /** The declared pause the run stands at, when `phase` is `paused`. */
  pause?: { stopIndex: StopNumber; context: ExtensionStopContext }
  stopsDeclared: number
  stopsNotReached: number
  /** How the observation read, once completed. */
  observationResult?: 'changed' | 'unchanged' | 'missing' | 'unavailable'
  /** The refusal sentence of a failed run. */
  failureSentence?: string
  failureKind?: ChromeExtensionFailureKind
}

/** The two texts of one state: the status item's and the viewport's phase element. */
type ChromeExtensionStatusText = {
  statusItem: string
  viewportPhase: string
}

const FAILURE_NEXT_STEP: Record<ChromeExtensionFailureKind, string> = {
  'before-launch': 'The chat can explain this part from source.',
  'refused-click': 'Nothing was clicked; ask the chat to retry or stop.',
  ended: 'Start a new run to try again.',
}

/**
 * Gives the fixed next-step line of a failure kind, for the viewport's failure state that shows the sentence and the line apart.
 * @param kind - The failure kind.
 * @returns The line.
 * @example chromeExtensionFailureNextStep('ended') // => 'Start a new run to try again.'
 */
export function chromeExtensionFailureNextStep(
  kind: ChromeExtensionFailureKind,
): string {
  return FAILURE_NEXT_STEP[kind]
}

/**
 * Words a failure for the viewport and the status item: the refusal sentence, then its fixed next-step line.
 * Called by {@link describeChromeExtensionStatus} for a failed run and by the run for a refused click that leaves it `ready`.
 * @param sentence - The refusal sentence of the {@link StudyError}.
 * @param kind - Which next-step line follows.
 * @returns `<sentence> <next step>`.
 * @example
 * describeChromeExtensionFailure('A click is still in progress.', 'refused-click')
 * // => 'A click is still in progress. Nothing was clicked; ask the chat to retry or stop.'
 */
export function describeChromeExtensionFailure(
  sentence: string,
  kind: ChromeExtensionFailureKind,
): string {
  return `${sentence} ${FAILURE_NEXT_STEP[kind]}`
}

const FIXED_LIVE_PHASE_TEXT: Partial<Record<ChromeExtensionPhase, string>> = {
  starting: 'Installing extension…',
  launching: 'Installing extension…',
  installing: 'Installing extension…',
  'starting-server': "Starting the extension's server…",
  waking: 'Waiting for the service worker…',
  arming: 'Setting stops…',
  opened: 'The extension opens…',
  observing: 'Reading the result…',
}

/** The text of the preparation phases and `ready`, shared by both outputs. */
function describeLivePhase(input: ChromeExtensionStatusInput): string {
  if (input.asksForValue) return 'Waiting for the value that you type…'
  const fixed = FIXED_LIVE_PHASE_TEXT[input.phase]
  if (fixed !== undefined) return fixed
  if (input.phase === 'building') {
    return `Building the extension${input.buildingWith === undefined ? '' : ` (${input.buildingWith})`}…`
  }
  if (input.phase === 'opening' || input.phase === 'attaching') {
    // Attaching the debugger is part of the surface's opening for the learner.
    return input.surfaceKind === 'content-script'
      ? 'Opening the content script host page…'
      : `Opening the extension ${input.surfaceKind}…`
  }
  if (input.phase === 'paused') {
    return input.pause === undefined
      ? 'Paused'
      : `Paused at stop ${input.pause.stopIndex} of ${input.stopsDeclared} · ${extensionContextLabel(input.pause.context)}`
  }
  return describeReady(input)
}

/** The `ready` text: waiting for the next action, or the action that was just dispatched. */
function describeReady(input: ChromeExtensionStatusInput): string {
  if (input.dispatchedClickTitle !== undefined) {
    const which = `"${input.dispatchedClickTitle}" (${input.clicksPerformed} of ${input.clicksDeclared})`
    return input.isClickGoingOn ? `Performing ${which}…` : `Performed ${which}`
  }
  if (input.clicksDeclared === 0) return 'The extension has opened'
  return `Waiting for chat · next action ${input.clicksPerformed + 1} of ${input.clicksDeclared}`
}

/**
 * Words the phase of a chrome-extension run for the status item and the Application view's phase element.
 * Called by the run after every change of its view; the viewport receives `viewportPhase`, the status bar `statusItem`. The word `complete` never stands alone and no text offers a save action.
 * @param input - The phase and progress of the run.
 * @returns Both texts; they differ only for a completed run.
 * @example
 * describeChromeExtensionStatus({ phase: 'ready', surfaceKind: 'popup', clicksDeclared: 2, clicksPerformed: 0, stopsDeclared: 1, stopsNotReached: 1 })
 * // => { statusItem: 'Waiting for chat · next action 1 of 2', viewportPhase: 'Waiting for chat · next action 1 of 2' }
 */
export function describeChromeExtensionStatus(
  input: ChromeExtensionStatusInput,
): ChromeExtensionStatusText {
  if (input.phase === 'failed') {
    const text = describeChromeExtensionFailure(
      input.failureSentence ?? 'The run failed.',
      input.failureKind ?? 'ended',
    )
    return { statusItem: text, viewportPhase: text }
  }
  if (input.phase === 'completed') {
    const stops = `stops ${input.stopsDeclared - input.stopsNotReached}/${input.stopsDeclared}`
    const result = `result ${input.observationResult ?? 'unavailable'}`
    return {
      statusItem: `Run finished · ${stops} · ${result}`,
      viewportPhase:
        input.clicksDeclared === 0
          ? `${stops} · ${result}`
          : `actions ${input.clicksPerformed}/${input.clicksDeclared} · ${stops} · ${result}`,
    }
  }
  const text = describeLivePhase(input)
  return { statusItem: text, viewportPhase: text }
}

/**
 * Names the action that goes on, or the last one until its result is read.
 * Called by {@link describeChromeExtensionViewStatus}.
 * @param view - The run's current view.
 * @param clickTitles - The declared click titles in order.
 * @returns How many actions the text counts, and the title of the named one with whether its work goes on; the count alone while the run waits for the next.
 * @example namedClickOf(view, ['Move Tea']) // => { clicksPerformed: 1, dispatchedClickTitle: 'Move Tea', isClickGoingOn: true }
 */
function namedClickOf(
  { procedure, phase, lastClick }: ChromeExtensionView,
  clickTitles: readonly string[],
): Pick<
  ChromeExtensionStatusInput,
  'clicksPerformed' | 'dispatchedClickTitle' | 'isClickGoingOn'
> {
  const { clicksPerformed, clicksDeclared, clickInFlight } = procedure
  const isClickGoingOn =
    clickInFlight !== undefined || procedure.clickWorkPending === true
  const isLastDone = phase === 'ready' && clicksPerformed >= clicksDeclared
  if (!isClickGoingOn && !isLastDone) return { clicksPerformed }
  // A click whose work goes on is not counted as performed yet; its answer names it.
  const index =
    clickInFlight ?? Math.max(clicksPerformed, lastClick?.clickIndex ?? 0)
  const dispatchedClickTitle = clickTitles[index - 1]
  return {
    clicksPerformed: phase === 'ready' ? index : clicksPerformed,
    ...(dispatchedClickTitle === undefined
      ? {}
      : { dispatchedClickTitle, isClickGoingOn }),
  }
}

/**
 * Words a run's view for the status item and the viewport: builds the {@link ChromeExtensionStatusInput} from the view and the declared click titles, then calls {@link describeChromeExtensionStatus}.
 * Called by the run after each change of its view (for the viewport) and by the service for the status item.
 * @param view - The run's current view.
 * @param clickTitles - The declared click titles in order; a title names the click just dispatched.
 * @returns Both texts.
 * @example
 * describeChromeExtensionViewStatus(view, ['Add folder']).statusItem // => 'Waiting for chat · next action 1 of 1'
 */
export function describeChromeExtensionViewStatus(
  view: ChromeExtensionView,
  clickTitles: readonly string[],
): ChromeExtensionStatusText {
  const declaredPause = view.pauses.find((pause) => pause.kind === 'declared')
  const failure = view.phase === 'failed' ? view.runFailure : undefined
  return describeChromeExtensionStatus({
    phase: view.phase,
    ...(view.buildingWith === undefined
      ? {}
      : { buildingWith: view.buildingWith }),
    ...(view.asksForValue ? { asksForValue: true } : {}),
    surfaceKind: view.extension?.surface.kind ?? 'popup',
    clicksDeclared: view.procedure.clicksDeclared,
    ...namedClickOf(view, clickTitles),
    ...(declaredPause?.stopIndex === undefined
      ? {}
      : {
          pause: {
            stopIndex: declaredPause.stopIndex,
            context: declaredPause.context,
          },
        }),
    stopsDeclared: view.stopsDeclared,
    stopsNotReached: view.stopsNotReached.length,
    ...(view.observed
      ? { observationResult: extensionObservationResult(view.observed) }
      : {}),
    ...(failure
      ? {
          failureSentence: failure.message,
          failureKind: classifyChromeExtensionFailure(view, failure.code),
        }
      : {}),
  })
}
