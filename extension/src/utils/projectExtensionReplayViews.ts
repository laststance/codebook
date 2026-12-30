import type { OperationNumber } from '../domainTypes'
import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'
import { projectReplayFigures } from '../replayFigures/projectReplayFigures'
import type { SavedFigure } from '../replayFigures/resolveExplainer'
import type { StudyViewMessage } from '../ui/studyHtml'

import type { ExtensionReplayPresentation } from './adaptExtensionReplay'
import type { ExtensionReplayMoment } from './buildExtensionReplayModel'
import { describeExtensionObservedChange } from './describeExtensionObservedChange'
import {
  describeExtensionFrameLabel,
  describeExtensionPosition,
  describeExtensionStepAction,
  describeExtensionStopGap,
  describeExtensionThread,
  describeOperationCaption,
  EXTENSION_OPERATION_WORDS,
  NODE_EXTENSION_REPLAY_TEXT,
  placeOfExtensionMoment,
} from './describeExtensionReplay'
import { describeExtensionServerEnd } from './describeExtensionServerEnd'
import { describeMissedExtensionStops } from './describeMissedExtensionStops'
import { extensionHistoryHolds } from './extensionHistoryHolds'
import { formatEventSeconds } from './formatEventSeconds'
import { labelLearningStepActions } from './labelLearningStepActions'
import type { ReplayStepDirection } from './nodeHistoryStepTarget'
import type { NodeHistoryTimeline } from './projectNodeHistoryTimeline'
import {
  projectNodeLearningSummary,
  type NodeLearningMaterialOfHistory,
  type NodeLearningSummaryProjection,
} from './projectNodeLearningSummary'
import type { NodeTestApplicationView } from './projectNodeTestApplication'
import {
  momentSteps,
  statusPlace,
  type NodeTestSectionView,
} from './projectNodeTestSection'
import { stripTerminalControls } from './stripTerminalControls'

/** The Application view of the moment last shown and the key it was projected for, kept so the view is projected once per shown moment. */
type ExtensionApplicationMemo = {
  key: string
  generation: number
  view: NodeTestApplicationView
}

/** The frame the host loaded for the selected moment: its address, or nothing when the blob could not be shown. */
export type ExtensionShownFrame = {
  /** The event the frame was loaded for. */
  sequence: number
  /** A `data:image/png` address of the verified bytes; absent for a missing or damaged blob. */
  src?: string
  /** The reason code when the frame's blob was missing or damaged at load; the pane then shows the no-frame state for this frame only. */
  damaged?: string
}

/** What {@link projectExtensionReplayViews} needs of the workspace's state, passed in so the projection holds none. */
type ExtensionReplayViewsInput = {
  replay: ExtensionReplayPresentation
  /** The selected event in the replay's test-shaped history. */
  selected: NodeTestHistoryIndex['entries'][number] | undefined
  /** The position of the event a selection is going to, while it loads. */
  leavingPosition: number | undefined
  /** Whether this replay is the one being opened. */
  opening: boolean
  /** The frame loaded for the selected event. */
  shownFrame: ExtensionShownFrame | undefined
  memo: ExtensionApplicationMemo | undefined
  nextGeneration: () => number
  applicationClosed: boolean
  timeline: NodeHistoryTimeline | undefined
  /** The history's saved learning material; absent shows the recording alone. */
  learningMaterial?: NodeLearningMaterialOfHistory
  /** The figures saved with the learning material. */
  figures?: readonly SavedFigure[]
  /** The step the learner chose with the selected event. */
  chosenStepId?: string
}

/**
 * Projects a selected Extension replay's views for the Study message: the Application pane's recorded frame, the Study section's lines and the saved learning material (summary, sequence, steps that lead to their stops or the result), which is absent for a recording without material.
 * The Application view is projected once per shown moment. Called by {@link StudyWorkspace} for a history that is an Extension replay's test-shaped view.
 * @param input - The replay, the selection, the memo and the workspace's state.
 * @returns The views and the memo to keep for the next call.
 * @example projectExtensionReplayViews(input).views.nodeHistorySection?.position // => 'Page stop 1 · 0.42 s'
 */
