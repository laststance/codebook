import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { presentServerHistory } from '../utils/presentServerHistory'
import { projectServerReplayViews } from '../utils/projectServerReplayViews'

import { openServerRepository } from './utils/nodeServerHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { writeServerHistory } from './utils/sealedServerHistory'

before(async () => {
  await realProcessStart(process.pid)
})

/** A sealed fixture history of one stop that was reached, presented as the workspace presents it, with the entries the test-shaped view holds. */
async function presented(
  context: Parameters<typeof openServerRepository>[0],
  declaredStops = 1,
) {
  const { repository } = await openServerRepository(context)
  const { header, sequences } = await writeServerHistory(repository, {
    declaredStops,
    output: ['created\n'],
  })
  const store = repository.serverHistories
  const replay = presentServerHistory(
    await store.read(header.studyId),
    await store.summarize(header.studyId),
  )
  return { replay, sequences }
}

/** The input of one projection at the entry with `sequence`, counting how often a view generation is taken. */
function inputAt(
  replay: Awaited<ReturnType<typeof presented>>['replay'],
  sequence: number,
  options: {
    memo?: Parameters<typeof projectServerReplayViews>[0]['memo']
  } = {},
) {
  const generations = { taken: 0 }
  const input: Parameters<typeof projectServerReplayViews>[0] = {
    replay,
    selected: replay.history.entries.find(
      (entry) => entry.sequence === sequence,
    ),
    leavingPosition: undefined,
    opening: false,
    memo: options.memo,
    nextGeneration: () => ++generations.taken,
    learningMaterial: undefined,
    sectionContext: () => ({ applicationClosed: false, marks: {} }),
  }
  return { input, generations }
}

// protects=the Application view is projected once per shown moment and reused while the moment is the same; fails_when=every refresh projects the whole output again and takes a new generation; no_claim=the pane's drawing
test('the Application view of one moment is projected once and reused on the next refresh', async (context) => {
  // Arrange
  const { replay, sequences } = await presented(context)
  const first = inputAt(replay, sequences.stops[0]!)
  const { memo } = projectServerReplayViews(first.input)
  const again = inputAt(replay, sequences.stops[0]!, { memo })

  // Act
  const second = projectServerReplayViews(again.input)

  // Assert
  assert.equal(first.generations.taken, 1)
  assert.equal(again.generations.taken, 0)
  assert.equal(second.memo, memo)
})

// protects=a new shown moment takes a new generation and a new view; fails_when=a moved playhead keeps the earlier moment's view; no_claim=the contents of the view
test('moving to another moment projects a new Application view with the next generation', async (context) => {
  // Arrange
  const { replay, sequences } = await presented(context)
  const { memo } = projectServerReplayViews(
    inputAt(replay, sequences.stops[0]!).input,
  )
  const moved = inputAt(replay, sequences.response!, { memo })

  // Act
  const result = projectServerReplayViews(moved.input)

  // Assert
  assert.equal(moved.generations.taken, 1)
  assert.notEqual(result.memo.key, memo.key)
  assert.equal(
    result.views.nodeHistoryApplication?.response?.state,
    'Response 201 · application/json',
  )
})

// protects=a selection that is going to another event names its position with the loading suffix and the Application header while it loads; fails_when=the pending moment shows the old event's position without the loading mark; no_claim=the load itself
test('a selection going to the response reads the response position with the loading suffix', async (context) => {
  // Arrange
  const { replay, sequences } = await presented(context)
  const responsePosition = replay.shownModel.indexBySequence.get(
    sequences.response!,
  )
  const { input } = inputAt(replay, sequences.stops[0]!)

  // Act
  const result = projectServerReplayViews({
    ...input,
    leavingPosition: responsePosition,
  })

  // Assert
  assert.match(result.views.nodeHistorySection?.position ?? '', / · loading…$/)
})

// protects=the strip of a server's replay counts requests, output and answers as stops, or gives a stop another number than the summary does; fails_when=an event that is no stop is named by a stop's number; no_claim=the words around the names (describeReplayMoment.test.ts)
test('a server’s replay names its request, its stop, its output and its answer for the strip', async (context) => {
  // Arrange: three stops were declared, and the first was reached.
  const { replay, sequences } = await presented(context, 3)
  const eventsOf = (type: string): number[] =>
    replay.shownModel.events
      .filter((event) => event.type === type)
      .map(({ sequence }) => sequence)

  // Act
  const placeAt = (sequence: number) =>
    projectServerReplayViews(inputAt(replay, sequence).input).views
      .nodeHistorySection?.moment

  // Assert
  assert.deepEqual(
    [
      placeAt(eventsOf('request')[0]!),
      placeAt(sequences.stops[0]!),
      placeAt(eventsOf('output')[0]!),
      placeAt(sequences.response!),
    ],
    [
      { kind: 'event', name: 'recorded request' },
      { kind: 'state', name: 'stop 1 of 3' },
      { kind: 'event', name: 'recorded output' },
      { kind: 'event', name: 'recorded response' },
    ],
  )
})

// protects=the strip of a server's, a script's, a Rust, Swift, Bash or PHP replay says that a state is recorded while the summary says that its source is unavailable; fails_when=a stop whose source does not match its frame is named as a recorded one; no_claim=how a source comes to differ, and the words around the names (describeReplayMoment.test.ts)
test('a stop whose source cannot be shown is no recorded state for the strip either', async (context) => {
  // Arrange
  const { replay, sequences } = await presented(context)
  const { input } = inputAt(replay, sequences.stops[0]!)
  const stop = input.selected
  assert.ok(stop?.type === 'stop')

  // Act: the source of the frame is not the one the stop was recorded with.
  const { views } = projectServerReplayViews({
    ...input,
    selected: { ...stop, source: { ...stop.source, line: 40 } },
  })

  // Assert
  assert.deepEqual(views.nodeHistorySection?.moment, {
    kind: 'missing',
    name: 'stop 1 of 1',
  })
  assert.equal(
    views.nodeHistorySection.unverified,
    'Recorded source unavailable for this stop.',
  )
})
