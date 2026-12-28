import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type { ConfiguredObservation } from '../configuredStudySchemas'
import type { RecordingIndex } from '../recordingSchemas'
import { ReplayDebugAdapter } from '../replayDebugAdapter'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { recordedStopsOfStudy } from '../replayFigures/recordedStopsOfStudy'
import { figuresOfSavedRecords } from '../replayFigures/savedExplainers'
import type { RecordedEvent } from '../runtimeSupport/evidence'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { projectRecording } from '../utils/projectRecording'
import { recordedInspectionsOfObservation } from '../utils/recordedInspectionsOfObservation'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  LARAVEL_CONTROLLER,
  LARAVEL_FORM,
  laravelStudy,
  servedByPhp,
} from './utils/laravelStudy'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'

/** The film of {@link laravelStudy} without its frames: the page was recorded from 0 to 8,000 ms. */
function filmOf(study: ReturnType<typeof laravelStudy>): RecordingIndex {
  return {
    header: {
      version: 3,
      workspaceKey: study.workspaceKey,
      studyId: study.id,
      instanceId: study.instanceId,
      runId: study.runId,
      runtimeId: study.runId,
      profile: study.profile,
      sourceBuild: {
        revision: 'test',
        dirty: false,
        sourceHash: sha256('test source'),
      },
      createdAt: study.createdAt,
      startedMs: 0,
      clock: 'runtime-receipt-ms',
      sampleIntervalMs: 50,
      owner: { pid: 1, hostname: 'test', sessionId: study.instanceId },
    },
    entries: [],
    status: 'finalized',
    endMs: 8_000,
    lastVerifiedMs: 8_000,
  }
}

/** The journal of a run whose chat went on 200 ms after each of the three pauses. */
const CONTINUED: RecordedEvent[] = [2_400, 2_800, 3_200].map(
  (elapsedMs, position) => ({
    sequence: position + 1,
    type: 'continue.accepted',
    elapsedMs,
    wallTime: '2026-09-20T00:00:10.000Z',
    detail: {},
  }),
)

/** The call stack the editor is given for a recorded pause: each frame's name with its source's hint and origin. */
function shownStackOf(snapshot: ReplayDebugSnapshot | undefined) {
  const messages: (DebugProtocol.Response | DebugProtocol.Event)[] = []
  const adapter = new ReplayDebugAdapter(
    (message) => messages.push(message),
    () => undefined,
    () => undefined,
  )
  adapter.select(snapshot, 'Recorded pause')
  adapter.handleMessage({
    seq: 1,
    type: 'request',
    command: 'stackTrace',
    arguments: { threadId: 1 },
  })
  const response = messages.find((message) => 'request_seq' in message)
  assert.ok(response && 'body' in response)
  return (response.body.stackFrames as DebugProtocol.StackFrame[]).map(
    ({ name, line, source }) => [
      name,
      line,
      source?.presentationHint,
      source?.origin,
    ],
  )
}

// Value: protects=the learner moves through the replay of a press and sees at each moment the side that ran: the page's code, then the PHP that served its request, with the values and the call stack PHP had there; fails_when=a pause in PHP shows the page's file, its values stand in two pairs of quotation marks, or the framework's frames stand plain among the project's; no_claim=how the editor draws them, which a native check shows
test('the replay of a press shows the page code first and then PHP with its own values and call stack', () => {
  // Arrange
  const study = laravelStudy()
  const film = filmOf(study)
  const context = buildRecordingContext(study, CONTINUED, 1, (text) => text)
  const at = (positionMs: number) => projectRecording(film, context, positionMs)
  // Act
  const [page, store, show] = [2_300, 2_700, 3_100].map(at)
  const shown = [page, store, show].map((moment) => [
    moment?.observation?.source.text,
    moment?.observation?.source.line,
    recordedInspectionsOfObservation(moment?.observation),
  ])
  const stack = shownStackOf(store?.debugger)
  // Assert
  assert.deepEqual(shown, [
    [
      LARAVEL_FORM.text,
      6,
      [
        {
          path: 'form.data.title',
          mode: 'value',
          display: '"お茶の時間"',
          type: 'string',
        },
      ],
    ],
    [
      LARAVEL_CONTROLLER.text,
      10,
      [
        { path: "$data['title']", mode: 'value', display: "'お茶の時間'" },
        {
          path: '$request',
          mode: 'type',
          display: 'App\\Http\\Requests\\OrderRequest',
        },
      ],
    ],
    [
      LARAVEL_CONTROLLER.text,
      17,
      [{ path: '$order->id', mode: 'value', display: '61' }],
    ],
  ])
  assert.deepEqual(stack, [
    [
      'App\\Http\\Controllers\\OrderController->store',
      10,
      undefined,
      undefined,
    ],
    [
      'Illuminate\\Routing\\Controller->callAction',
      54,
      'deemphasize',
      'below vendor/',
    ],
  ])
})