export function projectExtensionReplayViews(input: ExtensionReplayViewsInput): {
  views: Pick<
    StudyViewMessage,
    | 'nodeHistoryApplication'
    | 'nodeHistorySection'
    | 'nodeHistoryLearningSummary'
    | 'replayFigures'
  >
  memo: ExtensionApplicationMemo
} {
  const { replay, selected } = input
  const { model } = replay
  const eventPosition = (sequence: number | undefined): number | undefined =>
    sequence === undefined ? undefined : model.indexBySequence.get(sequence)
  const selectedPosition = eventPosition(selected?.sequence)
  const pendingEvent =
    input.leavingPosition === undefined
      ? undefined
      : model.events[input.leavingPosition]
  // Both stay absent without a frame loaded for the selected event.
  const { src, damaged }: Pick<ExtensionShownFrame, 'src' | 'damaged'> =
    (input.shownFrame?.sequence === selected?.sequence
      ? input.shownFrame
      : undefined) ?? {}
  const key = JSON.stringify([
    model.studyId,
    model.events.length,
    model.status,
    selected?.sequence,
    input.opening,
    pendingEvent !== undefined,
    src?.length,
    damaged,
  ])
  let memo = input.memo
  if (memo?.key !== key) {
    const generation = input.nextGeneration()
    memo = {
      key,
      generation,
      view: projectExtensionApplication(replay, selectedPosition, {
        generation,
        loading: input.opening,
        leaving: pendingEvent !== undefined,
        src,
        damaged,
      }),
    }
  }
  // The section describes the event a selection is going to while it loads, else the selected one.
  const sectionPosition = pendingEvent
    ? input.leavingPosition
    : selectedPosition
  const sectionMoment =
    sectionPosition === undefined ? undefined : model.moments[sectionPosition]
  const learning = projectNodeLearningSummary(
    input.learningMaterial,
    replay.history,
    replay.timelineSequenceOf,
  )
  return {
    memo,
    views: {
      nodeHistoryApplication: memo.view,
      nodeHistorySection: projectExtensionSection({
        replay,
        position: sectionPosition,
        pending: pendingEvent !== undefined,
        isMomentStopVerified: Boolean(sectionMoment?.stop?.hasSource),
        applicationClosed: input.applicationClosed,
        timeline: input.timeline,
        learning,
        chosenStepId: input.chosenStepId,
        selectedSequence: pendingEvent?.sequence ?? selected?.sequence,
      }),
      ...(learning ? { nodeHistoryLearningSummary: learning } : {}),
      ...projectExtensionFigures(
        input,
        sectionPosition,
        pendingEvent !== undefined,
      ),
    },
  }
}

/**
 * Projects the figures of an Extension replay. A pause lasts until it closes, and the debugger keeps its values over the frames in between, so its row stays lit as long.
 * Called by {@link projectExtensionReplayViews}.
 * @param input - The replay and its saved figures.
 * @param position - The place in the timeline of the event the replay is going to, else of the selected one, as the transport and the event list read it.
 * @param isPending - Whether the replay is still on its way to that event.
 * @returns What {@link projectReplayFigures} returns.
 * @example projectExtensionFigures(input, 0, false).replayFigures?.states[0]?.now // => 'At row 1 of 2'
 */
function projectExtensionFigures(
  { replay: { model }, figures }: ExtensionReplayViewsInput,
  position: number | undefined,
  isPending: boolean,
): ReturnType<typeof projectReplayFigures> {
  const moment = position === undefined ? undefined : model.moments[position]
  return projectReplayFigures(figures, {
    events: model.events,
    selected: moment?.event.sequence,
    shownStop: moment?.stop?.openSequence,
    isPending,
  })
}

