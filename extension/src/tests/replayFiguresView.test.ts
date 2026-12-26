import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  projectReplayFigures,
  type FigureTimeline,
} from '../replayFigures/projectReplayFigures'
import type { SavedFigure } from '../replayFigures/resolveExplainer'

/** A Trace Table over the stops 2, 4 and 6 of a replay whose events are 1 to 8; stop 7 has no row. */
const RETRIES: SavedFigure = {
  kind: 'trace-table',
  id: 'retries',
  title: 'How long each try waits',
  point: 'The wait doubles.',
  columns: [{ label: 'wait', fact: 'delay' }],
  rows: [2, 4, 6].map((stop) => ({
    stop,
    moment: stop,
    time: `0.0${stop} s`,
    place: 'poll.ts:9',
    wholePlace: 'poll · src/poll.ts:9',
    cells: [{ isGap: true }],
  })),
}
const STOPS = [2, 4, 6, 7]

/** Shows the figure at an event of the replay, as the Study message does after each move. */
const stateAt = (
  selected: number | undefined,
  timeline: Partial<FigureTimeline> = {},
) =>
  projectReplayFigures([RETRIES], {
    events: Array.from({ length: 8 }, (_, index) => ({ sequence: index + 1 })),
    selected,
    shownStop:
      selected !== undefined && STOPS.includes(selected) ? selected : undefined,
    isPending: false,
    ...timeline,
  }).nodeHistoryFigures?.states[0]

// Value: protects=the learner who plays, goes back or seeks: the figure stands where the video, the source and the debugger stand; fails_when=a figure keeps a row of its own, keeps the row of the moment left, or counts rows ahead as reached; why_new=Cycle 0199, "No second clock"; seam=none
test('the lit row follows the playhead forward and back, and Back and Next aim at the rows around it', () => {
  // Act
  const states = [2, 4, 6, 4].map((sequence) => stateAt(sequence))

  // Assert
  assert.deepEqual(states, [
    { current: [0], reached: 1, now: 'At row 1 of 3', next: 4, selected: 2 },
    {
      current: [1],
      reached: 2,
      now: 'At row 2 of 3',
      previous: 2,
      next: 6,
      selected: 4,
    },
    {
      current: [2],
      reached: 3,
      now: 'At row 3 of 3',
      previous: 4,
      selected: 6,
    },
    {
      current: [1],
      reached: 2,
      now: 'At row 2 of 3',
      previous: 2,
      next: 6,
      selected: 4,
    },
  ])
})

// Value: protects=the learner from the last stop's values shown as fresh between two stops; fails_when=a row stays lit in a gap, or a stop without a row is called unrecorded; why_new=Cycle 0199, partial history (approved choice 4A); seam=none
test('no row is lit in a gap, which reads Not recorded at this moment, nor at a stop without a row', () => {
  // Act
  const beforeAll = stateAt(1)
  const between = stateAt(3)
  const otherStop = stateAt(7)

  // Assert
  assert.deepEqual(beforeAll, {
    current: [],
    reached: 0,
    now: 'Not recorded at this moment · before row 1',
    next: 2,
    selected: 1,
  })
  assert.deepEqual(between, {
    current: [],
    reached: 1,
    now: 'Not recorded at this moment · after row 1',
    previous: 2,
    next: 4,
    selected: 3,
  })
  assert.deepEqual(otherStop, {
    current: [],
    reached: 3,
    now: 'This stop has no row here · after row 3',
    previous: 6,
    selected: 7,
  })
})

// Value: protects=the learner from a row lit before the debugger shows its stop; fails_when=a pending moment lights its row; why_new=Cycle 0199; seam=none
test('while a moment loads, and before one is selected, no row is lit', () => {
  // Act
  const pending = stateAt(4, { isPending: true })
  const unselected = stateAt(undefined)

  // Assert
  assert.equal(pending?.now, 'Loading…')
  assert.deepEqual(pending?.current, [])
  assert.deepEqual(unselected, { current: [], reached: 3, now: '', next: 2 })
})

// Value: protects=the learner of a Chrome extension replay, whose pause lasts over several frames; fails_when=the row goes out at the first frame after the stop although the debugger still shows it, or Back leads to the row the learner stands at; why_new=Cycle 0199; seam=none
test('inside a pause that lasts over later events its row stays lit, and Back leads to the row before', () => {
  // Act
  const state = stateAt(5, { shownStop: 4 })

  // Assert
  assert.deepEqual(state, {
    current: [1],
    reached: 2,
    now: 'At row 2 of 3',
    previous: 2,
    next: 6,
    selected: 5,
  })
})

