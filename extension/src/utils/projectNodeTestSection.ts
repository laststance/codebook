import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'
import { NODE_TEST_TIMING_STOP_TEXT } from '../nodeTestNativeConstants'

import {
  describeNodeTestReplay,
  NODE_TEST_REPLAY_TEXT,
} from './describeNodeTestReplay'
import {
  describeNodeTestResult,
  type NodeTestVerdict,
} from './describeNodeTestResult'
import type { ReplayMomentPlace } from './describeReplayMoment'
import { nodeTestResultKind } from './nodeTestResultKind'
import { ownTimeoutText } from './ownTimeoutFact'
import { projectNodeHistoryTimeline } from './projectNodeHistoryTimeline'
import type { NodeHistoryTimeline } from './projectNodeHistoryTimeline'
import type { NodeLearningSummaryProjection } from './projectNodeLearningSummary'
import type { ReplayHistoryOperation } from './projectReplayOperations'
import { wordNodeCaptureReason } from './wordNodeCaptureReason'

/**
 * What the Study pane's test replay section shows beside the selected event (Designs 5 and 6, DS3, DS21): every line already worded, so the pane's client code only places them.
 */
export type NodeTestSectionView = {
  status: string
  /** The status is told before the explanation: the run did not end well, or its capture is not whole. Absent for a passed run captured whole, whose status stands below the steps. */
  isStatusFirst?: true
  /** The selected event's locator (`Stop <n> of <m> · <t> s`, `Output · <t> s`, `Result · <verdict> · <t> s`), absent before a selection. */
  position?: string
  /** Where the replay stands, for the strip of controls ({@link describeReplayMoment}); absent before a selection. */
  moment?: ReplayMomentPlace
  /** That the selected stop counts by its timing, so the learner does not read it as called by the test; absent for every other event and replay. */
  attribution?: string
  /** The selected step's explanation, or the line that no step explains the selected stop or result; absent for an output without a step. */
  explanation?: string
  /** The 4A line at an output, the result and a stop whose source does not verify. */
  notRecorded?: string
  /** The line for a selected stop whose recorded source does not verify. */
  unverified?: string
  /** Why the capture is interrupted or partial, worded without "Node" (DS14); absent for a complete capture or one without a stored reason. */
  captureReason?: string
  /** What became of the test's own timeout ({@link ownTimeoutText}), at every moment, its result included; absent for a test without one and every other replay. */
  timeoutNote?: string
  /** The line under a Script replay's title that says whether the run used the checked-out library; absent for every other replay. */
  libraryLine?: string
  /** What a popup or an extension page and its service worker had sent up to the selected stop, or in each operation at the result, and at a stop of the extension's own server which request it was answering; absent at a moment outside both and in every other replay. */
  requests?: string
  /** The operations of an Extension replay, as the marks above its timeline show them; absent for a history without any, and for every other replay. */
  operations?: ReplayHistoryOperation[]
  /** The caption of the operation that is shown; absent at every other moment. */
  operationCaption?: string
  /** What was observed before and after, with the comparison of the run, at the result of an Extension replay. */
  observed?: string
  /** What the controls made of the operations where that is not what was sent, at the result of an Extension replay. */
  valueNotes?: string
  /** That the extension's own server had ended by itself, and how, at the result of an Extension replay. */
  serverEnd?: string
  /** Which declared stops the run went without, and why, at the result of an Extension replay. */
  missedStops?: string
  /** Where the output up to the selected moment is, or that its pane is closed. */
  pointer: string
  applicationClosed: boolean
  /** The step shown with the selected event: the one the learner chose, else the event's first. */
  selectedStepId?: string
  /** The selected event's other steps, which read `Same recorded moment`. */
  sameMomentStepIds: string[]
  /** Each step's action label by step id, for the steps whose reference names an event of the history. */
  stepActions: Record<string, string>
  /** The collapsed event list's summary, `Events (<count>)`. */
  events: string
  /** The history's verdict, which the result's row in the event list leads with. */
  verdict: string
  /** Whether a stop lies before and after the selected event, for Previous stop and Next stop. */
  previousStop: boolean
  nextStop: boolean
  /** The slider's unrecorded span and stop ticks; absent for a history with nothing to mark (one event, or events at one time). */
  timeline?: NodeHistoryTimeline
}