/**
 * Projects what the Application pane shows of an Extension replay at one moment: the recorded frame with its label, or the no-frame state.
 * @param replay - The replay.
 * @param position - The selected event's index in the timeline; absent before one is selected.
 * @param options - The view's generation, whether the replay is opening or leaving the shown moment, and the loaded frame's address.
 * @returns
 * - Opening: the loading placeholder, with no frame
 * - Leaving: the previous image stays, the header drops the time and `frame.label` reads the loading text, so the image is not claimed for a stop
 * - Damaged blob: `No recorded frame at this moment` with the reason
 * - Otherwise: the recorded label
 * @example projectExtensionApplication(replay, 0, { generation: 1, loading: false, leaving: false, src }).frame?.label // => 'Recorded frame captured at this stop'
 * @example projectExtensionApplication(replay, 0, { generation: 2, loading: false, leaving: true, src }).frame?.label // => 'Loading the recorded extension frame…'
 */
function projectExtensionApplication(
  replay: ExtensionReplayPresentation,
  position: number | undefined,
  options: {
    generation: number
    loading: boolean
    leaving: boolean
    src: string | undefined
    damaged: string | undefined
  },
): NodeTestApplicationView {
  const { header } = replay.model
  const test = `${header.extension.name} ${header.extension.version} · ${header.surface.kind}`
  const base = {
    generation: options.generation,
    profile: 'chrome-extension' as const,
    test,
    lines: [],
  }
  const moment =
    position === undefined ? undefined : replay.model.moments[position]
  if (options.loading || !moment)
    return {
      ...base,
      time: 'Recorded extension frame',
      name: `Recorded extension frame · ${test}`,
      placeholder: options.loading
        ? NODE_EXTENSION_REPLAY_TEXT.loading
        : replay.model.events.length
          ? NODE_EXTENSION_REPLAY_TEXT.nothingYet
          : NODE_EXTENSION_REPLAY_TEXT.noEntries,
    }
  const time = options.leaving
    ? 'Recorded extension frame'
    : `Recorded extension frame · ${formatEventSeconds(moment.event.timeMs)} s`
  const frame = moment.frame
  return {
    ...base,
    time,
    name: `${time} · ${test}`,
    frame: {
      // A frame whose blob is damaged is the no-frame state for this moment, with its reason.
      // While the selection leaves for another stop the kept image still belongs to the earlier one, so no stop is claimed for it.
      label: options.damaged
        ? NODE_EXTENSION_REPLAY_TEXT.noFrame
        : options.leaving
          ? NODE_EXTENSION_REPLAY_TEXT.loading
          : describeExtensionFrameLabel(frame),
      ...(options.damaged ? { reason: options.damaged } : {}),
      ...(options.src && frame.state !== 'none'
        ? {
            src: options.src,
            width: frame.frame.width,
            height: frame.frame.height,
          }
        : {}),
    },
  }
}

/** The inputs of an Extension replay's Study section. */
type ExtensionSectionInput = {
  replay: ExtensionReplayPresentation
  /** The selected (or going-to) event's index in the timeline. */
  position: number | undefined
  pending: boolean
  isMomentStopVerified: boolean
  applicationClosed: boolean
  timeline: NodeHistoryTimeline | undefined
  learning?: NodeLearningSummaryProjection
  chosenStepId?: string
  /** The sequence of the selected (or going-to) event. */
  selectedSequence?: number
}

/**
 * Words the section's status line: the result, the capture state and how many stops the run reached; a history still recording says so.
 * @param replay - The replay.
 * @param stopCount - How many stops the journal holds.
 * @param explainedStopCount - How many of them a step of the saved material leads to; `undefined` without material.
 * @returns `Result changed · capture complete · 2 stops`, `… · 1 of 2 stops explained` with material, `… · no stop paused` for a run in which nothing paused, or `Extension replay · recording`.
 * @example sectionStatus(replay, 2, 1) // => 'Result changed · capture complete · 1 of 2 stops explained'
 */
function sectionStatus(
  replay: ExtensionReplayPresentation,
  stopCount: number,
  explainedStopCount: number | undefined,
): string {
  const { model } = replay
  if (model.status === 'recording')
    return `${NODE_EXTENSION_REPLAY_TEXT.heading} · recording`
  const result = model.result
    ? `Result ${model.result.outcome}`
    : 'No result recorded'
  if (stopCount === 0)
    return `${result} · capture ${model.status} · ${NODE_EXTENSION_REPLAY_TEXT.noStopPaused}`
  if (explainedStopCount !== undefined)
    return `${result} · capture ${model.status} · ${explainedStopCount} of ${stopCount} stops explained`
  return `${result} · capture ${model.status} · ${stopCount} ${stopCount === 1 ? 'stop' : 'stops'}`
}

