import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy, ObservedPage } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import type { RetainedStudy } from '../retainedStudySchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import { captureStudy } from '../utils/captureStudy'
import {
  findFirstWriteStudySecretLeak,
  hasNewlyKnownSecretInPages,
} from '../utils/hasNewlyKnownSecretInObservation'
import { pagesWhereChanged } from '../utils/pagesWhereChanged'
import { pageWordsOf } from '../utils/pageWordsOf'
import { projectLearningSummary } from '../utils/projectLearningSummary'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { recordedRunInService } from './utils/recordedRunInService'
import { severalPagesStudy } from './utils/severalPagesStudy'
import { shownPagesReplay } from './utils/shownPagesReplay'
import { typedTextStudy } from './utils/typedTextStudy'

/** The one operation of the run: a press on the page of one order. */
const PRESS: RepositoryOperation = {
  kind: 'click',
  title: 'Open the order',
  selector: '#open',
}

/**
 * Runs one press with a stop after it, whose pause and operation the run reports with a page, and pauses there.
 * @param context - The test.
 * @param options.page - The page of the pause.
 * @param options.path - The page that stood in the browser when the press was sent.
 * @param options.declares - Whether the configuration names the page of the press.
 */
async function pausedOnPage(
  context: TestContext,
  {
    page,
    path,
    declares,
  }: { page: ObservedPage; path: string; declares: boolean },
) {
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, async () => {
      const run = await configuredRuntimeHarness(context, undefined, [], {
        operations: {
          operations: [declares ? { ...PRESS, page: path } : PRESS],
          stopOperations: [1],
        },
      })
      // The application has the page the press names.
      const folder = join(run.directory, 'app', path)
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, 'page.tsx'), '')
      return run
    })
  harness.landOn(path, 'document')
  const view = harness.run.view.bind(harness.run)
  // Stands for the part of the run that watches where the page goes.
  harness.run.view = () => {
    const shown = view()
    return {
      ...shown,
      snapshots: shown.snapshots.map((snapshot) => ({ ...snapshot, page })),
      operations: shown.operations!.map((operation) => ({
        ...operation,
        page: path,
      })),
    }
  }
  await service.performAction({
    ...receipt,
    key: 'one',
    action: 'repository-operation',
  })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  /** Reads the run as a checkpoint does, with what the learner typed as a secret by then. */
  const saved = async (
    secrets: string[] = [],
    priorArchive?: RetainedStudy,
  ): Promise<RetainedStudy> => {
    const study = await captureStudy(service, record, library.workspaceKey, {
      secrets: new Set(secrets),
      ...(priorArchive ? { priorArchive } : {}),
    })
    assert.ok(study)
    return study
  }
  return { harness, service, receipt, record, library, directory, saved }
}

/** The pages a study keeps: of its first pause and of its first operation. */
const pagesOf = ({ observations, operations }: RetainedStudy) => [
  observations[0]?.page,
  operations?.[0]?.page,
]

// Value: protects=a learner is never told that a stop belongs to a page nobody saw it on; fails_when=a page that was only asked for, only rendered, or only guessed from the address reads like one the browser showed
test('a page is named by its path, else by its route, and says how Codebook knows it unless the browser showed it', () => {
  // Arrange
  const pages: ObservedPage[] = [
    { path: '/orders/17', route: '/orders/[id]', basis: 'address' },
    { path: '/orders/17', route: '/orders/[id]', basis: 'navigation' },
    { route: '/orders/[id]', basis: 'route' },
    { path: '/orders', basis: 'unconfirmed' },
    // A path the run had to hide names nothing.
    { path: '/[masked]', route: '/orders/[id]', basis: 'address' },
    // Nobody knows that the code belongs to the declared route.
    { path: '/[masked]', route: '/orders/[id]', basis: 'unconfirmed' },
  ]

  // Act
  const words = pages.map(pageWordsOf)

  // Assert
  assert.deepEqual(words, [
    { name: '/orders/17' },
    {
      name: '/orders/17',
      note: 'The page was on its way there; the browser did not show it yet.',
    },
    { name: '/orders/[id]', note: 'Next rendered this route on the server.' },
    {
      name: '/orders (not confirmed)',
      note: 'This is the address at this moment; Codebook did not observe which page the code belongs to.',
    },
    { name: '/orders/[id]' },
    {
      name: '/[masked] (not confirmed)',
      note: 'This is the address at this moment; Codebook did not observe which page the code belongs to.',
    },
  ])
})