/** The inputs of the section's view. */
export type NodeTestSectionInput = {
  history: Pick<NodeTestHistoryIndex, 'entries' | 'status' | 'reason'>
  selected?: NodeTestHistoryIndex['entries'][number]
  /** Whether the selected event is a stop whose recorded source verifies. */
  selectedStopVerified: boolean
  learning?: NodeLearningSummaryProjection
  /** The step committed with the selected event (DS21); one that names no step of the event falls back to the event's first step. */
  chosenStepId?: string
  applicationClosed: boolean
  /** The slider's marks made once for this history by the caller ({@link projectNodeHistoryTimeline}); `timeline` is absent for a history with nothing to mark. Without it the section maps the whole history itself. */
  marks?: { timeline?: NodeHistoryTimeline }
  /** `true` while the selected event is only the moment a selection is going to: the locator names it, and the explanation, the steps and the not-recorded lines of the moment left are not shown until it commits (D29, F203). */
  pending?: boolean
}

/**
 * Words the Study pane's test replay section for the selected event: status, locator, the selected step and its explanation, the not-recorded lines and the steps that share the moment; called by the Study workspace for each Study message while a test replay is selected.
 * The selected step is the one the learner chose when it references the selected event, else the event's first step (Next and Previous select the event's first step).
 * The status line counts the stops a step of the material references as explained, as Saved studies does.
 * @param input - The history, the selected event, its learning material and the learner's chosen step.
 * @returns The section's view.
 * @example
 * projectNodeTestSection({ history, selected: stop, selectedStopVerified: true, learning, applicationClosed: false }).position // => 'Stop 1 of 2 · 0.42 s'
 */
export function projectNodeTestSection(
  input: NodeTestSectionInput,
): NodeTestSectionView {
  const { history, selected, learning } = input
  const stops = history.entries.filter((entry) => entry.type === 'stop')
  const ownTimeout = stops.find((stop) => stop.ownTimeout)?.ownTimeout
  const verdict = historyVerdict(history)
  // A moment that is only pending has no step, explanation or not-recorded line yet.
  const pendingMoment = input.pending === true
  const moment = pendingMoment
    ? { sameMomentStepIds: [] as string[] }
    : momentSteps(selected, learning, input.chosenStepId)
  const explanation = pendingMoment
    ? undefined
    : momentExplanation(selected, moment.selectedStep)
  const unverifiedStop =
    !pendingMoment && selected?.type === 'stop' && !input.selectedStopVerified
  // The caller keeps the marks per history, so a Study message maps the journal onto the timeline only for a history it has not mapped (F162, F190).
  const timeline = input.marks
    ? input.marks.timeline
    : projectNodeHistoryTimeline(history)
  const marks = timeline ? { timeline } : {}
  return {
    status: sectionStatus(history, stops, verdict, learning),
    ...statusPlace(hasPassed(history)),
    ...captureReasonLine(history),
    ...(ownTimeout && { timeoutNote: ownTimeoutText(ownTimeout) }),
    ...(selected
      ? {
          position: positionLine(selected, stops.length, pendingMoment),
          moment: placeOfTestEvent(selected, stops.length, unverifiedStop),
        }
      : {}),
    ...attributionLine(selected, pendingMoment),
    ...(explanation === undefined ? {} : { explanation }),
    // The 4A line stands at an output, the result and a stop whose source does not verify.
    ...(selected &&
    !pendingMoment &&
    (selected.type !== 'stop' || unverifiedStop)
      ? { notRecorded: NODE_TEST_REPLAY_TEXT.notRecorded }
      : {}),
    ...(unverifiedStop
      ? { unverified: NODE_TEST_REPLAY_TEXT.unverifiedStop }
      : {}),
    pointer: input.applicationClosed
      ? NODE_TEST_REPLAY_TEXT.applicationClosed
      : NODE_TEST_REPLAY_TEXT.outputPointer,
    applicationClosed: input.applicationClosed,
    ...('selectedStepId' in moment && moment.selectedStepId
      ? { selectedStepId: moment.selectedStepId }
      : {}),
    sameMomentStepIds: moment.sameMomentStepIds,
    stepActions: stepActionLabels(history, learning),
    events: describeNodeTestReplay({
      kind: 'events',
      count: history.entries.length,
    }),
    verdict,
    ...stopMoves(stops, selected),
    ...marks,
  }
}

