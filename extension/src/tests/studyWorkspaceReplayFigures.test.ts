import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { before, test } from 'node:test'

import { NODE_TEST_HISTORY_DIRECTORY } from '../constants'
import { StudyError } from '../errors'
import { readResource } from '../resources'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import { POPUP_SOURCE_TEXT } from './utils/chromeExtensionHistoryFixture'
import {
  openExtensionReplay,
  selectExtensionEvent,
  writeExtensionHistoryFor,
} from './utils/extensionWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { writeServerHistory } from './utils/sealedServerHistory'
import { serverMaterialCiting } from './utils/serverLearningMaterial'
import {
  openServerReplay,
  repositoryOf,
  selectEvent,
  workspaceKeyOf,
} from './utils/serverWorkspaceHarness'
import { lastView, saveTwoStopNodeHistory } from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** What the pane was told last of the first figure: where it stands, and its rows' words. */
const shownFigure = (harness: Harness) => {
  const view = lastView(harness)?.replayFigures
  const [figure] = view?.figures ?? []
  const [state] = view?.states ?? []
  return {
    now: state?.now,
    current: state?.current,
    rows:
      figure?.kind === 'trace-table'
        ? figure.rows.map(({ sequence, when, cells }) => ({
            sequence,
            when,
            texts: cells.map(({ text }) => text),
          }))
        : undefined,
  }
}
/** A Trace Table of one value over the given stops. */
const tableOf = (fact: string, stops: readonly number[]) => ({
  id: 'values',
  kind: 'trace-table',
  title: 'One value at each stop',
  point: 'It stays as it is.',
  columns: [{ label: fact, fact }],
  rows: stops.map((stop) => ({ stop })),
})
/** Presses a control of the first figure that aims at `sequence`, and gives what the pane is told while the move is held on its way there; `end` lets another move overtake it. */
const pressAndHold = async (
  harness: Harness,
  studyId: string,
  sequence: number | undefined,
) => {
  assert.ok(sequence !== undefined, 'the figure’s control aims at an event')
  const held = harness.holdHistoricalDebugPresentation(true)
  harness.receiveContext({
    type: 'node-history-event',
    revision: lastView(harness)!.revision,
    studyId,
    sequence,
  })
  await held.started
  await waitUntil(
    () => lastView(harness)?.nodeHistoryPosition?.pending === true,
    `the pane is told that the replay goes to ${sequence}`,
    READER_RESULT_BOUND_MS,
  )
  return {
    state: lastView(harness)?.replayFigures?.states[0],
    end: (): void =>
      held.reject(
        new Error('Historical debugger presentation was superseded.'),
      ),
  }
}
/** Presses a control of the first figure while an earlier move is still held, ends that one as overtaken and waits until the replay stands at `sequence`. */
const pressOver = async (
  harness: Harness,
  studyId: string,
  sequence: number | undefined,
  overtaken: { end: () => void },
): Promise<void> => {
  assert.ok(sequence !== undefined, 'the figure’s control aims at an event')
  const requestsBefore = harness.reader['selectedNodeHistoryRequest']
  const pressed = selectEvent(harness, studyId, sequence)
  await waitUntil(
    () => harness.reader['selectedNodeHistoryRequest'] > requestsBefore,
    'the second press overtakes the first',
    READER_RESULT_BOUND_MS,
  )
  overtaken.end()
  await pressed
}
/** An explanation of a test replay whose one step cites its result. */
const TEST_CONTENT = {
  question: 'Which theme comes next?',
  title: 'Theme switch',
  summary: 'The test reads the next theme twice.',
  participants: [{ id: 'test', label: 'Theme test' }],
  steps: [
    {
      id: 'result',
      from: 'test',
      to: 'test',
      label: 'Finish test',
      explanation: 'The test passes.',
      evidence: 'observed' as const,
      reference: { type: 'result' as const, sequence: 5 },
    },
  ],
}

