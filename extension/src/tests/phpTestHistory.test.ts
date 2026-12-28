import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { bashScriptConfigSchema } from '../bashScriptConfigSchemas'
import { NodeHistoryRepository } from '../nodeHistoryRepository'
import type { PhpPassedStop, PhpTestView } from '../phpTestRuntimeTypes'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { describeServerEventRow } from '../utils/describeNodeServerReplay'
import { describePhpTestEndRegion } from '../utils/describePhpTestEnd'
import { describePhpTestReplayRow } from '../utils/describePhpTestReplay'
import { presentPhpTestHistory } from '../utils/presentServerHistory'
import { projectPhpTestState } from '../utils/projectPhpTestState'
import { readPhpTestHistoryResource } from '../utils/readPhpTestHistoryResource'
import { startBashScriptHistory } from '../utils/startBashScriptHistory'

import { PHP_CART_HASH, phpStopCapture } from './utils/fakePhpTestRuntime'
import {
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import { filesOfPhpHistory, recordPhpTestRun } from './utils/phpTestHarness'

const PROJECT = '/Users/ada/shop'

/** Opens the learning folder of a repository as another window does after a restart. */
function reopened(learningDirectory: string): NodeHistoryRepository {
  return new NodeHistoryRepository(
    learningDirectory,
    SERVER_WORKSPACE_KEY,
    () => 64,
    async () => 0,
  )
}

/** Reads a resource of a history as the chat does. */
async function readPage(
  repository: NodeHistoryRepository,
  studyId: string,
  suffix?: string,
) {
  const page = await readPhpTestHistoryResource(
    repository.phpTestHistories,
    studyId,
    suffix,
  )
  return JSON.parse(JSON.parse('text' in page ? page.text : '{}').content)
}

async function historyIn(context: TestContext) {
  const { repository, learningDirectory } = await openServerRepository(context)
  return { repository, learningDirectory }
}

// Value: protects=a replay opens from the library after a restart and names what ran the test; fails_when=the versions, the class or the stops are missing, or the project's folder stands in it; no_claim=that a real PHP reports these facts
test('a recorded PHP test run is a complete replay that names its PHP, its test and its exit code, never the project folder', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await historyIn(context)

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT)
  const later = reopened(learningDirectory)
  const [summary] = await later.phpTestHistories.list()
  const { header, entries } = await later.phpTestHistories.read(studyId)
  const target = entries.find((entry) => entry.type === 'target')

  // Assert
  assert.equal(later.resolve(studyId)?.profile, 'php-test')
  assert.equal(summary?.status, 'complete')
  assert.deepEqual(summary?.captureMissing, [])
  assert.deepEqual(target, {
    type: 'target',
    sequence: 1,
    elapsedMs: 0,
    phpVersion: '8.5.13',
    xdebugVersion: '3.5.3',
    phpunitVersion: '13.4.8',
    runner: 'phpunit',
    testClass: 'CartTest',
  })
  assert.deepEqual(
    [header.testFile, header.testName, header.packageRoot],
    ['tests/CartTest.php', 'testTotal', '.'],
  )
  assert.equal(
    (await filesOfPhpHistory(learningDirectory, studyId)).includes(PROJECT),
    false,
  )
  assert.equal(
    describePhpTestReplayRow(summary),
    "How does the cart add a price? · PHP test replay · testTotal → exit code 0 · 2 of 2 stops · Saved; the chat's explanation is not saved yet",
  )
})

// Value: protects=the learner and the chat know which data set of a provider a recorded stop shows; fails_when=one station between the pause and the reopened replay (capture, journal, seal, replay, resource) drops its name; no_claim=how PHPUnit names a set
test('the data set of a PHP stop goes from the pause into the journal and the replay that is opened after a restart', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await historyIn(context)

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT, {
    drive: (run) => {
      run.pauseAt(0, { dataSet: '"one tea"' })
      run.pauseAt(1)
      run.exit(0)
    },
  })
  const later = reopened(learningDirectory)
  const history = await later.phpTestHistories.read(studyId)
  const stops = history.entries.filter((entry) => entry.type === 'stop')
  const replay = presentPhpTestHistory(
    history,
    await later.phpTestHistories.summarize(studyId),
  )
  const shown = replay.shownModel.events
    .filter((event) => event.type === 'stop')
    .map((event) => describeServerEventRow(event, replay.shownModel).body)
  const events = await readPage(later, studyId, 'events')
  const detail = await readPage(later, studyId, `events/${stops[0]!.sequence}`)

  // Assert
  assert.equal(history.seal?.status, 'complete')
  assert.deepEqual(
    stops.map(({ dataSet }) => dataSet),
    ['"one tea"', undefined],
  )
  assert.deepEqual(shown, [
    'App\\Cart->add\nData set: "one tea"\nvalue:$price: 480',
    'App\\Cart->add\nvalue:$this->total: 480',
  ])
  assert.deepEqual(
    events
      .filter((event: { type: string }) => event.type === 'stop')
      .map((event: { dataSet?: string }) => event.dataSet),
    ['"one tea"', undefined],
  )
  assert.equal(detail.dataSet, '"one tea"')
})

