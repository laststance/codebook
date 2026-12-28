import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { ACTIVE_TIMEOUT_MS } from '../constants'
import { createLaravelRunParts } from '../createLaravelRunParts'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { LARAVEL_PROJECT } from './utils/laravelProject'
import {
  laravelRunHarness,
  type LaravelStop,
  PAGE_FILE,
  pageReachesItsSecondStop,
  pausedAt,
  PHP_FILE,
  PHP_TEXT,
  pressAndLeavePageStop,
} from './utils/laravelRunHarness'
import { laravelRunInService } from './utils/laravelRunInService'
import { standInPhp } from './utils/standInPhp'

/** The stops behind the page's first one: three in PHP, then the page again. */
const PHP_BETWEEN_PAGES: LaravelStop[] = [
  { participant: 'server' },
  { participant: 'server' },
  { participant: 'server' },
  { participant: 'browser' },
]

/**
 * A run in the service whose plan is the real one, over an installed application and a stand-in PHP: only that plan says how the stops are numbered.
 * The page's first stop was shown and left when it returns, so the press may reach PHP.
 */
async function plannedRunInService(context: TestContext) {
  const php = await standInPhp()
  context.after(() => php.dispose())
  const unused = (): never => assert.fail('the stand-in serves this run')
  const real = createLaravelRunParts({
    confirmRun: async () => true,
    runClock: { now: () => 0, set: () => () => undefined },
    readCodeLines: async (_compiler, { lines }) => ({ codeLines: [...lines] }),
    debuggerParts: {
      debugger: { launch: unused, continuePause: unused, stop: unused },
      createDebugger: unused,
      createReader: unused,
      readStop: unused,
    },
    inherited: { PATH: php.path, HOME: php.folder },
  })
  const { harness, completed, reopenedStudy } = await laravelRunInService(
    context,
    {
      stops: PHP_BETWEEN_PAGES,
      parts: (parts) => ({
        ...parts,
        resolvePackage: real.resolvePackage,
        plan: real.plan,
      }),
    },
    async (directory) => {
      for (const [name, text] of Object.entries(LARAVEL_PROJECT)) {
        await mkdir(dirname(join(directory, name)), { recursive: true })
        await writeFile(join(directory, name), text)
      }
    },
  )
  await pressAndLeavePageStop(harness)
  /** Lets a request of the press reach a line, shows its pause and continues it. */
  const throughPhp = async (
    stopIndex: number,
    count: number,
  ): Promise<void> => {
    const request = harness.php.hit(
      stopIndex,
      await harness.sent(`${stopIndex}`, 'POST', '/orders'),
    )
    const { pause } = await pausedAt(harness, 'server', count)
    await harness.run.continue('server', pause)
    assert.equal(await request, 'continued')
  }
  const throughPage = async (count: number): Promise<void> => {
    pageReachesItsSecondStop(harness)
    const { pause } = await pausedAt(harness, 'browser', count)
    await harness.run.continue('browser', pause)
  }
  return { harness, throughPhp, throughPage, completed, reopenedStudy }
}

/** Names each observation of a study: its declared place, and where its source stands. */
const placesOf = ({
  observations,
  configuration,
}: Awaited<
  ReturnType<Awaited<ReturnType<typeof plannedRunInService>>['reopenedStudy']>
>) =>
  observations.map(({ declaredIndex, source, debugger: state }) => ({
    declaredIndex,
    line: source.line,
    isPhp: source.text === PHP_TEXT,
    declared: [
      configuration.source,
      ...(configuration.additionalStops ?? []).map((stop) =>
        'source' in stop ? stop.source : stop,
      ),
    ][declaredIndex ?? -1]?.line,
    frame: state?.frames[0],
  }))

