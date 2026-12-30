import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { nodeScriptHelp } from '../nodeScriptHelp'
import { nodeServerHelp } from '../nodeServerHelp'
import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import { NodeServerHistorySinkImpl } from '../nodeServerHistorySink'
import { buildServerReplayModel } from '../utils/buildServerReplayModel'
import { describeServerEventRow } from '../utils/describeNodeServerReplay'

import { editorRun, RUN_STOP_FILE } from './utils/nodeServerEditorRunHarness'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import {
  RESPONSE_200,
  until,
  type HarnessOptions,
} from './utils/nodeServerRunHarness'
import { VERDICTS } from './utils/serverReplayModelOf'
import { debuggerCapture } from './utils/serverRunCapture'

const TEST_TIMEOUT_MS = 15_000

/** The adapter's id of the run's first breakpoint. */
const FIRST_STOP_ID = 7

/** The source of the run's stop, which is declared at 14:3: a query whose first line cannot stop, and the statement behind it. */
const SOURCE = [
  ...Array.from({ length: 12 }, () => ''),
  'export async function rename(tx, values) {',
  '  await tx',
  '    .update(values)',
  '  return values',
  '}',
].join('\n')

/** A run whose stop waits for its module, as js-debug answers a file that is not loaded yet, with its request out once `load` told where the debugger put the stop. */
async function runWithLateModule(run: HarnessOptions = {}) {
  const reports: string[] = []
  const history = new Proxy({} as NodeServerHistorySink, {
    get: (_target, name) => (): false | undefined => {
      if (name === 'takesNothing') return false
      reports.push(String(name))
      return undefined
    },
  })
  const { editor, harness } = await editorRun({
    editor: { breakpointReply: (_requested, id) => ({ id, verified: false }) },
    run: {
      history,
      citedSources: [
        {
          path: 'src/routes/users.ts',
          hash: 'a'.repeat(64),
          text: SOURCE,
          lineCount: 17,
        },
      ],
      ...run,
    },
  })
  return {
    editor,
    harness,
    reports,
    /** The module is loaded: the adapter tells where the breakpoint stands. */
    load: (line: number, column: number): void =>
      editor.adapter.breakpointNews({
        id: FIRST_STOP_ID,
        verified: true,
        line,
        column,
        source: { path: RUN_STOP_FILE },
      }),
    hit: (line: number): void =>
      editor.adapter.stop('breakpoint', [FIRST_STOP_ID], {
        file: RUN_STOP_FILE,
        line,
      }),
    continues: (): number =>
      editor.requests.filter(({ command }) => command === 'continue').length -
      1,
  }
}

// Value: protects=the stop of a database query (native run of 2026-12-27): the debugger moved it from the line of the await to the next line of the chain, and the run took the hit for a breakpoint of the learner's, recorded nothing and stood; fails_when=the hit is the learner's, is not recorded, or the run does not say where the stop stands before the hit and behind it; why_new=no test moved a stop of a module that loads late; seam=the editor's real debugger behind the run, the news js-debug sends when the module is loaded
test(
  'a recorded stop that the debugger moves to the next line of its statement is recorded there, and the run says both lines',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { harness, reports, load, hit, continues } = await runWithLateModule({
      recording: [true],
    })
    const beforeTheModule = harness.run.view().stops
    load(15, 6)
    const beforeTheHit = harness.run.view().stops
    await harness.run.sendRequest('key-1')

    // Act
    hit(15)
    await until(harness, (view) => view.captures[0]?.heldMs !== undefined)
    harness.sender.response.resolve(RESPONSE_200)
    const answered = await until(harness, (view) => view.state === 'responded')
    await harness.run.stop()

    // Assert
    const stop = {
      declaredStopIndex: 0,
      path: 'src/routes/users.ts',
      declaredLine: 14,
    }
    assert.deepEqual(beforeTheModule, [stop])
    assert.deepEqual(beforeTheHit, [{ ...stop, boundLine: 15 }])
    assert.equal(continues(), 1)
    assert.deepEqual(
      answered.recordedStops?.map(({ line, declaredLine }) => ({
        line,
        declaredLine,
      })),
      [{ line: 15, declaredLine: 14 }],
    )
    assert.deepEqual(answered.stopsReached, [0])
    assert.equal(reports.includes('stop'), true)
  },
)