/**
 * Says whether a stop lies before and after the selected event, for Previous stop and Next stop; shared by the test replay's section and the server replay's ({@link projectServerSection}).
 * @param stops - The replay's stop events.
 * @param selected - The selected event; absent before one is selected, when every stop lies after it.
 * @returns `previousStop` and `nextStop`.
 * @example stopMoves([{ sequence: 2 }, { sequence: 4 }], { sequence: 3 }) // => { previousStop: true, nextStop: true }
 */
export function stopMoves(
  stops: readonly Pick<HistoryEvent, 'sequence'>[],
  selected: Pick<HistoryEvent, 'sequence'> | undefined,
): Pick<NodeTestSectionView, 'previousStop' | 'nextStop'> {
  return {
    previousStop: stops.some(
      (stop) => selected !== undefined && stop.sequence < selected.sequence,
    ),
    nextStop: stops.some(
      (stop) => selected === undefined || stop.sequence > selected.sequence,
    ),
  }
}

/**
 * Words why an interrupted or partial capture ended, beside the status; called by {@link projectNodeTestSection}.
 * @param history - The test replay.
 * @returns `{ captureReason }` for an interrupted or partial capture with a stored reason; nothing otherwise.
 * @example captureReasonLine({ status: 'interrupted', reason: 'Interrupted Node history after its verified prefix: EIO' }) // => { captureReason: 'Capture interrupted: Interrupted test replay after its verified prefix: EIO' }
 */
function captureReasonLine(
  history: Pick<NodeTestHistoryIndex, 'status' | 'reason'>,
): { captureReason?: string } {
  const reason = wordNodeCaptureReason(history.reason)
  if (
    !reason ||
    (history.status !== 'partial' && history.status !== 'interrupted')
  )
    return {}
  return {
    captureReason: describeNodeTestReplay({
      kind: 'capture-reason',
      status: history.status,
      reason,
    }),
  }
}

/**
 * Says that the selected stop counts by its timing; called by {@link projectNodeTestSection}.
 * @param selected - The selected event, if any.
 * @param pending - Whether the event is only the moment the selection is going to, whose lines wait until it commits.
 * @returns `{ attribution }` for such a stop; nothing for any other event.
 * @example attributionLine({ type: 'stop', attribution: 'timing', … }, false) // => { attribution: 'This code ran while the test was running; Codebook cannot tell what called it.' }
 */
function attributionLine(
  selected: HistoryEvent | undefined,
  pending: boolean,
): Pick<NodeTestSectionView, 'attribution'> {
  return !pending && selected?.type === 'stop' && selected.attribution
    ? { attribution: NODE_TEST_TIMING_STOP_TEXT }
    : {}
}

/** An event of a test replay. */
type HistoryEvent = NodeTestHistoryIndex['entries'][number]

/**
 * Words the verdict of a test replay from its result entry; called by {@link projectNodeTestSection}.
 * @param history - The test replay.
 * @returns The verdict, `No result recorded` without a result.
 * @example historyVerdict(history) // => 'Test passed · exit code 0'
 */