// Value: protects=the learner sees in a list where their path goes on to another page, also when it comes back to an earlier one; fails_when=each stop repeats its page, a way back is not told, or a step without a stop makes the same page look new
test('a list of moments names a page where it changes, also on the way back, and not again after a moment without a page', () => {
  // Act
  const cart: ObservedPage = { path: '/cart', basis: 'address' }
  const orders: ObservedPage = { path: '/orders', basis: 'address' }
  const words = pagesWhereChanged([
    undefined,
    cart,
    undefined,
    cart,
    orders,
    cart,
  ])

  // Assert
  assert.deepEqual(words, [
    undefined,
    'on /cart',
    undefined,
    undefined,
    'on /orders',
    'on /cart',
  ])
})

// Value: protects=the page of a new record is one page, although the server knows it by its route and the browser by its path; fails_when=a change of page is told that did not happen, or two records read as one
test('a page known by its route alone is the page of its path beside it, and another path of the route is another page', () => {
  // Act
  const words = pagesWhereChanged([
    { route: '/orders/[id]', basis: 'route' },
    { path: '/orders/17', route: '/orders/[id]', basis: 'address' },
    { path: '/orders/18', route: '/orders/[id]', basis: 'address' },
    { path: '/orders/18', route: '/orders/[id]', basis: 'unconfirmed' },
  ])

  // Assert
  assert.deepEqual(words, [
    'on /orders/[id]',
    undefined,
    'on /orders/18',
    'on /orders/18 (not confirmed)',
  ])
})

// Value: protects=the learner reads that the path went on to another record; fails_when=a stop between two records that knows its route alone makes the one before it forgotten
test('another record is named although a stop between the two knows its route alone', () => {
  // Act
  const words = pagesWhereChanged([
    { path: '/orders/17', route: '/orders/[id]', basis: 'address' },
    { route: '/orders/[id]', basis: 'route' },
    { path: '/orders/18', route: '/orders/[id]', basis: 'address' },
  ])

  // Assert
  assert.deepEqual(words, ['on /orders/17', undefined, 'on /orders/18'])
})

// Value: protects=the chat can say on which page a stop lies, and the learner finds it in the saved study; fails_when=the run resource, the inspection or the saved study leaves out the page of the pause or of the press
test('the page of a pause and of a press is in the run resource, in the inspection and in the study that is opened again', async (context) => {
  // Arrange
  const { service, record, library, directory, saved } = await pausedOnPage(
    context,
    {
      page: { path: '/orders/17', route: '/orders/[id]', basis: 'navigation' },
      path: '/orders',
      declares: true,
    },
  )

  // Act
  const { observations, operations } = service.state(record)
  const inspection = await readResource(service, observations[0]!.inspectionUri)
  await library.saveStudy(await saved())
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(`${service.instanceId}_${record.id}`)

  // Assert
  const page = {
    path: '/orders/17',
    route: '/orders/[id]',
    basis: 'navigation',
  }
  assert.deepEqual(observations[0]?.page, page)
  const [press] = operations ?? []
  assert.ok(press && 'page' in press)
  assert.equal(press.page, '/orders')
  assert.ok('text' in inspection)
  assert.deepEqual(JSON.parse(JSON.parse(inspection.text).content).page, page)
  assert.equal(reopened.version, 34)
  assert.deepEqual(pagesOf(reopened), [page, '/orders'])
})

// Value: protects=a run on one page is saved and read by the Codebook the learner has, whatever the run watched meanwhile; fails_when=the page goes into a study whose format has no place for it, and the save is refused
test('the study of a run that names no pages keeps none', async (context) => {
  // Arrange
  const { saved } = await pausedOnPage(context, {
    page: { path: '/orders', basis: 'address' },
    path: '/orders',
    declares: false,
  })

  // Act
  const study = await saved()

  // Assert
  assert.equal(study.version, 26)
  assert.deepEqual(pagesOf(study), [undefined, undefined])
})

// Value: protects=what the learner typed as a secret does not reach the disk in the path of a page; fails_when=the first save writes a path that holds a secret which became known after the pause
test('a secret that became known after the pause is hidden in the saved page of the pause and of the press', async (context) => {
  // Arrange
  const { saved } = await pausedOnPage(context, {
    page: {
      path: '/reset/maple-word',
      route: '/reset/[token]',
      basis: 'address',
    },
    path: '/reset/maple-word',
    declares: true,
  })

  // Act
  const study = await saved(['maple-word'])

  // Assert
  assert.deepEqual(pagesOf(study), [
    { path: '/[masked]', route: '/reset/[token]', basis: 'address' },
    '/[masked]',
  ])
})

