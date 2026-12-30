import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import type {
  NodeServerDebuggerInput,
  NodeServerDebuggerPause,
  NodeServerStopTarget,
} from '../nodeServerDebugger'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  EDITOR_WORKSPACE,
  editorHarness,
  LEARNER_BREAKPOINT_ID,
  OWNED_IDS,
  STOP_FILE,
} from './utils/nodeServerEditorHarness'
import { removeTestFolder } from './utils/removeTestFolder'

const SIGNAL = (): AbortSignal => AbortSignal.timeout(5_000)

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** The declared stop of the route in every test. */
const ROUTE_STOP: NodeServerStopTarget = {
  declaredStopIndex: 0,
  path: 'src/routes/users.ts',
  file: STOP_FILE,
  line: 14,
  column: 1,
  hash: 'a'.repeat(64),
  inspections: [],
}

/**
 * Starts the editor's debugger of an extension's server and lets the entry go.
 * @param editor - The editor harness.
 * @param input - What differs from a server run without a request window.
 * @returns The debugger and what it reports, in order.
 */
async function releasedDebugger(
  editor: Awaited<ReturnType<typeof editorHarness>>,
  input: Partial<NodeServerDebuggerInput> = {},
) {
  const stops = input.stops ?? [ROUTE_STOP]
  const debug = editor.createDebuggerFor({
    runId: 'run-9',
    workspace: EDITOR_WORKSPACE,
    citedSources: [],
    stops,
    record: () => undefined,
    ...input,
  })
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/abc',
    packageRoot: input.workspace ?? EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    signal: SIGNAL(),
  })
  const pauses: NodeServerDebuggerPause[] = []
  const arrivals: number[] = []
  debug.subscribe({
    onArrival: (token) => arrivals.push(token),
    onPause: (pause) => pauses.push(pause),
    onResume: () => undefined,
    onEnd: () => undefined,
  })
  await debug.armStops(stops, SIGNAL())
  await debug.releaseEntry(SIGNAL())
  const nextPause = async (): Promise<NodeServerDebuggerPause> => {
    const count = pauses.length
    return waitUntil(() => pauses[count], 'the next pause', 5_000)
  }
  return { debug, arrivals, nextPause }
}

// Value: protects=a paused route says itself which request it works for: the expression is read on its paused frame, and the answer comes with the pause; fails_when=nothing is asked, another frame is, or the answer is dropped, so a run can only guess by time; seam=the editor harness's adapter, which renders a string as js-debug does; no_claim=js-debug's own answer (tools/drive, extension-server)
test('a declared stop comes with the answer that its frame gave, and a pause of the learner is not asked', async () => {
  // Arrange
  const editor = await editorHarness({
    evaluateAnswer: () => ({ result: `'{"method":"POST"}'` }),
  })
  const { debug, arrivals, nextPause } = await releasedDebugger(editor, {
    expressionAtStop: 'askTheServer()',
  })
  // Act
  const reading = nextPause()
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const arrivedFirst = arrivals.length
  const declared = await reading
  editor.adapter.learnerContinues()
  const readingLearners = nextPause()
  editor.adapter.stop('breakpoint', [LEARNER_BREAKPOINT_ID], {
    file: STOP_FILE,
    line: 20,
  })
  const learners = await readingLearners
  // Assert
  assert.equal(arrivedFirst, 1)
  assert.deepEqual(
    [declared.declaredStopIndex, declared.answerAtStop],
    [0, `'{"method":"POST"}'`],
  )
  assert.deepEqual(
    [learners.declaredStopIndex, 'answerAtStop' in learners],
    [undefined, false],
  )
  assert.deepEqual(
    plain(
      editor.requests
        .filter(({ command }) => command === 'evaluate')
        .map((request) => request.arguments),
    ),
    [{ expression: 'askTheServer()', frameId: 1, context: 'repl' }],
  )
  await debug.release()
})

// Value: protects=a frame that cannot answer still pauses the route for the learner; fails_when=the refusal is thrown on and the stop is never reported, so the server stands where nobody sees it; seam=the harness's adapter, which refuses; no_claim=how long an answer may take (vscodeNodeServerDebuggerRequestContext.test.ts)
test('a declared stop whose frame refuses the question is reported without an answer', async () => {
  // Arrange
  const editor = await editorHarness({
    evaluateAnswer: () => {
      throw new Error('evaluation is not possible here')
    },
  })
  const { debug, nextPause } = await releasedDebugger(editor, {
    expressionAtStop: 'askTheServer()',
  })
  // Act
  const reading = nextPause()
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await reading
  // Assert
  assert.deepEqual(
    [pause.declaredStopIndex, 'answerAtStop' in pause],
    [0, false],
  )
  await debug.release()
})