function historyVerdict(
  history: Pick<NodeTestHistoryIndex, 'entries'>,
): NodeTestVerdict {
  const result = history.entries.find((entry) => entry.type === 'result')
  return describeNodeTestResult(result?.type === 'result' ? result : undefined)
}

/**
 * Places a replay's status: before the explanation when the run did not end well or its capture is not whole, else below the steps; shared by the sections of the three kinds of replay ({@link projectServerSection}, {@link projectExtensionReplayViews}).
 * @param isWell - Whether the run ended well and was captured whole.
 * @returns The section's flag, or nothing for a status that waits below.
 * @example statusPlace(false) // => { isStatusFirst: true }
 */
export function statusPlace(
  isWell: boolean,
): Pick<NodeTestSectionView, 'isStatusFirst'> {
  return isWell ? {} : { isStatusFirst: true }
}

/** Says whether a test replay was captured whole and its recorded result is a pass; read by {@link projectNodeTestSection}. @example hasPassed(history) // => false for exit code 1, without a result and for an interrupted capture */
function hasPassed(
  history: Pick<NodeTestHistoryIndex, 'entries' | 'status'>,
): boolean {
  if (history.status !== 'complete') return false
  const result = history.entries.find((entry) => entry.type === 'result')
  return (
    nodeTestResultKind(result?.type === 'result' ? result : undefined) ===
    'passed'
  )
}

/**
 * Words the section's status line, counting as explained the stops a step of the material references, as Saved studies does; called by {@link projectNodeTestSection}.
 * @param history - The test replay.
 * @param stops - Its stops.
 * @param verdict - Its verdict.
 * @param learning - Its projected material, if any.
 * @returns `<verdict> · capture <…> · <k> of <m> stops explained`.
 * @example sectionStatus(history, stops, 'Test passed · exit code 0', learning) // => 'Test passed · exit code 0 · capture complete · 1 of 2 stops explained'
 */
function sectionStatus(
  history: Pick<NodeTestHistoryIndex, 'status'>,
  stops: readonly HistoryEvent[],
  verdict: NodeTestVerdict,
  learning: NodeLearningSummaryProjection | undefined,
): string {
  const referenced = new Set(
    (learning?.positions ?? []).map((position) => position.sequence),
  )
  return describeNodeTestReplay({
    kind: 'study-status',
    summary: {
      status: history.status,
      verdict,
      stopCount: stops.length,
      explainedStopCount: stops.filter((stop) => referenced.has(stop.sequence))
        .length,
    },
  })
}

/**
 * Words the selected event's locator; called by {@link projectNodeTestSection}.
 * @param selected - The selected event.
 * @param stopCount - How many stops the replay holds.
 * @param pending - Whether the event is only the moment the selection is going to; the line then ends with the catalog's loading words, so no frame pairs its name with the left moment's native views (F388).
 * @returns `Stop <n> of <m> · <t> s`, `Output · <t> s` or `Result · <verdict> · <t> s`, followed by ` · loading…` while pending.
 * @example positionLine(stop, 2, false) // => 'Stop 1 of 2 · 0.42 s'
 */
function positionLine(
  selected: HistoryEvent,
  stopCount: number,
  pending: boolean,
): string {
  const line = describeNodeTestReplay({
    kind: 'position',
    event:
      selected.type === 'stop'
        ? { type: 'stop', index: selected.index, stopCount }
        : selected.type === 'result'
          ? { type: 'result', verdict: describeNodeTestResult(selected) }
          : { type: 'output' },
    elapsedMs: selected.elapsedMs,
  })
  return pending ? line + NODE_TEST_REPLAY_TEXT.loadingSuffix : line
}

