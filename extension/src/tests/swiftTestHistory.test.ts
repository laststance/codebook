import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { test, type TestContext } from 'node:test'

import type { SwiftTestEnd } from '../swiftTestRuntimeTypes'
import { createSwiftTestRunAsker } from '../utils/createSwiftTestRunAsker'
import {
  describeSwiftTestEndHeadline,
  describeSwiftTestEndRegion,
} from '../utils/describeSwiftTestEnd'
import { describeSwiftTestReplayRow } from '../utils/describeSwiftTestReplay'
import { startSwiftTestHistory } from '../utils/startSwiftTestHistory'

import { swiftStopCapture } from './utils/fakeSwiftTestRuntime'
import { openServerRepository } from './utils/nodeServerHistoryFixture'
import {
  swiftPackageTestDeclaration,
  swiftTestDeclaration,
} from './utils/swiftTestHarness'

/** Records one run with both stops and two hits nobody can call the test's through the real recorder and seals it; without an end of its own, as Save does at a pause. */
async function recordSwiftHistory(
  context: TestContext,
  end?: SwiftTestEnd,
  configuration = swiftTestDeclaration(),
) {
  const { repository, learningDirectory } = await openServerRepository(context)
  const instanceId = randomUUID()
  const runId = randomUUID()
  const begun = await startSwiftTestHistory({
    repository,
    workspace: learningDirectory,
    run: {
      instanceId,
      runId,
      createdAtMs: Date.UTC(2026, 11, 24, 2, 0, 0),
      question: 'How does a discount cut the price?',
      configuration,
      configurationHash: 'a'.repeat(64),
    },
    hideRoots: (text) => text.replaceAll('/private/build-folder', '<private>'),
    describeCause: (error) => String(error),
    startBoundMs: 60_000,
  })
  assert.ok('recorder' in begun)
  const { sink } = begun.recorder
  sink.target(0, {
    toolchain: {
      swiftVersion: 'Apple Swift version 6.4.4 (swiftlang-6.4.4.1.2)',
      lldbDapVersion: `lldb-2100.0.1.9 at ${homedir()}`,
    },
    ...(configuration.adapter === 'swiftc-command' && { sourceFileCount: 2 }),
  })
  sink.output(5, 'stdout', 'built in /private/build-folder/build\n')
  const first = swiftStopCapture(0, '200')
  sink.stop(10, 1, first.capture, first.snapshot)
  const second = swiftStopCapture(1, '50')
  sink.stop(20, 2, second.capture, second.snapshot)
  sink.unattributedHit(0)
  sink.unattributedHit(0)
  if (end) sink.end(30, end)
  await begun.recorder.seal(undefined, 10_000)
  const studyId = `${instanceId}_${runId}`
  const { entries } = await repository.swiftTestHistories.read(studyId)
  return { repository, studyId, entries }
}

// Protects: a replay opens from the library after the project and the private build folder are gone, and names neither folder.
test('a recorded Swift test run is a complete replay that names the build by version and count, never by a private folder', async (context) => {
  // Arrange / Act
  const { repository, studyId, entries } = await recordSwiftHistory(context, {
    kind: 'exited',
    result: {
      testReached: true,
      testFunction: 'closure #2 in price tests',
      exitCode: 0,
      testLines: ['ok P2 a discount cuts the price (/private/build-folder/x)'],
    },
    stopsReached: [0, 1],
    stopsNotReached: [],
  })
  const [summary] = await repository.swiftTestHistories.list()
  const target = entries.find((entry) => entry.type === 'target')
  const end = entries.find((entry) => entry.type === 'end')

  // Assert
  assert.equal(repository.resolve(studyId)?.profile, 'swift-test')
  assert.equal(summary?.status, 'complete')
  assert.deepEqual(summary?.captureMissing, [])
  assert.deepEqual(target?.type === 'target' && target.toolchain, {
    swiftVersion: '6.4.4',
  })
  assert.equal(target?.type === 'target' && target.sourceFileCount, 2)
  assert.deepEqual(end?.type === 'end' && end.result?.testLines, [
    'ok P2 a discount cuts the price (<private>/x)',
  ])
  assert.deepEqual(end?.type === 'end' && end.unattributedHits, [
    { stopIndex: 0, hits: 2 },
  ])
  assert.equal(JSON.stringify(entries).includes('/private/build-folder'), false)
  assert.equal(JSON.stringify(entries).includes(homedir()), false)
  assert.equal(
    describeSwiftTestReplayRow(summary),
    "How does a discount cut the price? · Swift test replay · P2 → exit code 0 · 2 of 2 stops · Saved; the chat's explanation is not saved yet",
  )
})