// Value: protects=a chat that declared a line without code: the hit in the next statement is no breakpoint of the learner's, and its values are not told as those of the declared line; fails_when=the run reads learner-paused, records the hit, goes on by itself, cannot be continued by the chat, or does not say what to declare; why_new=such a hit was the learner's; seam=the editor's real debugger behind the run
test(
  'a stop that the debugger puts in another statement holds as the declared stop, says what to declare, and records nothing',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const reason =
      'its declared line 14 holds no code the debugger can stop at, and the debugger put it at 16:3, in another statement; nothing is recorded here, so declare 16:3 or another statement in a new run'
    const { harness, reports, load, hit, continues } = await runWithLateModule({
      recording: [true],
    })
    load(16, 3)
    const beforeTheHit = harness.run.view().stops[0]
    await harness.run.sendRequest('key-1')

    // Act
    hit(16)
    const held = await until(harness, (view) => view.state === 'paused')
    const continuesWhileItHolds = continues()
    assert.ok(held.pause)
    await harness.run.continue(held.pause)
    const continued = harness.run.view()
    await harness.run.stop()

    // Assert
    assert.equal(beforeTheHit?.heldBecause, reason)
    assert.equal(held.pause.stopNumber, 1)
    assert.equal(held.pause.heldBecause, reason)
    assert.deepEqual(held.captures[0]?.facts, {})
    assert.equal(held.captures[0]?.line, 16)
    assert.deepEqual(held.stopsReached, [])
    assert.equal(continuesWhileItHolds, 0)
    assert.equal(continued.state, 'request-in-flight')
    assert.equal(reports.includes('stop'), false)
  },
)

// Value: protects=the learner's own breakpoint at the place the stop was moved to: it stays theirs; fails_when=a pause that names a breakpoint of the learner beside the moved stop is taken for Codebook's; why_new=a moved stop has a new way to be named; seam=the editor's real debugger, a pause that names both breakpoints
test(
  'a breakpoint of the learner at the line a stop was moved to stays the learner’s',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness, load, continues } = await runWithLateModule({
      recording: [true],
    })
    load(16, 3)
    await harness.run.sendRequest('key-1')

    // Act
    editor.adapter.stop('breakpoint', [FIRST_STOP_ID, 12], {
      file: RUN_STOP_FILE,
      line: 16,
    })
    const held = await until(harness, (view) => view.heldPause !== undefined)
    await harness.run.stop()

    // Assert
    assert.equal(held.state, 'learner-paused')
    assert.equal(continues(), 0)
  },
)

// Value: protects=a Bun server, whose stops are armed once it listens: a stop that moved within its statement is no reason to refuse the start or the request; fails_when=the start or the send is refused with another line than declared; why_new=Bun refused every other line; seam=the editor's real debugger behind a Bun launch
test(
  'a Bun server starts and takes its request when the debugger moved a stop within its statement',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun({
      editor: {
        noAutomaticStop: true,
        breakpointReply: (_requested, id) => ({
          id,
          verified: true,
          line: 15,
          column: 6,
        }),
      },
      run: {
        launchLoader: {
          kind: 'bun',
          executable: '/bin/bun',
          version: '1.5.0',
          bootstrap: '/extension/dist/bunInspectorBootstrap.js',
        },
        citedSources: [
          {
            path: 'src/routes/users.ts',
            hash: 'a'.repeat(64),
            text: SOURCE,
            lineCount: 17,
          },
        ],
      },
    })

    // Act
    await harness.run.sendRequest('key-1')
    editor.adapter.stop('breakpoint', undefined, {
      file: RUN_STOP_FILE,
      line: 15,
      column: 6,
    })
    const paused = await until(harness, (view) => view.state === 'paused')
    await harness.run.stop()

    // Assert
    assert.equal(paused.stops[0]?.boundLine, 15)
    assert.equal(paused.captures[0]?.declaredLine, 14)
    assert.equal(paused.pause?.heldBecause, undefined)
  },
)

// Value: protects=the replay of a moved stop: it opens after a reload, is complete, and shows the line the server stood on beside the declared one; fails_when=the journal, the seal or the replay compares the line with the declared one; why_new=no saved stop stood on another line; seam=the sink over a real store, read again
test('a history whose stop stands on a later line than declared opens complete at that line', async (t: TestContext) => {
  // Arrange
  const { repository, learningDirectory } = await openServerRepository(t)
  const header = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const writer = await repository.serverHistories.start(header)
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (text) => text,
  })

  // Act
  sink.openRequest(10, { method: 'POST', path: '/api/items', bodyBytes: 14 })
  sink.markRequestSent(11)
  sink.stop(60, { declaredStopIndex: 0 }, 1, debuggerCapture({ line: 3 }), {
    attribution: 'request',
  })
  sink.response(90, { ...RESPONSE_200, body: '{}', bodyBytes: 2 })
  sink.flush()
  await writer.seal({ elapsedMs: 100, reason: 'stopped' })
  const { repository: reloaded } = await openServerRepository(t, {
    learningDirectory,
  })
  const history = await reloaded.serverHistories.read(header.studyId)

  // Assert
  assert.equal(header.declaredStops[0]?.line, 2)
  assert.equal(history.status, 'complete')
  assert.deepEqual(history.seal?.reasons, [])
  const model = buildServerReplayModel(history, VERDICTS)
  const stop = model.events.find((event) => event.type === 'stop')
  assert.ok(stop)
  assert.equal(stop.source.line, 3)
  assert.match(
    describeServerEventRow(stop, model).heading,
    /:3:\d+ \(declared on line 2\)/,
  )
})