/** Says whether an Extension replay was captured whole and observed what the click did; read by {@link projectExtensionSection}. A click that changed nothing is an answer; a result that is missing or could not be read is none. @example hasAnswer(model) // => false for the outcome 'missing' */
function hasAnswer({
  status,
  result,
}: ExtensionReplayPresentation['model']): boolean {
  return (
    status === 'complete' &&
    (result?.outcome === 'changed' || result?.outcome === 'unchanged')
  )
}

/**
 * Words the section's locator: the event, the stop it lies in when it is not the stop's own opening, and the loading suffix while the selection is only going there.
 * @param moment - The moment at the selected event.
 * @param model - The replay model.
 * @param pending - Whether the moment is only the one a selection is going to.
 * @returns The locator.
 * @example sectionPosition(moment, model, false) // => 'Frame · 0.30 s · at page stop 1 · popup.js:2'
 */
function sectionPosition(
  moment: ExtensionReplayMoment,
  model: ExtensionReplayPresentation['model'],
  pending: boolean,
): string {
  const inside =
    moment.stop && moment.event.type !== 'pause-open'
      ? ` · at ${describeExtensionThread(moment.stop).replace('Recorded ', '')}`
      : ''
  return (
    describeExtensionPosition(moment.event, model) +
    inside +
    (pending ? NODE_EXTENSION_REPLAY_TEXT.loadingSuffix : '')
  )
}

/**
 * Words the not-recorded lines of a settled moment: no source and debugger at a moment without a stop or with a partial one, and that the stop's source is unavailable when it cannot be proven.
 * @param moment - The moment, absent before a selection.
 * @param isStopVerified - Whether the moment's stop has its source proven.
 * @param pending - Whether the moment is only the one a selection is going to, which has no such lines yet.
 * @returns `notRecorded` and `unverified` where they apply.
 * @example momentLines(moment, false, false).unverified // => 'Recorded source unavailable for this stop.'
 */
function momentLines(
  moment: ExtensionReplayMoment | undefined,
  isStopVerified: boolean,
  pending: boolean,
): Pick<NodeTestSectionView, 'notRecorded' | 'unverified'> {
  if (pending || !moment) return {}
  const stop = moment.stop
  const lacksNative = !stop || Boolean(describeExtensionStopGap(stop))
  return {
    ...(lacksNative
      ? { notRecorded: NODE_EXTENSION_REPLAY_TEXT.notRecorded }
      : {}),
    ...(stop && !isStopVerified
      ? { unverified: NODE_EXTENSION_REPLAY_TEXT.unverifiedStop }
      : {}),
  }
}

/** Whether a history keeps what the extension sent: a popup or a page recorded since API 1.79. */
function keepsRequests(
  header: ExtensionReplayPresentation['model']['header'],
): boolean {
  return (
    extensionHistoryHolds('operations', header) &&
    header.surface.kind !== 'content-script'
  )
}

/**
 * Words what the extension had sent up to the stop a moment stands in, or at the result what each operation sent. A stop of the extension's own server says first which request the server was answering.
 * @param moment - The moment at the selected event.
 * @param model - The replay model.
 * @returns The line; `undefined` at another moment.
 * @example requestsLine(moment, model) // => 'Requests: Between operation 1's input and this pause, Codebook observed 1 request of the extension: …'
 * @example requestsLine(momentInServer, model) // => 'Requests: The server is answering POST /links, which the service worker sent.\nBetween operation 1's input …'
 */