// Value: protects=the learner who steps through an Extension replay whose worker paused while its page stood still: Next goes on and Back goes back; fails_when=Next selects the worker's pause, which lies behind the playhead, or no button leads to it any more; why_new=0.2.196 review; seam=none
test('inside a longer pause Next never goes back to a pause that opened and closed in it, and Back leads there', () => {
  // Arrange: the page's pause of event 2 lasts to event 5; the worker's of event 4 lies in it.
  const timeline = { shownStop: 2 }

  // Act
  const state = stateAt(5, timeline)

  // Assert
  assert.deepEqual(state, {
    current: [0],
    reached: 2,
    now: 'At row 1 of 3',
    previous: 4,
    next: 6,
    selected: 5,
  })
})

// Value: protects=the learner who presses Back while an Extension replay is still on its way to a frame inside a pause; fails_when=Back aims at the row of that same pause, so the press changes nothing the learner sees; why_new=0.2.196 review; seam=none
test('while a frame inside a pause loads, Back leads to the row before that pause, not to its own', () => {
  // Act
  const state = stateAt(5, { shownStop: 4, isPending: true })

  // Assert
  assert.deepEqual(state, {
    current: [],
    reached: 2,
    now: 'Loading…',
    previous: 2,
    next: 6,
    selected: 5,
  })
})

// Value: protects=a carry figure that reads two values at one stop; fails_when=only one of the two steps is lit, or Next stays at the moment the learner is at; why_new=Cycle 0199; seam=none
test('two steps of one stop are lit together, and Next leaves both', () => {
  // Arrange
  const steps = [2, 4, 4, 6].map((stop) => ({
    stop,
    moment: stop,
    time: `0.0${stop} s`,
    place: 'poll.ts:9',
    wholePlace: 'poll · src/poll.ts:9',
    label: 'here',
    fact: 'delay',
    cell: { isGap: true } as const,
  }))
  const carry: SavedFigure = {
    kind: 'carry',
    id: 'wait',
    title: 'The wait',
    point: 'It grows.',
    steps,
  }

  // Act
  const { nodeHistoryFigures: view } = projectReplayFigures([carry], {
    events: [1, 2, 3, 4, 5, 6].map((sequence) => ({ sequence })),
    selected: 4,
    shownStop: 4,
    isPending: false,
  })

  // Assert
  assert.deepEqual(view?.states[0], {
    current: [1, 2],
    reached: 3,
    now: 'At steps 2 and 3 of 4',
    previous: 2,
    next: 6,
    selected: 4,
  })
})

// Value: protects=the learner who reads a table from top to bottom, whose rows no number of a declared stop may name out of order; their page from controls a recording or a chat put into a text, and from a row that leads nowhere; fails_when=a row carries another name than its time and line, a bidirectional control reaches a title or a label, or a row whose moment the timeline lacks can be pressed; why_new=Cycle 0199; seam=none
test('a row is named by its time and its line, texts lose bidirectional controls, and a row without a moment in the replay has no event to select', () => {
  // Act
  const { nodeHistoryFigures: view } = projectReplayFigures(
    [{ ...RETRIES, title: 'How long\u202E each try waits' }],
    {
      events: [{ sequence: 2 }, { sequence: 4 }],
      selected: 2,
      shownStop: 2,
      isPending: false,
    },
  )

  // Assert
  const [figure] = view?.figures ?? []
  assert.equal(figure?.title, 'How long each try waits')
  assert.deepEqual(
    figure?.kind === 'trace-table' &&
      figure.rows.map(({ sequence, when }) => ({ sequence, when })),
    [
      { sequence: 2, when: '0.02 s · poll.ts:9' },
      { sequence: 4, when: '0.04 s · poll.ts:9' },
      { sequence: undefined, when: '0.06 s · poll.ts:9' },
    ],
  )
})

// Value: protects=a replay saved before figures existed; fails_when=its Study message gains an empty view; why_new=Cycle 0199; seam=none
test('a replay without figures has no figures view', () => {
  // Act and assert
  const timeline: FigureTimeline = {
    events: [],
    selected: undefined,
    shownStop: undefined,
    isPending: false,
  }
  assert.deepEqual(projectReplayFigures(undefined, timeline), {})
  assert.deepEqual(projectReplayFigures([], timeline), {})
})