// Value: protects=the learner who opens a saved test replay, seeks, crosses a gap, goes back and restarts: its figure shows the recorded values at the replay's one moment; fails_when=the figure is not read at the open, keeps the row of the moment left, or shows one in a gap; why_new=Cycle 0199; seam=the editor's API is the reader harness
test('a test replay opens with its figure at the playhead, which leaves the rows in a gap and lights the earlier row again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: TEST_CONTENT,
      explainers: [tableOf('nextTheme', [2, 4])],
    })

    // Act
    await openServerReplay(harness, studyId)
    const opened = shownFigure(harness)
    const positionAtFirst = lastView(harness)?.nodeHistorySection?.position
    await selectEvent(harness, studyId, 3)
    const inGap = shownFigure(harness)
    await selectEvent(harness, studyId, 4)
    const atSecond = shownFigure(harness)
    await selectEvent(harness, studyId, 2)
    const back = shownFigure(harness)

    // Assert
    assert.deepEqual(opened, {
      now: 'At row 1 of 2',
      current: [0],
      rows: [
        { sequence: 2, when: '0.20 s · theme.ts:1', texts: ['dark'] },
        { sequence: 4, when: '0.30 s · theme.ts:1', texts: ['dark'] },
      ],
    })
    // The summary's own line and the lit row name the moment by one time.
    assert.equal(positionAtFirst, 'Stop 1 of 2 · 0.20 s')
    assert.equal(inGap.now, 'Not recorded at this moment · after row 1')
    assert.deepEqual(inGap.current, [])
    assert.deepEqual(atSecond.current, [1])
    assert.deepEqual(back, opened)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner of a server replay whose chat adds a figure while the replay is open, and the chat that has to see what it shows; fails_when=the open replay needs a reopen, a server's facts, kept by another form than a test's, are not read, or the answer and the resource leave the figure out; why_new=Cycle 0199; seam=the editor's API is the reader harness
test('a figure saved while its server replay is open appears there, and the chat is told what it shows', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { header, sequences } = await writeServerHistory(
      repositoryOf(harness),
      {
        workspaceKey: workspaceKeyOf(harness),
        declaredStops: 2,
        hits: [
          [0, 1],
          [1, 1],
        ],
      },
    )
    const { studyId } = header
    const [first, second] = sequences.stops
    await openServerReplay(harness, studyId)
    const before = lastView(harness)?.replayFigures

    // Act
    const answer = await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: serverMaterialCiting([
        { type: 'request', sequence: sequences.request },
      ]),
      explainers: [tableOf('id', [first!, second!])],
    })
    const shown = shownFigure(harness)
    const resource = await readResource(
      harness.service,
      `codebook://node-history/${studyId}/learning-material`,
    )
    await selectEvent(harness, studyId, sequences.request)
    const atRequest = shownFigure(harness)

    // Assert
    assert.equal(before, undefined)
    assert.deepEqual(shown, {
      now: 'At row 1 of 2',
      current: [0],
      rows: [
        { sequence: first, when: '0.01 s · handler.ts:2', texts: ['7'] },
        { sequence: second, when: '0.02 s · handler.ts:3', texts: ['7'] },
      ],
    })
    assert.deepEqual('explainers' in answer && answer.explainers, [
      {
        id: 'values',
        shows: [`stop ${first}: id = 7`, `stop ${second}: id = 7`],
      },
    ])
    assert.ok('text' in resource)
    assert.deepEqual(JSON.parse(JSON.parse(resource.text).content).explainers, [
      tableOf('id', [first!, second!]),
    ])
    assert.equal(atRequest.now, 'Not recorded at this moment · before row 1')
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who presses a figure's Next twice quickly, as they press Next stop twice; fails_when=the figure still counts from the row being left while the replay is on its way, so the second press asks for the same row and is lost; why_new=review of 0.2.196: Next pressed twice at row 1 of 4 ended at row 2, the transport's Next stop at row 3; seam=the harness's held historical debug presentation, rejected as superseded; no_claim=the page's buttons (the Reader DOM check)
test('Next of a server replay’s figure pressed twice before the first move arrives ends two rows further', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { header, sequences } = await writeServerHistory(
      repositoryOf(harness),
      {
        workspaceKey: workspaceKeyOf(harness),
        declaredStops: 2,
        hits: [
          [0, 1],
          [1, 1],
          [0, 2],
          [1, 2],
        ],
      },
    )
    const { studyId } = header
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: serverMaterialCiting([
        { type: 'request', sequence: sequences.request },
      ]),
      explainers: [tableOf('id', sequences.stops)],
    })
    await openServerReplay(harness, studyId)
    assert.equal(shownFigure(harness).now, 'At row 1 of 4')
    const next = () => lastView(harness)?.replayFigures?.states[0]?.next

    // Act
    const first = await pressAndHold(harness, studyId, next())
    await pressOver(harness, studyId, next(), first)

    // Assert
    const [row1, row2, row3] = sequences.stops
    assert.deepEqual(first.state, {
      current: [],
      reached: 2,
      now: 'Loading…',
      previous: row1,
      next: row3,
      selected: row2,
    })
    assert.equal(shownFigure(harness).now, 'At row 3 of 4')
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who pressed the wrong row and presses the one they came from at once; fails_when=the row being left counts as the one the replay stands at while the move is on its way, so its press sends nothing; why_new=review of 0.2.196, the test replay's own projection; seam=the harness's held historical debug presentation, rejected as superseded; no_claim=the page's buttons (the Reader DOM check)
test('a press on a wrong row of a test replay’s figure can be taken back before the replay arrives there', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: TEST_CONTENT,
      explainers: [tableOf('nextTheme', [2, 4])],
    })
    await openServerReplay(harness, studyId)

    // Act
    const wrong = await pressAndHold(harness, studyId, 4)
    await pressOver(harness, studyId, 2, wrong)

    // Assert: the row whose press sends nothing is the one the replay goes to, not the one it leaves.
    assert.deepEqual(wrong.state, {
      current: [],
      reached: 2,
      now: 'Loading…',
      previous: 2,
      selected: 4,
    })
    assert.equal(shownFigure(harness).now, 'At row 1 of 2')
  } finally {
    await harness.close()
  }
})