function requestsLine(
  { stop, event }: ExtensionReplayMoment,
  { result }: ExtensionReplayPresentation['model'],
): string | undefined {
  const { requestsLabel, requestsNotRecorded } = NODE_EXTENSION_REPLAY_TEXT
  // A result can be read while a stop is still open, as when the popup closes itself.
  if (event.type === 'result')
    return result?.requests?.length
      ? requestsLabel +
          result.requests.map(({ sentence }) => sentence).join('\n')
      : undefined
  if (!stop) return undefined
  const said = [stop.servesRequest, stop.requests].flatMap(
    (fact) => fact?.sentence ?? [],
  )
  return requestsLabel + (said.join('\n') || requestsNotRecorded)
}

/**
 * Gives what the run told of its operations: that a control did not keep what was typed, or that the page did not get a gesture as it was meant; called by {@link factsAtResult} for all of them and by {@link momentRequests} at the mark of one.
 *
 * Why it exists: a drag that the page did not accept was sent whole and so reads as done, and the learner who stands at its mark has to read there what became of it.
 * @param result - The recorded result, which holds the sentences.
 * @param operationIndex - The number of the one operation to tell of; all of them when left out.
 * @returns The sentences, one a line; nothing without any.
 * @example toldOfOperations(model.result, 2) // => { valueNotes: 'Operation 2 (Move Tea): the drag was let go at its target, but …' }
 */
function toldOfOperations(
  result: ExtensionReplayPresentation['model']['result'],
  operationIndex?: OperationNumber,
): Pick<NodeTestSectionView, 'valueNotes'> {
  // A sentence begins with its operation, or with an input of it: "Input 1 of operation 2 (Save) …".
  const isToTell = (note: string): boolean =>
    operationIndex === undefined ||
    new RegExp(
      String.raw`^(Input \d+ of o|O)peration ${operationIndex} \(`,
    ).test(note)
  const valueNotes = result?.valueNotes
    ?.filter(isToTell)
    .map((note) => stripTerminalControls(note))
    .join('\n')
  return valueNotes ? { valueNotes } : {}
}

/**
 * Gives what the result says: what was observed before and after, what the controls made of the operations, the end of the extension's own server, and the stops the run missed; called by {@link momentRequests}.
 * @param model - The replay model.
 * @returns The lines that apply.
 * @example factsAtResult(model).missedStops // => 'Stop 2 (worker.js:5) was not reached: its line was not seen to run.'
 */
function factsAtResult({
  result,
  header,
}: ExtensionReplayPresentation['model']): Pick<
  NodeTestSectionView,
  'observed' | 'valueNotes' | 'serverEnd' | 'missedStops'
> {
  const observed = describeExtensionObservedChange(result)
  const serverEnd = describeExtensionServerEnd(result?.serverEnded)
  const missedStops = describeMissedExtensionStops(
    result?.stopsMissed,
    header.declaredStops,
  )
  return {
    ...(observed && { observed }),
    ...toldOfOperations(result),
    ...(serverEnd && { serverEnd }),
    ...(missedStops && { missedStops }),
  }
}

/**
 * Gives what a settled moment says of the extension's requests, at the mark of an operation what the run told of it, and at the result what {@link factsAtResult} tells; called by {@link projectExtensionSection}.
 * @param moment - The moment, absent before a selection.
 * @param model - The replay model.
 * @param pending - Whether the moment is only the one a selection is going to, which says nothing yet.
 * @returns The lines that apply.
 * @example momentRequests(moment, model, false).missedStops // => 'Stop 2 (worker.js:5) was not reached: its line was not seen to run.'
 */
function momentRequests(
  moment: ExtensionReplayMoment | undefined,
  model: ExtensionReplayPresentation['model'],
  pending: boolean,
): Pick<NodeTestSectionView, 'requests'> & ReturnType<typeof factsAtResult> {
  if (pending || !moment) return {}
  const requests = keepsRequests(model.header)
    ? requestsLine(moment, model)
    : undefined
  return {
    ...(requests && { requests }),
    ...(moment.event.operation &&
      toldOfOperations(model.result, moment.event.operation.index)),
    ...(moment.event.type === 'result' && factsAtResult(model)),
  }
}