/** Names where a test replay stands: at a stop, at a line of output or at the result. Called by {@link projectNodeTestSection}. @example placeOfTestEvent(output, 2, false) // => { kind: 'event', name: 'recorded output' } */
function placeOfTestEvent(
  selected: HistoryEvent,
  stopCount: number,
  isUnverified: boolean,
): ReplayMomentPlace {
  if (selected.type === 'stop')
    return {
      kind: isUnverified ? 'missing' : 'state',
      name: `stop ${selected.index + 1} of ${stopCount}`,
    }
  return {
    kind: 'event',
    name: selected.type === 'result' ? 'recorded result' : 'recorded output',
  }
}

/**
 * Finds the steps of the selected event: the one shown, the learner's choice when it references the event, else the event's first, and the others, which read `Same recorded moment` (DS21); called by {@link projectNodeTestSection}.
 * @param selected - The selected event, if any.
 * @param learning - The projected material, if any.
 * @param chosenStepId - The step committed with the selected event.
 * @returns The shown step's id and content, and the other steps' ids.
 * @example momentSteps(stop, learning, 'keep').selectedStepId // => 'keep'
 */
export function momentSteps(
  selected: Pick<HistoryEvent, 'sequence'> | undefined,
  learning: NodeLearningSummaryProjection | undefined,
  chosenStepId: string | undefined,
): {
  selectedStepId?: string
  selectedStep?: NodeLearningSummaryProjection['content']['steps'][number]
  sameMomentStepIds: string[]
} {
  const stepIds = (learning?.positions ?? [])
    .filter((position) => position.sequence === selected?.sequence)
    .map((position) => position.stepId)
  const selectedStepId =
    chosenStepId && stepIds.includes(chosenStepId) ? chosenStepId : stepIds[0]
  const selectedStep = learning?.content.steps.find(
    (step) => step.id === selectedStepId,
  )
  return {
    ...(selectedStepId ? { selectedStepId } : {}),
    ...(selectedStep ? { selectedStep } : {}),
    sameMomentStepIds: stepIds.filter((stepId) => stepId !== selectedStepId),
  }
}

/**
 * Gives the explanation shown under the locator: the shown step's, else the line that no step explains a selected stop or the result; an output without a step needs no line. Called by {@link projectNodeTestSection}.
 * @param selected - The selected event, if any.
 * @param step - The shown step, if any.
 * @returns The explanation, or `undefined` for none.
 * @example momentExplanation(stop, undefined) // => 'No saved explanation for this stop.'
 */
function momentExplanation(
  selected: HistoryEvent | undefined,
  step: { explanation: string } | undefined,
): string | undefined {
  if (step) return step.explanation
  if (selected?.type === 'stop') return NODE_TEST_REPLAY_TEXT.noStepForStop
  return selected?.type === 'result'
    ? NODE_TEST_REPLAY_TEXT.noStepForResult
    : undefined
}

/**
 * Words each step's action by the event its reference names, for the steps whose event the history holds; called by {@link projectNodeTestSection}.
 * The labels are own data properties, so a step id such as `__proto__` keeps its label through the message to the Study pane, where an assignment would hit the prototype's setter and drop it.
 * @param history - The test replay.
 * @param learning - Its projected material, if any.
 * @returns The action labels by step id.
 * @example stepActionLabels(history, learning) // => { read: 'Inspect stop 1 · 0.42 s' }
 */
function stepActionLabels(
  history: Pick<NodeTestHistoryIndex, 'entries'>,
  learning: NodeLearningSummaryProjection | undefined,
): Record<string, string> {
  const events = new Map(
    history.entries.map((entry) => [entry.sequence, entry] as const),
  )
  return Object.fromEntries(
    (learning?.positions ?? []).flatMap((position) => {
      const event = events.get(position.sequence)
      // A step whose event this history lacks gets no action, nor one at a storage-only entry, which no step can cite.
      if (!event || event.type === 'stops-unattributed') return []
      const label = describeNodeTestReplay({
        kind: 'step-action',
        event:
          event.type === 'stop'
            ? { type: 'stop', index: event.index }
            : { type: event.type },
        elapsedMs: event.elapsedMs,
      })
      return [[position.stepId, label] as const]
    }),
  )
}