// Protects: a replay of a package's test names the package and the test, and an older Codebook, which cannot read that, leaves its folder alone; a run of a project's command keeps the format every version reads.
test('a recorded test of a package is a complete replay that names its folder, in a format of its own', async (context) => {
  // Arrange / Act
  const testName = 'PriceTests.DiscountTests/testCutsPrice'
  const ofPackage = await recordSwiftHistory(
    context,
    {
      kind: 'exited',
      result: {
        testReached: true,
        exitCode: 0,
        testLines: [
          "Test Case '-[PriceTests.DiscountTests testCutsPrice]' passed (0.001 seconds).",
        ],
      },
      stopsReached: [0, 1],
      stopsNotReached: [],
    },
    swiftPackageTestDeclaration(),
  )
  const ofCommand = await recordSwiftHistory(context)
  const { header } = await ofPackage.repository.swiftTestHistories.read(
    ofPackage.studyId,
  )
  const older = await ofCommand.repository.swiftTestHistories.read(
    ofCommand.studyId,
  )
  const [summary] = await ofPackage.repository.swiftTestHistories.list()
  const target = ofPackage.entries.find((entry) => entry.type === 'target')

  // Assert
  assert.equal(header.formatVersion, 2)
  assert.equal(older.header.formatVersion, 1)
  assert.equal(summary?.status, 'complete')
  assert.equal(
    summary?.adapter === 'swift-package' && summary.packageRoot,
    'packages/pricing',
  )
  assert.equal(summary?.testName, testName)
  assert.equal(target?.type === 'target' && 'sourceFileCount' in target, false)
  assert.equal(
    describeSwiftTestReplayRow(summary),
    "How does a discount cut the price? · Swift test replay · PriceTests.DiscountTests/testCutsPrice → exit code 0 · 2 of 2 stops · Saved; the chat's explanation is not saved yet",
  )
})

// Protects from: a replay that says nothing of the hits Codebook passed, because the run was saved at a pause, stopped or failed.
test('the hits nobody can call the test’s stand at the end of the replay, however the run ended', async (context) => {
  // Arrange
  const stops = { stopsReached: [0, 1], stopsNotReached: [] }
  const ends: Array<SwiftTestEnd | undefined> = [
    undefined,
    { ...stops, kind: 'stopped' },
    {
      ...stops,
      kind: 'failed',
      failure: { code: 'SWIFT_TEST_FAILED', reason: 'debugger-exited' },
    },
  ]

  // Act
  const recorded: Array<[string, string | undefined]> = []
  for (const end of ends) {
    const { entries } = await recordSwiftHistory(context, end)
    const kept = entries.find((entry) => entry.type === 'end')
    if (kept?.type === 'end')
      recorded.push([kept.kind, describeSwiftTestEndRegion(kept).note])
  }

  // Assert
  const note =
    'Stop 1 was hit 2 times on a thread that did not hold the test, while the test ran. Codebook cannot tell whose work that was, so it recorded no values there.'
  assert.deepEqual(recorded, [
    ['stopped', note],
    ['stopped', note],
    ['failed', note],
  ])
})