// Value: protects=a secret that names a data set, also where the cut at 200 characters falls into it; fails_when=the name is cut before it is hidden, so half of the secret is no longer recognized and is written; no_claim=a secret the run's mask does not know
test('a data set named after a secret and longer than a history keeps leaves no part of the secret in any file', async (context) => {
  // Arrange
  const secret = 'hunter2-correct-horse-battery-staple'
  const { repository, learningDirectory } = await historyIn(context)
  // The secret stands across the 200th character.
  const dataSet = `"${'tea '.repeat(47)}${secret} and more"`

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT, {
    secrets: [secret],
    drive: (run) => {
      run.pauseAt(0, { dataSet })
      run.exit(0)
    },
  })
  const { entries } =
    await reopened(learningDirectory).phpTestHistories.read(studyId)
  const stop = entries.find((entry) => entry.type === 'stop')
  const files = await filesOfPhpHistory(learningDirectory, studyId)

  // Assert
  assert.equal(stop?.dataSet, `"${'tea '.repeat(47)}[masked] an`)
  assert.equal(files.includes('hunter2'), false)
})

// Value: protects=the learner's secrets in every file a run writes; fails_when=a value, an array's member, the output, the question, a class or an exit's file holds a text the run's mask knows; no_claim=a secret the project's own source file holds, which the journal keeps as it is
test('no file of a PHP test history holds a secret that the mask of the run knows', async (context) => {
  // Arrange
  const hidden = 'base64:Zm9vYmFyYmF6cXV4'
  const { repository, learningDirectory } = await historyIn(context)

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT, {
    secrets: [hidden],
    question: `What does ${hidden} open?`,
    drive: (run) => {
      run.print(`key ${hidden} at ${PROJECT}/.env\n`)
      run.pauseAt(1, { shown: `'${hidden}'`, dataSet: `"${hidden}"` })
      run.exit(1)
    },
  })
  const { header, entries } = await repository.phpTestHistories.read(studyId)
  const output = entries.find((entry) => entry.type === 'output')
  const stop = entries.find((entry) => entry.type === 'stop')
  const files = await filesOfPhpHistory(learningDirectory, studyId)

  // Assert
  assert.equal(files.includes('Zm9vYmFy'), false)
  assert.equal(header.question, 'What does [masked] open?')
  assert.equal(output?.text, 'key [masked] at <workspace>/.env\n')
  assert.deepEqual(stop?.facts, { 'value:$this->total': "'[masked]'" })
  assert.deepEqual(
    stop?.debuggerSnapshot.variables.map(({ name, value }) => [name, value]),
    [
      ['$this', 'App\\Cart'],
      ['$item', 'array(1)'],
      ['$price', '480'],
      ['total:private', "'[masked]'"],
      ["['price']", '480'],
    ],
  )
})

// Value: protects=a number that only holds the digits of a secret, live and in the replay alike; fails_when=with `PIN=12345678` the recording turns 123456789 into `[masked]9`, in a value, a fact or the index of an array, or the PIN itself is recorded; no_claim=a number inside of a text, which is hidden as any text
test('a recorded number stays as it was shown live, unless it is a secret as a whole', async (context) => {
  // Arrange
  const { repository } = await historyIn(context)

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT, {
    secrets: ['12345678'],
    drive: (run) => {
      run.pauseAt(1, { shown: '123456789' })
      run.pauseAt(1, { shown: '12345678' })
      run.exit(0)
    },
  })
  const { entries } = await repository.phpTestHistories.read(studyId)
  const stops = entries.filter((entry) => entry.type === 'stop')

  // Assert
  assert.deepEqual(
    stops.map(({ facts, debuggerSnapshot }) => [
      facts,
      debuggerSnapshot.variables[3]?.value,
    ]),
    [
      [{ 'value:$this->total': '123456789' }, '123456789'],
      [{ 'value:$this->total': '[masked]' }, '[masked]'],
    ],
  )
})