// Value: protects=each pause in PHP is shown and saved as the stop that was declared at its line, also behind a stop of the page, and the finished run can be saved; fails_when=the plan, PHP's debugger and the run number the stops in different ways, so a pause carries the words of the next stop and the study is refused; no_claim=PHP itself (laravelPageOnPhp.test.ts)
test('three stops in PHP between two of the page are saved as the stops they were declared as', async (context) => {
  // Arrange
  const { harness, throughPhp, throughPage, completed, reopenedStudy } =
    await plannedRunInService(context)
  // Act
  await throughPhp(1, 2)
  await throughPhp(2, 3)
  await throughPhp(3, 4)
  await throughPage(5)
  await completed()
  const { stopsNotReached, failures } = harness.run.view()
  const study = await reopenedStudy()
  // Assert
  assert.equal(stopsNotReached, undefined)
  assert.deepEqual([...failures], [])
  assert.equal(study.finalOutcome, 'demonstrated')
  assert.deepEqual(
    placesOf(study).map(({ declaredIndex, line, isPhp, declared }) => [
      declaredIndex,
      line,
      isPhp,
      declared,
    ]),
    [
      [0, 1, false, 1],
      [1, 7, true, 7],
      [2, 8, true, 8],
      [3, 10, true, 10],
      [4, 1, false, 1],
    ],
  )
})

// Value: protects=a learner whose middle line did not run reads the name of that line, and the run is saved with the others; fails_when=the count of what ran a line, or the stop that is given up, is that of a neighbour; no_claim=the words of the reason
test('a stop in PHP that was not reached between two that were is named by its own line', async (context) => {
  // Arrange
  const { harness, throughPhp, throughPage, completed, reopenedStudy } =
    await plannedRunInService(context)
  // Act
  await throughPhp(1, 2)
  await throughPhp(3, 3)
  await throughPage(4)
  harness.advance(ACTIVE_TIMEOUT_MS)
  await completed()
  const missed = [...(harness.run.view().stopsNotReached ?? [])].map(
    ({ declaredIndex, stop }) => ({ declaredIndex, stop }),
  )
  const study = await reopenedStudy()
  // Assert
  assert.deepEqual(missed, [{ declaredIndex: 2, stop: `${PHP_FILE}:8` }])
  // The stand-in's debugger read no state, as a real one that did not answer in time: the pause says so and is saved.
  assert.equal(
    placesOf(study)[1]?.frame?.unavailable,
    'The call stack and the values of this stop were not read.',
  )
  assert.deepEqual(
    placesOf(study).map(({ declaredIndex, line }) => [declaredIndex, line]),
    [
      [0, 1],
      [1, 7],
      [3, 10],
      [4, 1],
    ],
  )
  assert.equal(study.configuration.source.path, PAGE_FILE)
})

// Value: protects=a run never shows or saves a pause under the words of a stop where PHP never stood; fails_when=a pause at another line, in another file or in other bytes is taken as its stop; no_claim=why PHP stood there
test('a pause that stands somewhere else than its stop ends the run', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Act
  const request = harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/orders'),
    {
      source: { path: PHP_FILE, hash: 'f'.repeat(64), line: 9, column: 1 },
    },
  )
  await waitUntil(
    () => harness.run.view().status === 'failed',
    'the end of the run',
  )
  // Assert
  assert.equal(await request, 'ended at the stop')
  assert.deepEqual(
    [...harness.run.view().failures],
    [
      `Error: PHP stood at ${PHP_FILE}:9 for stop 1, which is declared at ${PHP_FILE}:7`,
    ],
  )
  assert.equal(harness.run.view().snapshots.length, 1)
})

// Value: protects=a plan that lists other stops than the declaration starts nothing; fails_when=the stops are paired by their order, so one that is missing shifts the others; no_claim=how a plan could come to that
test('a plan whose stops are not the declared ones ends the start', async (context) => {
  // Arrange
  const renumbered = await laravelRunHarness(context, {
    parts: (parts) => ({
      ...parts,
      plan: async (input) => {
        const plan = await parts.plan(input)
        return {
          ...plan,
          stops: plan.stops.map((stop, place) => ({ ...stop, index: place })),
        }
      },
    }),
  })
  // Act
  const refusal: unknown = await renumbered.run
    .prepare()
    .catch((error: unknown) => error)
  // Assert
  assert.match(
    String(refusal),
    /The plan of the Laravel run holds another stop 1 than app\/Http\/Controllers\/OrderController\.php:7/,
  )
  assert.deepEqual(renumbered.steps, ['planned'])
})
