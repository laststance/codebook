import { presentedInHistoryGap } from './presentedInHistoryGap'

/** Where a replay stands, as each kind of replay names it itself. */
export interface ReplayMomentPlace {
  /** `state` for a stop whose source and values were recorded, `event` for a line of output, an answer or a frame, `missing` for a moment without recorded source and values. */
  kind: 'state' | 'event' | 'missing'
  /** The name in the middle of a sentence: `stop 2 of 4`, `recorded output`. */
  name: string
}

/** The words of a moment's name that no kind of replay chooses. */
const MOMENT_TEXT = {
  state: 'Recorded state',
  missing: 'Not recorded at this moment',
  beforeFirst: 'Before the first recorded moment',
} as const

/** Begins a sentence with a name. @example startSentence('recorded output') // => 'Recorded output' */
const startSentence = (name: string): string =>
  `${name.charAt(0).toUpperCase()}${name.slice(1)}`

/**
 * Names the moment a replay shows, in the one line the strip of controls has for it, as region 2 of the approved image does.
 * Called by {@link StudyMessages.message} for every Study message, so the strip and the Learning summary name the same step.
 * @param moment.place - Where the replay stands; absent while it stands in front of its first event.
 * @param moment.stepLabel - The label of the saved step the summary shows for this moment. The caller leaves it out while the explanation waits for a guess, because a label can hold the answer.
 * @param moment.isPending - Whether the replay is still on its way there.
 * @returns
 * - A recorded stop: `Recorded state · ` with the step's label, else with the stop's number
 * - An output line, an answer, a frame or an operation: its own name, with the step's label where one stands for it and says something else
 * - A moment without recorded source and values: `Not recorded at this moment`
 * - On the way: `Loading stop 2 of 4…`
 * @example
 * describeReplayMoment({ place: { kind: 'state', name: 'stop 2 of 4' }, stepLabel: 'Before database insert' }) // => 'Recorded state · Before database insert'
 * describeReplayMoment({ place: { kind: 'event', name: 'recorded output' } }) // => 'Recorded output'
 */
export function describeReplayMoment({
  place,
  stepLabel,
  isPending = false,
}: {
  place: ReplayMomentPlace | undefined
  stepLabel?: string
  isPending?: boolean
}): string {
  if (!place) return MOMENT_TEXT.beforeFirst
  if (isPending) return `Loading ${place.name}…`
  if (place.kind === 'missing') return MOMENT_TEXT.missing
  if (place.kind === 'state')
    return `${MOMENT_TEXT.state} · ${stepLabel ?? place.name}`
  const name = startSentence(place.name)
  // The label of a step is often the title of the operation it stands at, which is a part of the name already.
  return stepLabel && !name.split(' · ').includes(stepLabel)
    ? `${name} · ${stepLabel}`
    : name
}

/** What a page's replay tells of its moment and of the parts of its timeline with recorded source and values. */
interface BrowserMoment {
  presentedMs?: number
  range?: { endMs: number }
  historyTimeline:
    | { status: 'unknown' }
    | {
        status: 'mapped'
        gaps: readonly { startMs: number; endMs: number }[]
        recordedPoints: readonly number[]
      }
}

/**
 * Finds where a page's replay stands: at a recorded stop, whose pause lasts until the page went on, or between two of them.
 * Called by {@link StudyMessages.message}, whose answer {@link describeReplayMoment} words.
 * @param moment - The replay's playback state.
 * @returns The place; the recorded application alone for a recording that does not say what it recorded beside the picture; `undefined` before anything is shown.
 * @example placeOfBrowserMoment({ presentedMs: 420, range, historyTimeline }) // => { kind: 'state', name: 'stop 1 of 2' }
 */
export function placeOfBrowserMoment({
  presentedMs,
  range,
  historyTimeline: timeline,
}: BrowserMoment): ReplayMomentPlace | undefined {
  if (presentedMs === undefined) return undefined
  const pictureOnly = { kind: 'event', name: 'recorded application' } as const
  if (timeline.status !== 'mapped') return pictureOnly
  const isUnrecorded = presentedInHistoryGap({
    presentedMs,
    gaps: timeline.gaps,
    recordedPoints: timeline.recordedPoints,
    recordingEndMs: range?.endMs,
  })
  if (isUnrecorded) return { kind: 'missing', name: 'this moment' }
  const reached = timeline.recordedPoints.filter(
    (pointMs) => pointMs <= presentedMs,
  ).length
  return reached
    ? {
        kind: 'state',
        name: `stop ${reached} of ${timeline.recordedPoints.length}`,
      }
    : pictureOnly
}