// Value: protects=a study that would still write the secret is stopped before it reaches the disk; fails_when=the check of a first save does not look at the page
test('the check before a first save finds a secret in the page of a pause, and none in a hidden one', () => {
  // Arrange
  const [pause] = severalPagesStudy().observations
  const leakOf = (path: string): string | undefined =>
    findFirstWriteStudySecretLeak(
      [{ ...pause!, page: { path, basis: 'address' } }],
      [],
      undefined,
      undefined,
      new Set(['maple-word', 'mask']),
    )

  // Act
  const leaks = [leakOf('/reset/maple-word'), leakOf('/[masked]')]

  // Assert
  assert.deepEqual(leaks, [
    'Newly entering observation holds an active learner secret.',
    undefined,
  ])
})

// Value: protects=a password that the application put into an address is not written with the page of a press or of the result; fails_when=only the pages of the pauses are looked at
test('the check before a save finds a secret in the page of a press and of the result, and leaves a page that was saved before', () => {
  // Arrange
  const secrets = new Set(['maple-word'])
  const [press] = severalPagesStudy().operations!
  const sent = [{ ...press!, page: '/reset/maple-word' }]

  // Act
  const answers = [
    hasNewlyKnownSecretInPages({ operations: sent }, undefined, secrets),
    hasNewlyKnownSecretInPages(
      { resultPage: '/reset/maple-word' },
      { resultPage: '/orders' },
      secrets,
    ),
    hasNewlyKnownSecretInPages(
      { operations: sent },
      { operations: sent },
      secrets,
    ),
    hasNewlyKnownSecretInPages({ resultPage: '/orders' }, undefined, secrets),
  ]

  // Assert
  assert.deepEqual(answers, [true, true, false, false])
})

// Value: protects=the run goes on and is saved to its end when a secret of an earlier page becomes known; fails_when=the later save hides the page that was saved already and is refused as a changed record
test('a page that was saved stays as it was when a later save knows a secret in it', async (context) => {
  // Arrange
  const { saved } = await pausedOnPage(context, {
    page: { path: '/reset/maple-word', basis: 'address' },
    path: '/reset/maple-word',
    declares: true,
  })
  const first = await saved()

  // Act
  const second = await saved(['maple-word'], first)

  // Assert
  assert.deepEqual(pagesOf(second), pagesOf(first))
  assert.doesNotThrow(() => assertStudyCheckpoint(first, second))
})

for (const { says, change, refusal } of [
  {
    says: 'a pause',
    change: (study: ConfiguredStudy): ConfiguredStudy => ({
      ...study,
      observations: study.observations.map((observation) => ({
        ...observation,
        page: { path: '/reception', basis: 'address' as const },
      })),
    }),
    refusal: 'Captured observation or interpretation history changed.',
  },
  {
    says: 'an operation that was sent',
    change: (study: ConfiguredStudy): ConfiguredStudy => ({
      ...study,
      operations: study.operations!.map((record) => ({
        ...record,
        page: '/reception',
      })),
    }),
    refusal: 'Operation 1 moved backwards or changed after it was accepted.',
  },
])
  // Value: protects=a replay the learner has read does not tell another path the next day; fails_when=a later save puts another page in the place of the saved one
  test(`a later save that changes the page of ${says} is refused`, () => {
    // Arrange
    const study = severalPagesStudy()

    // Act / Assert
    assert.throws(() => assertStudyCheckpoint(study, change(study)), {
      message: refusal,
    })
  })

// Value: protects=a learner who opens the replay after the window was loaded again reads where each stop lies; fails_when=the reader drops the pages of the saved study, or a list repeats one
test('a study opened again names the page of every moment, and in its lists the page where it changes', async () => {
  // Act
  const { moments, recording, replayFigures } = await shownPagesReplay(
    severalPagesStudy(),
    1,
  )

  // Assert
  assert.deepEqual(
    moments.map(({ page, newPage }) => [page, newPage]),
    [
      [{ name: '/reception/bookings/create' }, 'on /reception/bookings/create'],
      [
        {
          name: '/reception/bookings',
          note: 'Next rendered this route on the server.',
        },
        'on /reception/bookings',
      ],
      [
        {
          name: '/reception/bookings',
          note: 'The page was on its way there; the browser did not show it yet.',
        },
        undefined,
      ],
    ],
  )
  assert.deepEqual(recording?.learningSummary?.pages, [
    { stepId: 'send', words: 'on /reception/bookings/create' },
    { stepId: 'draw', words: 'on /reception/bookings' },
  ])
  const [table] = replayFigures!.figures
  assert.ok(table?.kind === 'trace-table')
  assert.deepEqual(
    table.rows.map(({ when }) => when),
    [
      '2.00 s · theme.ts:1 · on /reception/bookings/create',
      '4.00 s · mode.ts:1 · on /reception/bookings',
      '6.00 s · theme.ts:1',
    ],
  )
})