// Value: protects=a replay whose files can be compared with the project: a secret that is a part of a file's name does not break the names; fails_when=the header and a stop name one file in two ways; no_claim=the test's method, which the mask may hide
test('a PHP test history names its files as its stops do, also when a secret is a part of the name', async (context) => {
  // Arrange
  const { repository } = await historyIn(context)

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT, {
    secrets: ['CartTest'],
  })
  const { header, entries } = await repository.phpTestHistories.read(studyId)

  // Assert
  assert.equal(header.testFile, 'tests/CartTest.php')
  assert.deepEqual(
    [...header.declaredStops, ...header.sourceHashes].map(({ path }) => path),
    ['src/Cart.php', 'src/Cart.php', 'src/Cart.php'],
  )
  assert.deepEqual(
    entries.flatMap((entry) =>
      entry.type === 'stop' ? [entry.source.path] : [],
    ),
    ['src/Cart.php', 'src/Cart.php'],
  )
})

// Value: protects=an older Codebook in a second editor: it says what to do and keeps the files; fails_when=it answers with a schema's issues, or writes the newer header; no_claim=what the newer format holds
test('a PHP test replay of a newer Codebook is refused with one sentence, and its files stay as they are', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await historyIn(context)
  const studyId = await recordPhpTestRun(repository, PROJECT)
  const headerFile = join(
    learningDirectory,
    'php-tests.v1',
    studyId,
    'header.json',
  )
  const newer = JSON.stringify({
    ...JSON.parse(await readFile(headerFile, 'utf8')),
    formatVersion: 3,
  })
  await writeFile(headerFile, newer)

  // Act
  const read = readPage(repository, studyId)

  // Assert
  await assert.rejects(read, {
    message: 'Recorded by a newer Codebook; update Codebook to open it.',
  })
  assert.equal(await readFile(headerFile, 'utf8'), newer)
})

// Value: protects=an older Codebook beside this one: it knows PHPUnit alone, reads those replays on and says of a Pest one that a newer Codebook recorded it; fails_when=both get one format, so that the older one answers with a schema's issues, or a Pest replay does not open here; no_claim=what the older Codebook shows
test('a replay of a Pest test has a format of its own, and one of PHPUnit keeps the first', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await historyIn(context)

  // Act
  const ofPhpunit = await recordPhpTestRun(repository, PROJECT)
  const ofPest = await recordPhpTestRun(repository, PROJECT, {
    changes: { adapter: 'pest', testName: 'adds a price' },
  })
  const { phpTestHistories } = reopened(learningDirectory)
  const formats = []
  for (const studyId of [ofPhpunit, ofPest]) {
    const { header } = await phpTestHistories.read(studyId)
    formats.push([header.adapter, header.formatVersion])
  }

  // Assert
  assert.deepEqual(formats, [
    ['phpunit', 1],
    ['pest', 2],
  ])
})