// Value: protects=the chat that names a line to the learner: the help of a server and of a script, and the README, say which of the two lines is the stop's; fails_when=one of them loses the rule or the field that tells it; why_new=nothing told of moved stops; seam=the served help and the packaged README
test('the help of server and script runs and the README tell what a moved stop is', async () => {
  // Arrange
  const readme = await readFile(
    join(__dirname, '..', '..', 'README.md'),
    'utf8',
  )

  // Act
  const helps = [
    nodeServerHelp().attribution.join(' '),
    nodeScriptHelp().movedStops.join(' '),
  ]

  // Assert
  for (const help of helps) {
    assert.match(help, /a later line of the same statement/)
    assert.match(help, /Name line to the learner/)
    assert.match(
      help,
      /RUNTIME_FAILED "Declared breakpoint … is bound at …" names the place to declare; otherwise stops\[\] and the pause say so in heldBecause/,
    )
  }
  assert.match(readme, /On a later line of the same statement/)
  assert.match(
    readme,
    /the run ends before anything is sent, with `RUNTIME_FAILED` and the place to declare/,
  )
})

// Value: protects=a hit that reaches the run ahead of the debugger's news that it moved the stop: js-debug reads its source map between the two; fails_when=such a hit is taken for the learner's, so the run records nothing and stands; why_new=the line of a stop without a place was the declared one alone; seam=the editor's real debugger, a pause before the news
test(
  'a stop that is hit before the debugger tells that it moved it is recorded where it stands',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { harness, load, hit, continues } = await runWithLateModule({
      recording: [true],
    })
    await harness.run.sendRequest('key-1')

    // Act
    hit(15)
    load(15, 6)
    const recorded = await until(
      harness,
      (view) => view.captures[0]?.heldMs !== undefined,
    )
    await harness.run.stop()

    // Assert
    assert.deepEqual(
      [recorded.captures[0]?.line, recorded.captures[0]?.declaredLine],
      [15, 14],
    )
    assert.equal(continues(), 1)
  },
)

// Value: protects=the learner's own breakpoint on the line a Bun stop was declared on, which the debugger moves with the stop: a pause that names no breakpoint stays theirs; fails_when=only the paused line is compared with their breakpoints, so a recorded stop continues their pause; why_new=a moved stop was compared on its new line alone; seam=the editor's real debugger behind a Bun launch and the editor's own list
test(
  'a pause of a Bun server where a stop was moved to stays the learner’s while their breakpoint stands on the declared line',
  { timeout: TEST_TIMEOUT_MS },
  async () => {
    // Arrange
    const { editor, harness } = await editorRun({
      editor: {
        noAutomaticStop: true,
        breakpointReply: (_requested, id) => ({
          id,
          verified: true,
          line: 15,
          column: 6,
        }),
      },
      run: {
        launchLoader: {
          kind: 'bun',
          executable: '/bin/bun',
          version: '1.5.0',
          bootstrap: '/extension/dist/bunInspectorBootstrap.js',
        },
        citedSources: [
          {
            path: 'src/routes/users.ts',
            hash: 'a'.repeat(64),
            text: SOURCE,
            lineCount: 17,
          },
        ],
      },
    })
    const { SourceBreakpoint, Location, Position } = editor.editor
    editor.editorBreakpoints.push(
      new SourceBreakpoint(
        new Location({ fsPath: RUN_STOP_FILE }, new Position(13, 0)),
        true,
      ),
    )
    await harness.run.sendRequest('key-1')

    // Act
    editor.adapter.stop('breakpoint', undefined, {
      file: RUN_STOP_FILE,
      line: 15,
      column: 6,
    })
    const held = await until(harness, (view) => view.heldPause !== undefined)
    await harness.run.stop()

    // Assert
    assert.equal(held.state, 'learner-paused')
    assert.deepEqual(held.captures, [])
  },
)