// Value: protects=a path that ends on another page than its last pause says so where the learner reads the result; fails_when=the step of the result has no page, or names the one of the last pause
test('the step that explains the result names the page the result was seen on', () => {
  // Arrange
  const [form] = severalPagesStudy().observations
  const step = { from: 'form', to: 'form', explanation: 'As the code says.' }
  const study = {
    ...severalPagesStudy(),
    resultPage: '/reception/bookings',
    learningSummary: {
      explanationId: 'summary',
      createdAt: '2026-12-29T00:00:00.000Z',
      content: {
        question: 'What happens when I send the form?',
        title: 'Sending a booking',
        summary: 'The form is sent, and the list opens.',
        participants: [{ id: 'form', label: 'Form' }],
        steps: [
          {
            ...step,
            id: 'send',
            label: 'Send the booking',
            evidence: 'observed' as const,
            reference: {
              snapshotUri: form!.snapshotUri,
              sourceHash: form!.source.hash,
            },
          },
          {
            ...step,
            id: 'result',
            label: 'The list opens',
            evidence: 'observed' as const,
            reference: {
              kind: 'terminal' as const,
              configurationHash: 'a'.repeat(64),
              captureHash: 'b'.repeat(64),
            },
          },
        ],
      },
    },
  }

  // Act
  const summary = projectLearningSummary(study)

  // Assert
  assert.deepEqual(summary?.pages, [
    { stepId: 'send', words: 'on /reception/bookings/create' },
    { stepId: 'result', words: 'on /reception/bookings' },
  ])
  // The last pause, which the replay holds while it shows the result, stands on the form's page.
  assert.deepEqual(summary?.resultSteps, [
    { stepId: 'result', page: '/reception/bookings' },
  ])
})

// Value: protects=the replays a learner saved before stay as they are; fails_when=a study without pages gets a field or a word of them
test('a study that names no pages is told to the panes without a word of a page', async () => {
  // Act
  const { moments, recording, replayFigures } = await shownPagesReplay(
    typedTextStudy(),
    1,
  )

  // Assert
  assert.deepEqual(
    moments.map((moment) => ['page' in moment, 'newPage' in moment]),
    [
      [false, false],
      [false, false],
      [false, false],
    ],
  )
  assert.ok(recording?.learningSummary)
  assert.equal('pages' in recording.learningSummary, false)
  const [table] = replayFigures!.figures
  assert.ok(table?.kind === 'trace-table')
  assert.deepEqual(
    table.rows.map(({ when }) => when),
    ['2.00 s · theme.ts:1', '4.00 s · mode.ts:1', '6.00 s · theme.ts:1'],
  )
})

// Value: protects=the learner does not wait 22 s after each stop of a path of many operations: the answer to a continuation comes once the run waits for the next operation; fails_when=only a pause, a result or an end answers it
test('a continuation answers once the run is ready for its next operation', async (context) => {
  // Arrange
  const { harness, service, receipt } = await recordedRunInService(
    context,
    () =>
      configuredRuntimeHarness(context, undefined, [], {
        operations: {
          operations: [PRESS, { ...PRESS, title: 'Open it again' }],
          stopOperations: [1],
        },
      }),
  )
  await service.performAction({
    ...receipt,
    key: 'one',
    action: 'repository-operation',
  })
  const { pause } = await waitUntil(
    () => harness.run.view().participants.browser.snapshot,
    'the stop',
  )
  const startedAtMs = performance.now()

  // Act
  const answer = await service.continueToNextState({
    ...receipt,
    ...pause,
    participant: 'browser',
    answer: 'next',
  })

  // Assert
  assert.ok('state' in answer)
  assert.equal(answer.next, 'ready')
  assert.ok(answer.state.nextActions.includes('repository-operation'))
  assert.ok(performance.now() - startedAtMs < 10_000)
})