// Value: protects=the runs of pages, servers and scripts ask nothing new of the learner's process and report the pauses that they did; fails_when=an evaluate runs, or the pause gains a member, without the new input; seam=the harness's adapter; no_claim=nothing
test('a run that gives no expression asks nothing at its stops', async () => {
  // Arrange
  const editor = await editorHarness({
    evaluateAnswer: () => ({ result: "'none'" }),
  })
  const { debug, nextPause } = await releasedDebugger(editor)
  // Act
  const reading = nextPause()
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], {
    file: STOP_FILE,
    line: 14,
  })
  const pause = await reading
  // Assert
  assert.equal('answerAtStop' in pause, false)
  assert.equal(
    editor.requests.some(({ command }) => command === 'evaluate'),
    false,
  )
  await debug.release()
})

/** One variable of the paused route as the adapter lists it. */
function variable(
  name: string,
  value: string,
  variablesReference = 0,
): DebugProtocol.Variable {
  return { name, value, variablesReference }
}

/**
 * Captures a stop in a route whose request, a large object, stands before the saved link.
 * @param t - The test, which removes the folder.
 * @param savesLocalsFirst - What the run asks for.
 * @returns The value of each local that the snapshot holds.
 */
async function localsAtRoute(
  t: TestContext,
  savesLocalsFirst: { savesLocalsFirst?: true },
): Promise<Record<string, string | undefined>> {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-answer-at-stop-')),
  )
  t.after(() => removeTestFolder(directory))
  const text = 'export const save = (request, link) => links.push(link)\n'
  const file = join(directory, 'src/routes/users.ts')
  await mkdir(join(directory, 'src/routes'), { recursive: true })
  await writeFile(file, text)
  const editor = await editorHarness({
    scriptedScopes: {
      scopes: [
        {
          name: 'Local: save',
          presentationHint: 'locals',
          variablesReference: 1,
          expensive: false,
        },
      ],
      variables: {
        1: [
          variable('request', 'IncomingMessage {…}', 2),
          variable('link', "'https://links.test/a'"),
        ],
        // A request of Node has more members than a snapshot holds.
        2: Array.from({ length: 80 }, (_unused, index) =>
          variable(`member${index}`, 'null'),
        ),
      },
    },
  })
  const { debug, nextPause } = await releasedDebugger(editor, {
    workspace: directory,
    stops: [{ ...ROUTE_STOP, file, line: 1, hash: sha256(text) }],
    ...savesLocalsFirst,
  })
  const reading = nextPause()
  editor.adapter.stop('breakpoint', [OWNED_IDS[0]!], { file, line: 1 })
  const { snapshot } = await debug.capture(await reading, SIGNAL())
  await debug.release()
  const locals = (snapshot.frames[0]?.scopes ?? [])
    .flatMap((scope) => scope.variables)
    .flatMap((index) => snapshot.variables[index] ?? [])
  return Object.fromEntries(locals.map(({ name, value }) => [name, value]))
}

// Value: protects=a learner at a route sees the link that is about to be saved, not only the insides of Node's request; fails_when=the first large object takes the room of every local behind it, as it does in a run that names its own values; seam=the real capture over the harness's adapter; no_claim=the order in which js-debug lists locals
test('a stop of an extension’s server saves every local before the members of a large one', async (t) => {
  // Act
  const localsFirst = await localsAtRoute(t, { savesLocalsFirst: true })
  const asBefore = await localsAtRoute(t, {})
  // Assert
  assert.equal(localsFirst.link, "'https://links.test/a'")
  assert.equal(asBefore.link, undefined)
})

// Value: protects=no line of a server runs once its run was stopped, also when the Stop comes in the moment before the entry is let go; fails_when=the continue goes out although the run's signal is aborted, so the server's first lines run before its process is ended; seam=a Stop one microtask after the call; no_claim=how long the process then lives
test('an entry is not let go when the run is stopped in that moment', async () => {
  // Arrange
  const editor = await editorHarness({})
  const debug = editor.createDebuggerFor({
    runId: 'run-9',
    workspace: EDITOR_WORKSPACE,
    citedSources: [],
    stops: [ROUTE_STOP],
    record: () => undefined,
  })
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/abc',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    signal: SIGNAL(),
  })
  await debug.armStops([ROUTE_STOP], SIGNAL())
  const run = new AbortController()
  // Act
  const releasing = debug.releaseEntry(run.signal)
  queueMicrotask(() => run.abort())
  // Assert
  await assert.rejects(releasing)
  assert.deepEqual(
    editor.requests.filter(({ command }) => command === 'continue'),
    [],
  )
  await debug.release()
})