// Value: protects=a text the learner typed as a secret, which a recorded value repeats; fails_when=the service hands figures their values before its mask ran, so a cut can hide a part of the secret from the later mask of the answer; why_new=0.2.196 review; seam=the answer is read before the MCP boundary masks it once more
test('the answer to a save has a typed secret masked in its figures before anything of a value is cut', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    await harness.service.registerLearnerSecrets(['dark'])

    // Act
    const answer = await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: TEST_CONTENT,
      explainers: [tableOf('nextTheme', [2, 4])],
    })

    // Assert
    assert.deepEqual('explainers' in answer && answer.explainers, [
      {
        id: 'values',
        shows: ['stop 2: nextTheme = [masked]', 'stop 4: nextTheme = [masked]'],
      },
    ])
  } finally {
    await harness.close()
  }
})

/** What the pane shows of the explanation: its text and the title of its figure, which each save of these tests names alike. */
const shownExplanation = (harness: Harness) => ({
  text: lastView(harness)?.nodeHistoryLearningSummary?.content.summary,
  figure: lastView(harness)?.replayFigures?.figures[0]?.title,
})
/** Saves an explanation whose text and figure have one name. */
const explainAs = (
  harness: Harness,
  studyId: string,
  expectedRevision: number,
  name: string,
) =>
  harness.service.explainNodeHistory({
    studyId,
    expectedRevision,
    content: { ...TEST_CONTENT, summary: name },
    explainers: [{ ...tableOf('nextTheme', [2, 4]), title: name }],
  })

for (const { moment, method } of [
  {
    moment: 'between its explanation and its figures',
    method: 'readLearningMaterial',
  },
  { moment: 'after both were read', method: 'readFigures' },
] as const)
  // Value: protects=the learner who opens a replay while the chat saves a new explanation of it; fails_when=the pane keeps the older text, beside the figures of the newer one or beside its own, until the replay is opened again; why_new=0.2.196 review; seam=the save lands right behind one read of the open
  test(`a save that lands while a replay opens, ${moment}, is what the replay shows`, async (context) => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const store = harness.service.nodeHistoryStore!
      const { studyId } = await saveTwoStopNodeHistory(store)
      await explainAs(harness, studyId, 0, 'first')
      const read = store[method].bind(store) as (
        ...asked: unknown[]
      ) => Promise<unknown>
      const reading = context.mock.method(
        store,
        method,
        async (...asked: unknown[]) => {
          reading.mock.restore()
          const answer = await read(...asked)
          await explainAs(harness, studyId, 1, 'second')
          return answer
        },
      )

      // Act
      await openServerReplay(harness, studyId)

      // Assert
      assert.equal(reading.mock.callCount(), 1)
      assert.deepEqual(shownExplanation(harness), {
        text: 'second',
        figure: 'second',
      })
    } finally {
      await harness.close()
    }
  })