// Protects: the library and the replay never call a test passed or failed on the exit code of a program that runs every test.
test('the end of a Swift test replay gives the exit code, what the program printed, and a run that never reached the test', () => {
  // Arrange
  const exited = {
    kind: 'exited' as const,
    result: {
      testReached: true,
      exitCode: 1,
      testLines: ['\u001b[31mNOT OK\u001b[0m P2 a discount cuts the price'],
    },
    stopsNotReached: [1],
  }
  const shared = {
    kind: 'exited' as const,
    result: {
      testReached: true,
      exitCode: 0,
      testLines: [],
    },
    stopsNotReached: [],
    unattributedHits: [{ stopIndex: 1, hits: 3 }],
  }
  const missed = {
    kind: 'exited' as const,
    result: { testReached: false, exitCode: 0, testLines: [] },
  }

  // Act
  const region = describeSwiftTestEndRegion(exited)

  // Assert
  assert.deepEqual(region, {
    state: 'Test program exited with code 1',
    note: 'The program printed about this test: NOT OK P2 a discount cuts the price Stops not reached: 2.',
  })
  assert.equal(
    describeSwiftTestEndRegion(shared).note,
    'Stop 2 was hit 3 times on a thread that did not hold the test, while the test ran. Codebook cannot tell whose work that was, so it recorded no values there.',
  )
  assert.equal(
    describeSwiftTestEndHeadline(missed),
    'Test program exited with code 0 without reaching the test',
  )
  assert.equal(
    describeSwiftTestEndHeadline({ kind: 'stopped' }),
    'Stopped by Codebook before the test program ended',
  )
})

// Protects: the learner decides on the script and the test that will really run, and only Run once starts them.
test('the confirmation names the command, the test and its file, and only Run once confirms', async () => {
  // Arrange
  const shown: { title: string; detail: string; label: string }[] = []
  let answer: string | undefined = 'Run once'
  const ask = createSwiftTestRunAsker(
    async (title, detail, label) => {
      shown.push({ title, detail, label })
      return answer
    },
    () => undefined,
  )
  const question = {
    runId: 'abcdef0123456789',
    adapter: 'swiftc-command' as const,
    command: 'scripts/unit-tests',
    testName: 'P2',
    testFile: 'Tests/main.swift',
    testLine: 13,
  }

  // Act
  const confirmed = await ask(question, new AbortController().signal)
  answer = undefined
  const dismissed = await ask(question, new AbortController().signal)

  // Assert
  assert.equal(confirmed, true)
  assert.equal(dismissed, false)
  assert.equal(shown[0]?.title, 'Build and run Swift test P2 once?')
  assert.match(shown[0]?.detail ?? '', /start scripts\/unit-tests/)
  assert.match(shown[0]?.detail ?? '', /pauses in P2 \(Tests\/main\.swift\)/)
  assert.match(shown[0]?.detail ?? '', /runs all its tests/)
  assert.equal(shown[0]?.label, 'Run once')
})

// Protects: a learner agrees to a package's build knowing that it runs the project's manifest, writes to its .build folder and may download.
test('the confirmation of a package names its folder, the test, and what the build does there', async () => {
  // Arrange
  const shown: string[] = []
  const ask = createSwiftTestRunAsker(
    async (title, detail) => {
      shown.push(title, detail)
      return 'Run once'
    },
    () => undefined,
  )
  const testName = 'PriceTests.DiscountTests/testCutsPrice'
  const { signal } = new AbortController()

  // Act
  for (const packageRoot of ['packages/pricing', '.'])
    await ask(
      { runId: 'abcdef01', adapter: 'swift-package', packageRoot, testName },
      signal,
    )

  // Assert
  assert.equal(
    shown[0],
    'Build and run Swift test PriceTests.DiscountTests/testCutsPrice once?',
  )
  assert.match(
    shown[1] ?? '',
    /run `swift build --build-tests` in packages\/pricing and then this one test/,
  )
  assert.match(shown[1] ?? '', /writes to its `\.build` folder and downloads/)
  assert.match(shown[1] ?? '', /may also write or change `Package\.resolved`/)
  assert.match(shown[3] ?? '', /in the root of the repository and then/)
})