/**
 * Gives the explanation shown under the locator when material was saved: the shown step's, else the line that no step explains a selected stop or the result; none without material (the recording alone), at a frame or while a selection only goes there.
 * @param moment - The moment at the selected event.
 * @param steps - The steps of the selected event.
 * @param hasMaterial - Whether learning material was saved.
 * @param pending - Whether the moment is only the one a selection is going to.
 * @returns `{ explanation }` or nothing.
 * @example momentExplanation(moment, { sameMomentStepIds: [] }, true, false).explanation // => 'No saved explanation for this stop.'
 */
function momentExplanation(
  moment: ExtensionReplayMoment | undefined,
  steps: ReturnType<typeof momentSteps>,
  hasMaterial: boolean,
  pending: boolean,
): { explanation?: string } {
  if (!hasMaterial || pending || !moment) return {}
  if (steps.selectedStep) return { explanation: steps.selectedStep.explanation }
  if (moment.stop)
    return { explanation: NODE_EXTENSION_REPLAY_TEXT.noStepForStop }
  return moment.event.type === 'result'
    ? { explanation: NODE_EXTENSION_REPLAY_TEXT.noStepForResult }
    : {}
}

/**
 * Words each step's action by the event its reference leads to, for the steps whose event the replay holds.
 * The labels are own data properties, so a step id such as `__proto__` keeps its label.
 * @param replay - The replay.
 * @param learning - The projected material, if any.
 * @returns The action labels by step id.
 * @example stepActionLabels(replay, learning) // => { read: 'Inspect page stop 1 · 0.42 s' }
 */
function stepActionLabels(
  replay: ExtensionReplayPresentation,
  learning: NodeLearningSummaryProjection | undefined,
): Record<string, string> {
  const { model } = replay
  return labelLearningStepActions(learning, (sequence) => {
    const at = model.indexBySequence.get(sequence)
    const event = at === undefined ? undefined : model.events[at]
    return event && describeExtensionStepAction(event, model)
  })
}

/**
 * Names the event whose steps a moment shows: inside a stop interval the stop's open, whatever event (a frame, an inner close) the playhead is on, else the selected event itself.
 * @param moment - The moment at the selected event.
 * @param selectedSequence - The selected event's sequence.
 * @returns The event reference {@link momentSteps} reads; `undefined` with no selection.
 * @example stepEventOf(momentInsideStopOpenedAt2, 5) // => { sequence: 2 }
 */
function stepEventOf(
  moment: ExtensionReplayMoment | undefined,
  selectedSequence: number | undefined,
): { sequence: number } | undefined {
  if (moment?.stop) return { sequence: moment.stop.openSequence }
  return selectedSequence === undefined
    ? undefined
    : { sequence: selectedSequence }
}

/**
 * Gives the marks of a run's operations above the timeline, in the form that a page's replay has, and the caption of the one that is shown.
 * They stand apart from the recorded points, whose number is the number of stops. Called by {@link projectExtensionSection}.
 * @param model - The replay model.
 * @param moment - The moment at the selected event, absent before a selection.
 * @returns `operations` and `operationCaption`; nothing for a history without operations.
 * @example operationMarks(model, moment).operationCaption // => 'Operation 2 · Save · showing the last frame before it was sent'
 */
function operationMarks(
  { operations }: ExtensionReplayPresentation['model'],
  moment: ExtensionReplayMoment | undefined,
): Pick<NodeTestSectionView, 'operations' | 'operationCaption'> {
  if (operations.length === 0) return {}
  const operationCaption = moment && describeOperationCaption(moment)
  return {
    operations: operations.map(
      ({ index, kind, title, sequence, beganMs, state }) => ({
        index,
        // A failed operation that was tried again is there twice, under one number.
        total: Math.max(...operations.map((each) => each.index)),
        kind: EXTENSION_OPERATION_WORDS[kind],
        title: stripTerminalControls(title),
        atMs: beganMs,
        state,
        sequence,
      }),
    ),
    ...(operationCaption && { operationCaption }),
  }
}