// Value: protects=the learner whose chat saves twice in a row with the replay open; fails_when=the first of the two, whose figures took longer to read, takes the place of the second; why_new=0.2.196 review; seam=the first save's read of its figures is held
test('of two saves with the replay open the later one stays, whichever ends first', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const { studyId } = await saveTwoStopNodeHistory(store)
    await explainAs(harness, studyId, 0, 'first')
    await openServerReplay(harness, studyId)
    let isHeld = false
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    const read = store.readFigures.bind(store)
    const reading = context.mock.method(
      store,
      'readFigures',
      async (...asked: Parameters<typeof read>) => {
        reading.mock.restore()
        isHeld = true
        await released
        return read(...asked)
      },
    )

    // Act
    const second = explainAs(harness, studyId, 1, 'second')
    await waitUntil(() => isHeld, 'the second save reads its figures', 5_000)
    await explainAs(harness, studyId, 2, 'third')
    release()
    const answer = await second

    // Assert
    assert.deepEqual(shownExplanation(harness), {
      text: 'third',
      figure: 'third',
    })
    // The answer to the overtaken save claims no figures of the later one.
    assert.equal(answer.revision, 2)
    assert.equal('explainers' in answer, false)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner who closes the window and opens the replay again: every kind of figure is there with its recorded values; fails_when=a kind is saved but not drawn by a new window, or loses what it names; why_new=Cycle 0209; seam=the editor's API is the reader harness; no_claim=drawing (Reader DOM)
test('a replay reopened after a window reload shows a figure of every kind with its recorded values', async () => {
  // Arrange: two passes of a handler; only the first reaches its second line.
  const harness = await workspaceHarness()
  try {
    const { header, sequences } = await writeServerHistory(
      repositoryOf(harness),
      {
        workspaceKey: workspaceKeyOf(harness),
        declaredStops: 2,
        hits: [
          [0, 1],
          [1, 1],
          [0, 2],
        ],
        facts: [
          { 'value:state': 'idle', 'value:user': 'ada', 'value:kept': '0' },
          { 'value:state': 'busy', 'value:user': 'ada', 'value:kept': '0' },
          {
            'value:state': 'idle',
            'value:user': 'bob',
            'value:kept': '30',
            'value:asked': '10',
          },
        ],
      },
    )
    const { studyId } = header
    const [first, second, third] = sequences.stops
    const words = { title: 'About the handler', point: 'It is recorded.' }
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: serverMaterialCiting([
        { type: 'request', sequence: sequences.request },
      ]),
      explainers: [
        {
          ...words,
          id: 'table',
          kind: 'trace-table',
          columns: [{ label: 'user', fact: 'user' }],
          rows: [{ stop: first }, { stop: third }],
        },
        {
          ...words,
          id: 'carry',
          kind: 'carry',
          steps: [
            { stop: first, fact: 'user', label: 'First' },
            { stop: third, fact: 'user', label: 'Second' },
          ],
        },
        {
          ...words,
          id: 'machine',
          kind: 'state-machine-replay',
          fact: 'state',
          events: [
            { stop: first, label: 'starts' },
            { stop: second, label: 'works' },
            { stop: third, label: 'starts again' },
          ],
        },
        {
          ...words,
          id: 'bet',
          kind: 'place-your-bets',
          question: 'Who comes second?',
          stop: third,
          fact: 'user',
          guesses: ['ada'],
        },
        {
          ...words,
          id: 'switch',
          kind: 'scenario-switch',
          scenarios: [
            { label: 'ada', given: { stop: first, fact: 'user' } },
            { label: 'bob', given: { stop: third, fact: 'user' } },
          ],
          lines: [
            { label: 'asks', stops: [first, third] },
            { label: 'answers', stops: [second, null] },
          ],
        },
        {
          ...words,
          id: 'chain',
          kind: 'operation-state-chain',
          fact: 'kept',
          states: [{ stop: first }, { stop: third, operation: 'keep(30)' }],
        },
        {
          ...words,
          id: 'flow',
          kind: 'flow-dots',
          stop: third,
          unit: 'items',
          ways: [
            { from: 'handler', to: 'store', fact: 'kept' },
            { from: 'store', to: 'handler', fact: 'asked' },
          ],
        },
      ],
    })

    // Act
    await harness.reader.dispose()
    const fresh = harness.createReader()
    await fresh.attach(harness.service)
    await fresh.openLearningReplay(studyId)
    await waitUntil(
      () =>
        lastView(harness)?.nodeHistory?.header.studyId === studyId &&
        !lastView(harness)?.loading,
      'the new window shows the replay',
      READER_RESULT_BOUND_MS,
    )
    const { figures = [], states = [] } = lastView(harness)?.replayFigures ?? {}
    await fresh.dispose()

    // Assert
    const [table, carry, machine, bet, scenarios, chain, flow] = figures
    assert.equal(figures.length, 7)
    assert.ok(table?.kind === 'trace-table')
    assert.deepEqual(
      table.rows.map(({ cells }) => cells[0]?.text),
      ['ada', 'bob'],
    )
    assert.ok(carry?.kind === 'carry')
    assert.equal(carry.steps[1]?.cell.text, 'bob')
    assert.ok(machine?.kind === 'state-machine-replay')
    assert.deepEqual(machine.states, [{ label: 'idle' }, { label: 'busy' }])
    assert.equal(machine.events[2]?.change, 'busy → idle')
    assert.ok(bet?.kind === 'place-your-bets')
    assert.deepEqual(bet.choices, ['ada', 'bob'])
    assert.equal(bet.recorded, 1)
    assert.ok(scenarios?.kind === 'scenario-switch')
    assert.deepEqual(
      scenarios.scenarios.map(({ given, passes }) => [given, passes.length]),
      [
        ['user = ada', 2],
        ['user = bob', 1],
      ],
    )
    assert.ok(chain?.kind === 'operation-state-chain')
    assert.equal(chain.states[1]?.cell.text, '30')
    assert.ok(flow?.kind === 'flow-dots')
    assert.deepEqual(
      flow.ways.map(({ count, dots }) => [count, dots]),
      [
        ['30', 15],
        ['10', 5],
      ],
    )
    assert.equal(states[0]?.now, 'At row 1 of 2')
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner of a Chrome extension replay, whose stop is a pause that lasts over frames; fails_when=a row leads to the capture, which is no moment of the replay, or goes out while the pause lasts; why_new=Cycle 0199; seam=the editor's API is the reader harness
test('a figure of an Extension replay stands at its pauses and stays lit as long as each lasts', async () => {
  // Arrange: a page pause (event 1, capture 2) with a frame inside it, then a worker pause (event 5, capture 6).
  const harness = await workspaceHarness()
  try {
    const { studyId } = await writeExtensionHistoryFor(harness, [
      { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
      {
        at: 101,
        type: 'capture',
        pauseId: 'p1',
        stopIndex: 1,
        context: 'page',
      },
      { at: 150, type: 'frame', kind: 'stream', salt: 'a' },
      { at: 200, type: 'close', pauseId: 'p1' },
      { at: 300, type: 'open', pauseId: 'p2', stopIndex: 1, context: 'page' },
      {
        at: 301,
        type: 'capture',
        pauseId: 'p2',
        stopIndex: 1,
        context: 'page',
      },
      { at: 400, type: 'close', pauseId: 'p2' },
      { at: 500, type: 'result' },
    ])
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: {
        ...TEST_CONTENT,
        steps: [
          {
            ...TEST_CONTENT.steps[0]!,
            reference: {
              type: 'stop',
              sequence: 2,
              sourceHash: sha256(POPUP_SOURCE_TEXT),
              context: 'page',
            },
          },
        ],
      },
      explainers: [tableOf('type', [2, 6])],
    })

    // Act
    await openExtensionReplay(harness, studyId)
    const opened = shownFigure(harness)
    await selectExtensionEvent(harness, studyId, 3)
    const atFrame = shownFigure(harness)
    await selectExtensionEvent(harness, studyId, 4)
    const afterClose = shownFigure(harness)

    // Assert
    assert.deepEqual(opened, {
      now: 'At row 1 of 2',
      current: [0],
      rows: [
        { sequence: 1, when: '0.10 s · popup.js:2', texts: ['"ping"'] },
        { sequence: 5, when: '0.30 s · popup.js:2', texts: ['"ping"'] },
      ],
    })
    assert.deepEqual(atFrame.current, [0])
    assert.equal(afterClose.now, 'Not recorded at this moment · after row 1')
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat that revises an explanation whose figures cannot be read; fails_when=the resource answers as if the replay had none, so the chat learns of them only from a refused save; why_new=0.2.196 review; seam=the figures' file is damaged by hand
test('the learning material says that its figures cannot be read, and what a save can do', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const { studyId } = await saveTwoStopNodeHistory(store)
    await explainAs(harness, studyId, 0, 'first')
    await writeFile(
      join(
        store.learningDirectory,
        NODE_TEST_HISTORY_DIRECTORY,
        studyId,
        'explainers.r1.json',
      ),
      '{',
    )

    // Act
    const resource = await readResource(
      harness.service,
      `codebook://node-history/${studyId}/learning-material`,
    )

    // Assert
    assert.ok('text' in resource)
    const material = JSON.parse(JSON.parse(resource.text).content)
    assert.equal(material.revision, 1)
    assert.equal('explainers' in material, false)
    assert.equal(
      material.explainersUnreadable,
      'The figures saved with this explanation cannot be read. Send explainers with the next save: a list of figures takes their place, and [] takes them away.',
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a chat that revises the explanation of a test replay from what it read; fails_when=a save that lands while the resource is read puts the new revision's figures beside the old text; why_new=0.2.196 hosted review; seam=the save lands right after the store has read the text
test('the learning material of a test replay never answers with the figures of another revision', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!
    const { studyId } = await saveTwoStopNodeHistory(store)
    await explainAs(harness, studyId, 0, 'first')
    const { readLearningMaterialWithWithdrawals } = store
    const reading = context.mock.method(
      store,
      'readLearningMaterialWithWithdrawals',
      async (asked: string) => {
        reading.mock.restore()
        const material = await readLearningMaterialWithWithdrawals.call(
          store,
          asked,
        )
        await explainAs(harness, studyId, 1, 'second')
        return material
      },
    )

    // Act
    const resource = await readResource(
      harness.service,
      `codebook://node-history/${studyId}/learning-material`,
    )

    // Assert
    assert.ok('text' in resource)
    const material = JSON.parse(JSON.parse(resource.text).content)
    assert.deepEqual(
      {
        revision: material.revision,
        figures: material.explainers.map(
          ({ title }: { title: string }) => title,
        ),
      },
      { revision: 2, figures: ['second'] },
    )
  } finally {
    await harness.close()
  }
})

// Value: protects=a small model that corrects its record from the refusal; fails_when=the refusal is worded as a wrong citation of a step, asks for one more read of the history, or repeats itself as its own cause; why_new=Cycle 0199; seam=none
test('a refused figure answers with its own recovery: correct each place and send the whole save again', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )

    // Act
    const refusal = await harness.service
      .explainNodeHistory({
        studyId,
        expectedRevision: 0,
        content: TEST_CONTENT,
        explainers: [tableOf('theme', [2, 4])],
      })
      .catch((error: unknown) => error)

    // Assert
    assert.ok(refusal instanceof StudyError)
    assert.deepEqual(refusal.describe(), {
      code: 'INVALID_REFERENCE',
      message: [
        '2 places in the figures (explainers) must be corrected:',
        '- “values” rows[0]: stop 2 does not hold “theme”. Stop 2 holds nextTheme.',
        '- “values” rows[1]: stop 4 does not hold “theme”. Stop 4 holds nextTheme.',
      ].join('\n'),
      cause: 'Nothing was saved.',
      recovery:
        'Correct each place, then send the whole save again with every figure. A value that its stop does not hold is a gap: its fact goes into "gaps" of the row, or the step gets "gap": true. The formats stand in references/explainer-recorded.md of Codebook\'s skill folder.',
      docs: 'codebook://help/errors/INVALID_REFERENCE',
    })
  } finally {
    await harness.close()
  }
})