// Value: protects=the saved replays of the other languages: what a PHP stop has more is no part of theirs; fails_when=the shared way to the journal writes a field, or another order, into the stop of a Bash run, which its own schema or an older Codebook refuses; no_claim=the Rust and Swift journals beyond the writer they share with Bash
test('the stop of a Bash script run is written into its journal byte for byte as before PHP tests existed', async (context) => {
  // Arrange
  const { repository, learningDirectory } = await historyIn(context)
  const instanceId = '11111111-1111-4111-8111-111111111111'
  const runId = '22222222-2222-4222-8222-222222222222'
  const script = 'echo "$1"\n'
  const hash = sha256(script)
  const stop = { path: 'scripts/say', hash, line: 1, column: 1 }
  const begun = await startBashScriptHistory({
    repository,
    workspace: PROJECT,
    run: {
      instanceId,
      runId,
      createdAtMs: 0,
      configuration: bashScriptConfigSchema.parse({
        version: 1,
        adapter: 'bash',
        book: { bookId: 'tools', revision: 1, nodeId: 'say', anchorIndex: 0 },
        script: 'scripts/say',
        source: stop,
        inspections: [{ path: '$1', mode: 'value', required: true }],
      }),
      configurationHash: 'a'.repeat(64),
    },
    hideRoots: (text) => text,
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)

  // Act
  begun.recorder.sink.stop(
    10,
    1,
    {
      stopIndex: 0,
      source: stop,
      frame: { name: 'main', line: 1, column: 1 },
      facts: [{ path: '$1', mode: 'value', display: '"tea"', type: 'text' }],
      unavailableFacts: [],
      capturedAtMs: 10,
    },
    {
      version: 1,
      frames: [
        {
          name: 'main',
          line: 1,
          column: 1,
          source: { name: 'scripts/say', text: script, hash, line: 1 },
          scopes: [],
        },
      ],
      variables: [],
      limitations: [],
    },
  )
  await begun.recorder.seal(undefined, 60_000)
  const journal = await readFile(
    join(
      learningDirectory,
      'bash-scripts.v1',
      `${instanceId}_${runId}`,
      'events.jsonl',
    ),
    'utf8',
  )

  // Assert
  assert.equal(
    journal.split('\n').find((line) => line.includes('"type":"stop"')),
    '{"type":"stop","sequence":2,"elapsedMs":10,"declaredStopIndex":0,"hit":1,"generation":1,"source":{"path":"scripts/say","hash":"0afb5b170012489ed32af7e5104517a32a05b110e29cf33b6a1d558c1a7288a0","line":1,"column":1},"frame":{"name":"main"},"facts":{"value:$1":"\\"tea\\""},"unavailable":[],"debuggerSnapshot":{"version":1,"frames":[{"name":"main","line":1,"column":1,"source":{"text":"","hash":"0afb5b170012489ed32af7e5104517a32a05b110e29cf33b6a1d558c1a7288a0","line":1,"name":"scripts/say"},"scopes":[]}],"variables":[],"limitations":[]}}',
  )
})

// Value: protects=PHPUnit's own result: Codebook quotes the code and judges nothing; fails_when=a failing test reads as passed, failed or as a fault of the run, or a missed stop gives no reason; no_claim=the words of PHPUnit's report
test('the end of a PHP test replay gives the exit code beside the expected one without a verdict, and why a stop can stay unreached', () => {
  // Act
  const failing = describePhpTestEndRegion({
    kind: 'exited',
    result: { exitCode: 1, expectedExitCode: 0 },
    stopsReached: [0],
    stopsNotReached: [1],
  })
  const whole = describePhpTestEndRegion({
    kind: 'exited',
    result: { exitCode: 0, expectedExitCode: 0 },
    stopsReached: [0],
    stopsNotReached: [],
  })
  const [stopped, stoppedByLearner] = (['codebook', 'learner'] as const).map(
    (stoppedBy) =>
      describePhpTestEndRegion({
        kind: 'stopped',
        stoppedBy,
        stopsReached: [],
        stopsNotReached: [0],
      }),
  )

  // Assert
  assert.deepEqual(failing, {
    state: 'The test ended with exit code 1 (0 expected)',
    note: "Stops not reached: 2. The line did not run in the chosen test, or it ran in code given to `php -r`, where Xdebug does not pause, or Codebook let it pass because the file had changed or nobody could tell which test was running, which the Debug Console says. The test's report says whether it ran at all.",
  })
  assert.deepEqual(whole, { state: 'The test ended with exit code 0' })
  assert.deepEqual(stopped, {
    state: 'Stopped by Codebook before the test ended',
    note: 'Stops not reached: 1.',
  })
  assert.deepEqual(stoppedByLearner, {
    state: 'Stopped in the debugger before the test ended',
    note: 'Stops not reached: 1.',
  })
})

// Value: protects=a stop that was run over in a fork, or that nobody can have seen, is told so in the replay; fails_when=the journal drops the counts or the unseen end, and the line reads as one that never ran; no_claim=which process ran the line
test('a saved PHP test run keeps how often a stop was run over outside the test, and that nobody saw PHP end', async (context) => {
  // Arrange
  const { repository } = await historyIn(context)

  // Act
  const studyId = await recordPhpTestRun(repository, PROJECT, {
    drive: (run) => {
      run.passStop(1, 3)
      run.pauseAt(0)
      run.exit(137, { isEndUnseen: true })
    },
  })
  const { entries } = await repository.phpTestHistories.read(studyId)
  const end = entries.find((entry) => entry.type === 'end')
  assert.ok(end)
  const { state, note } = describePhpTestEndRegion(end)

  // Assert
  assert.deepEqual(end.stopsPassed, [{ stopIndex: 1, count: 3 }])
  assert.equal(end.isEndUnseen, true)
  assert.equal(state, 'The test ended with exit code 137 (0 expected)')
  assert.equal(
    note,
    "Stops not reached: 2. The line did not run in the chosen test, or it ran in code given to `php -r`, where Xdebug does not pause, or Codebook let it pass because the file had changed or nobody could tell which test was running, which the Debug Console says. The test's report says whether it ran at all. PHP ended without telling its debugger, so a stop may have been run over unseen. Stop 2 was run over 3 times outside the chosen test: in a bootstrap file, a data provider, or a forked or another PHP process. Codebook went on there.",
  )
})

/** What the run resource shows of a run with two declared stops. */
function phpTestBlock(changes: Partial<PhpTestView>) {
  return projectPhpTestState({
    controllable: true,
    stopped: false,
    ending: false,
    instanceId: 'instance',
    runId: 'run',
    itemId: undefined,
    hasError: false,
    sanitize: (text) => text.replaceAll('/Users/ada', '~'),
    view: {
      state: 'running',
      testFile: 'tests/CartTest.php',
      testName: 'testTotal',
      packageRoot: '.',
      stops: [
        { index: 0, path: 'src/Cart.php', line: 12 },
        { index: 1, path: 'src/Cart.php', line: 14 },
      ],
      stopsReached: [],
      stopsPassed: [],
      pauseGeneration: 0,
      captures: [],
      outputTail: [],
      outputTruncated: false,
      ...changes,
    },
  }).phpTest
}

// Value: protects=the chat explains the right data set while the test is paused; fails_when=the pause or an earlier capture does not name its set, or a private folder in the name shows; no_claim=the whole resource, which the service test reads
test('the run resource names the data set in the pause and in each capture, and leaves it out for a test without one', () => {
  // Arrange
  const named = phpStopCapture(0, { dataSet: '"/Users/ada/menu.csv"' }).capture
  const plain = phpStopCapture(1).capture

  // Act
  const block = phpTestBlock({
    state: 'paused',
    captures: [plain, named],
    pause: {
      sessionId: 'session',
      threadId: 1,
      generation: 2,
      stopIndex: 0,
      captureIndex: 1,
    },
  })

  // Assert
  assert.equal(block?.pause?.dataSet, '"~/menu.csv"')
  assert.equal(block?.pause?.sourceHash, PHP_CART_HASH)
  assert.deepEqual(
    block?.captures.map((capture) => capture.dataSet),
    [undefined, '"~/menu.csv"'],
  )
  assert.equal('dataSet' in (block?.captures[0] ?? {}), false)
})

// Value: protects=the chat tells the learner the true reason of a missing stop; fails_when=a reason stands beside a run that is still going on, or a stop run over elsewhere reads as reached or as the wrong line, since `stopsNotReached` counts from 0 and a replay from 1; no_claim=the count itself, which the debugger makes
test('the run resource says how often a stop was run over outside the test, and why one was not reached only once PHPUnit ended', () => {
  // Arrange
  const stopsPassed: PhpPassedStop[] = [
    { stopIndex: 0, count: 3 },
    { stopIndex: 1, count: 1 },
  ]

  // Act
  const running = phpTestBlock({ stopsPassed, stopsReached: [0] })
  const ended = phpTestBlock({
    state: 'ended',
    stopsReached: [0],
    result: { exitCode: 0, expectedExitCode: 0 },
  })
  const unseen = phpTestBlock({
    state: 'ended',
    result: { exitCode: 139, expectedExitCode: 0 },
    isEndUnseen: true,
  })

  // Assert
  assert.equal(
    running?.stopsPassedNote,
    'src/Cart.php line 12 was also run over 3 times outside the chosen test. src/Cart.php line 14 was run over once outside the chosen test: in a bootstrap file, a data provider, or a forked or another PHP process. Codebook went on there.',
  )
  assert.equal(running?.stopsNotReachedNote, undefined)
  assert.equal(ended?.stopsPassedNote, undefined)
  assert.equal(
    ended?.stopsNotReachedNote,
    "The line did not run in the chosen test, or it ran in code given to `php -r`, where Xdebug does not pause, or Codebook let it pass because the file had changed or nobody could tell which test was running, which the Debug Console says. The test's report says whether it ran at all.",
  )
  assert.match(
    unseen?.stopsNotReachedNote ?? '',
    /PHP ended without telling its debugger, so a stop may have been run over unseen\.$/,
  )
  assert.equal(unseen?.isEndUnseen, true)
})