// Value: protects=the learner is never told that PHP still stood at a line while the page's film goes on; fails_when=the source, a value or the call stack of a pause stays after PHP went on; no_claim=the words of the empty moment, which every page replay shares
test('between two pauses the replay shows no PHP line, no value and no call stack', () => {
  // Arrange
  const study = laravelStudy()
  const context = buildRecordingContext(study, CONTINUED, 1, (text) => text)
  // Act
  const between = [2_500, 2_900, 4_000].map((positionMs) =>
    projectRecording(filmOf(study), context, positionMs),
  )
  // Assert
  assert.deepEqual(
    between.map(({ observation, debugger: state }) => [observation, state]),
    [
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ],
  )
})

/** What a Trace Table of `$total` shows over pauses in one method of one file, each with the request it belongs to: `*` marks a value that reads as changed. */
function totalsOver(
  pauses: readonly {
    total: string
    line: number
    request?: Parameters<typeof servedByPhp>
  }[],
): string[] {
  const study = laravelStudy()
  const store = study.observations[1]!
  const stops = pauses.map(
    ({ total, line, request }, index): ConfiguredObservation => ({
      ...store,
      id: `php-session:${index + 1}`,
      elapsedMs: 1_000 * (index + 1),
      source: { ...store.source, line },
      apiRequest: request && servedByPhp(...request),
      values: { 'value:$total': total },
      debugger: {
        ...store.debugger!,
        frames: [
          {
            ...store.debugger!.frames[0]!,
            line,
            scopes: [{ name: 'Locals', variables: [0] }],
          },
        ],
        variables: [
          { name: '$total', value: total, type: 'int', children: [] },
        ],
      },
    }),
  )
  const [table] = figuresOfSavedRecords(
    [
      {
        id: 'total',
        kind: 'trace-table',
        title: 'The total',
        point: 'It goes up.',
        columns: [{ label: '$total', fact: '$total' }],
        rows: stops.map((_, index) => ({ stop: index + 1 })),
      },
    ],
    recordedStopsOfStudy(study.configuration, stops),
  )
  assert.ok(table?.kind === 'trace-table')
  return table.rows.flatMap(({ cells }) =>
    cells.map((cell) =>
      'isGap' in cell ? '·' : `${cell.text}${cell.isChanged ? '*' : ''}`,
    ),
  )
}

// Value: protects=a figure says that a value changed only where one run of the method changed it: PHP starts anew for each request, so the `$total` of the second save, or of a poll with the same address, is another variable; fails_when=two requests that ran the same method read as one program, or two pauses of one request as two; no_claim=how the run numbers the requests
test('a figure marks a changed PHP value within one request and never between two requests', () => {
  // Arrange
  type Request = Parameters<typeof servedByPhp>
  const firstLoad: Request = ['GET', '/orders', 2, 1]
  const others: Request[] = [
    // The same address again after the same press, as a page that polls asks it.
    ['GET', '/orders', 2, 2],
    // The first request after another press.
    ['GET', '/orders', 4, 1],
  ]
  const hidden: Request = ['POST', '/[masked]', 2, 1]
  // Act
  const withinOne = [firstLoad, hidden].map((request) =>
    totalsOver([
      { total: '0', line: 9, request },
      { total: '3', line: 10, request },
    ]),
  )
  const betweenTwo = others.map((other) =>
    totalsOver([
      { total: '3', line: 9, request: firstLoad },
      { total: '4', line: 10, request: other },
    ]),
  )
  // Assert
  assert.deepEqual(withinOne, [
    ['0', '3*'],
    ['0', '3*'],
  ])
  assert.deepEqual(betweenTwo, [
    ['3', '4'],
    ['3', '4'],
  ])
})

// Value: protects=the learner finds the press in the Study pane by the requests it sent, with nothing running any more; fails_when=the reopened study does not load, or a pause in PHP stands there without its request; no_claim=the picture and the film beside it
test('a reopened replay lists the pauses of a press with the request that each pause in PHP served', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = { ...laravelStudy(), workspaceKey: library.workspaceKey }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    const view = harness.reader.inspect().view!
    // Assert
    assert.equal(view.study?.studyOutcome, 'demonstrated')
    assert.deepEqual(
      view.moments.map(({ id, pauseName, apiRequestSentence }) => [
        id,
        pauseName?.text,
        apiRequestSentence,
      ]),
      [
        ['browser-session:1', undefined, undefined],
        [
          'php-session:1',
          'After operation 2 · Server code POST /orders · app/Http/Controllers/OrderController.php:10',
          'This PHP code ran for the page\'s POST /orders, sent after operation 2 "Save the entry"; Codebook read the request inside PHP before the application began.',
        ],
        [
          'php-session:2',
          'After operation 2 · Server code GET /orders/61 · app/Http/Controllers/OrderController.php:17',
          'This PHP code ran for the page\'s GET /orders/61, sent after operation 2 "Save the entry"; Codebook read the request inside PHP before the application began.',
        ],
      ],
    )
  } finally {
    await harness.close()
  }
})