/**
 * Words the Study pane's section for an Extension replay with the extension catalog: status, locator, the not-recorded lines for a moment without a stop or with a partial one, the capture reasons and the stop moves. It has the shape of {@link NodeTestSectionView}, so the pane's one section renderer draws it.
 * @param input - The replay and the selection.
 * @returns The section's view.
 * @example projectExtensionSection(input).notRecorded // => 'Source and debugger not recorded at this moment.' with no stop open
 */
function projectExtensionSection(
  input: ExtensionSectionInput,
): NodeTestSectionView {
  const { replay, position } = input
  const { model } = replay
  const moment = position === undefined ? undefined : model.moments[position]
  const stopPositions = model.events.flatMap((event, at) =>
    event.type === 'pause-open' ? [at] : [],
  )
  const { learning } = input
  const cited = new Set(
    (learning?.positions ?? []).map((position) => position.sequence),
  )
  const steps = input.pending
    ? { sameMomentStepIds: [] as string[] }
    : momentSteps(
        stepEventOf(moment, input.selectedSequence),
        learning,
        input.chosenStepId,
      )
  const hasCaptureReasons =
    (model.status === 'partial' || model.status === 'interrupted') &&
    replay.captureReasons.length > 0
  return {
    status: sectionStatus(
      replay,
      stopPositions.length,
      learning
        ? stopPositions.filter((at) => cited.has(model.events[at]!.sequence))
            .length
        : undefined,
    ),
    ...statusPlace(hasAnswer(model)),
    ...(hasCaptureReasons
      ? {
          captureReason: `Capture ${model.status}: ${replay.captureReasons.join('; ')}`,
        }
      : {}),
    ...(moment
      ? {
          position: sectionPosition(moment, model, input.pending),
          moment: placeOfExtensionMoment(moment, model),
        }
      : {}),
    ...momentLines(moment, input.isMomentStopVerified, input.pending),
    ...momentExplanation(moment, steps, Boolean(learning), input.pending),
    ...momentRequests(moment, model, input.pending),
    ...operationMarks(model, moment),
    pointer: input.applicationClosed
      ? NODE_EXTENSION_REPLAY_TEXT.applicationClosed
      : NODE_EXTENSION_REPLAY_TEXT.outputPointer,
    applicationClosed: input.applicationClosed,
    ...('selectedStepId' in steps && steps.selectedStepId
      ? { selectedStepId: steps.selectedStepId }
      : {}),
    sameMomentStepIds: steps.sameMomentStepIds,
    stepActions: stepActionLabels(replay, learning),
    events: `Events (${model.events.length})`,
    verdict: model.result
      ? `Result ${model.result.outcome}`
      : 'No result recorded',
    previousStop: stopPositions.some(
      (at) => position !== undefined && at < position,
    ),
    nextStop: stopPositions.some(
      (at) => position === undefined || at > position,
    ),
    ...(input.timeline ? { timeline: input.timeline } : {}),
  }
}

/**
 * Finds the event a Previous or Next move reaches in an Extension replay: by position on the timeline, because the journal sequence of a frame received before a pause can follow the pause's.
 * @param entries - The replay's test-shaped entries in timeline order.
 * @param current - The sequence of the event the learner is at; none before a selection.
 * @param direction - The way to move.
 * @param unit - `stop` moves between recorded stops, `event` between all events.
 * @returns The sequence to select; `undefined` when there is none that way.
 * @example extensionStepTarget(entries, 9, 'next', 'stop') // => 14
 */
export function extensionStepTarget(
  entries: readonly NodeTestHistoryIndex['entries'][number][],
  current: number | undefined,
  direction: ReplayStepDirection,
  unit: 'event' | 'stop',
): number | undefined {
  const at = entries.findIndex((entry) => entry.sequence === current)
  const indexes = entries.flatMap((entry, index) =>
    unit === 'event' || entry.type === 'stop' ? [index] : [],
  )
  if (at < 0)
    return entries[(direction === 'next' ? indexes[0] : indexes.at(-1)) ?? -1]
      ?.sequence
  const target =
    direction === 'next'
      ? indexes.find((index) => index > at)
      : indexes.findLast((index) => index < at)
  return target === undefined ? undefined : entries[target]?.sequence
}
