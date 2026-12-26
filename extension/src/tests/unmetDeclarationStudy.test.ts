import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { unmetNoteOf } from '../utils/unmetNoteOf'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { REAL_RUN_OPERATIONS } from './utils/realRunInService'
import { recordedRunInService } from './utils/recordedRunInService'

// Value: protects=the learner of a run that lacked a required value: the study is kept as partial with the value named, reopens after a restart, and its observed result can still be summed up; fails_when=the save or the reopening refuses the continued stop, the summary step or the result's reference is withheld, or the study claims a complete run; no_claim=a real page and debugger (controlled protocol events)
test('a run that went on without a required value saves, reopens and lets the chat sum up its result', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () => configuredRuntimeHarness(context))
  harness.requireUnavailableValue()

  // Act: the chat explains the stop with its other values, goes on and sums up the result.
  service.action({ ...receipt, key: 'one', action: 'repository-click' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  const paused = service.state(record)
  await service.continue(paused.participants.browser.continueArguments!)
  await waitUntil(() => harness.run.view().status === 'completed', 'the result')
  await service.stop(receipt)
  const ended = service.state(record)
  const [observation] = ended.observations
  await service.explain({
    ...receipt,
    key: 'summary',
    snapshotUri: observation!.snapshotUri,
    sourceHash: harness.run.view().snapshots[0]!.source.hash,
    valuePaths: ['value:enabled'],
    interpretation: 'The stop shows that the button was not enabled yet.',
    learningSummary: {
      title: 'Theme',
      question: 'What does the click change?',
      summary: 'The click changes the theme.',
      participants: [{ id: 'page', label: 'Page' }],
      steps: [
        {
          id: 'result',
          from: 'page',
          to: 'page',
          label: 'The page shows the new theme',
          explanation: 'The result conditions held after the click.',
          evidence: 'observed',
          reference: ended.terminalReference!,
        },
      ],
    },
  })
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  assert.equal(ended.finalOutcome, 'partial')
  assert.ok(ended.nextActions.includes('save-learning-summary'))
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  assert.equal(reopened.finalOutcome, 'partial')
  assert.match(
    reopened.observations[0]?.unavailableValues[0]?.reason ?? '',
    /^Required inspection value:nextTheme could not be read at this stop\./,
  )
  assert.match(
    reopened.reason ?? '',
    /^At src\/theme\.ts:1: Required inspection value:nextTheme could not be read/,
  )
  assert.equal(reopened.learningSummary?.content.steps.length, 1)
})

// Protects from: a run whose first checkpoint was saved at its first stop losing every later save, because the stop it then missed moves the study to a format that names the stop of each observation.
test('a study saved at the first stop is saved again once a later stop was not reached, and reopens with both', async (context) => {
  // Arrange: the first stop is saved by a format that keeps no declared index.
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      configuredRuntimeHarness(
        context,
        undefined,
        [
          {
            line: 1,
            column: 7,
            inspections: [{ path: 'enabled', mode: 'value', required: true }],
          },
        ],
        {
          operations: {
            operations: REAL_RUN_OPERATIONS,
            stopOperations: [1, 2],
            controls: { '#amount': { tagName: 'input', type: 'text' } },
          },
        },
      ),
    )
  service.action({ ...receipt, key: 'amount', action: 'repository-operation' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the first stop',
  )
  const atFirstStop = await captureStudy(service, record, library.workspaceKey)
  assert.ok(atFirstStop?.profile === 'repository-browser')
  await library.saveStudy(atFirstStop)

  // Act: the second operation runs past its stop.
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => harness.run.view().status === 'ready', 'operation 1')
  harness.suppressInputPause()
  service.action({ ...receipt, key: 'create', action: 'repository-operation' })
  await waitUntil(
    () => harness.run.view().operations?.[1]?.ack === 'yes',
    'the acknowledged click',
  )
  harness.advance(20_000)
  await waitUntil(() => harness.run.view().status === 'completed', 'the result')
  await service.stop(receipt)
  const atResult = await captureStudy(service, record, library.workspaceKey, {
    priorArchive: atFirstStop,
  })
  assert.ok(atResult)
  await library.saveStudy(atResult)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(atResult.id)

  // Assert
  assert.equal(atFirstStop.observations[0]?.declaredIndex, undefined)
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  assert.deepEqual(
    reopened.observations.map(({ declaredIndex }) => declaredIndex),
    [0],
  )
  assert.deepEqual(
    reopened.stopsNotReached?.map(({ declaredIndex }) => declaredIndex),
    [1],
  )
})

// Protects from: a chat sent in circles by a step it cannot do: a summary is saved with an explanation, which cites a captured value, and this run captured none.
test('a run whose every declared value could not be read is not offered the learning summary step', async (context) => {
  // Arrange: the only declared value is one that only the app's own code can give.
  const { harness, service, receipt, record } = await recordedRunInService(
    context,
    () =>
      configuredRuntimeHarness(context, undefined, [], {
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
        inspectionScope: {
          get nextTheme(): never {
            throw new EvalError('Possible side-effect in debug-evaluate')
          },
        },
        fixture: { source: 'setTheme(nextTheme);\n', citationEndLine: 2 },
        mappings: 'AAAA',
        operations: {
          operations: [REAL_RUN_OPERATIONS[1]!],
          stopOperations: [1],
        },
      }),
  )
  service.action({ ...receipt, key: 'create', action: 'repository-operation' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )

  // Act
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => harness.run.view().status === 'completed', 'the result')
  await service.stop(receipt)

  // Assert
  assert.deepEqual(
    structuredClone(harness.run.view().snapshots).map(({ values }) =>
      Object.keys(values),
    ),
    [[]],
  )
  assert.equal(harness.run.view().finalOutcome, 'partial')
  assert.equal(
    service.state(record).nextActions.includes('save-learning-summary'),
    false,
  )
})

// Protects from: the learner of a slow computer losing the summary and the sequence of a run that reached its result, only because the page answered its first picture too late.
test('a run without its first picture is summed up with its result, saved, and reopens saying which moment is not recorded', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      configuredRuntimeHarness(context, undefined, [], {
        timedOutScreenshots: [1],
      }),
    )

  // Act
  service.action({ ...receipt, key: 'one', action: 'repository-click' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => harness.run.view().status === 'completed', 'the result')
  await service.stop(receipt)
  const ended = service.state(record)
  await service.explain({
    ...receipt,
    key: 'summary',
    snapshotUri: ended.observations[0]!.snapshotUri,
    sourceHash: harness.run.view().snapshots[0]!.source.hash,
    valuePaths: ['value:enabled'],
    interpretation: 'The stop shows that the button was not enabled yet.',
    learningSummary: {
      title: 'Theme',
      question: 'What does the click change?',
      summary: 'The click changes the theme.',
      participants: [{ id: 'page', label: 'Page' }],
      steps: [
        {
          id: 'result',
          from: 'page',
          to: 'page',
          label: 'The page shows the new theme',
          explanation: 'The result conditions held after the click.',
          evidence: 'observed',
          reference: ended.terminalReference!,
        },
      ],
    },
  })
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  const notRecorded =
    'The page drew no picture before the first operation within 10 s, so that moment is not recorded; the run goes on, and its outcome is at most partial.'
  assert.equal(ended.finalOutcome, 'partial')
  assert.ok(ended.nextActions.includes('save-learning-summary'))
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  assert.equal(reopened.reason, notRecorded)
  assert.deepEqual(
    reopened.captures.map((image) => [
      image.phase,
      image.status,
      'reason' in image ? image.reason : undefined,
    ]),
    [
      ['before', 'failed', notRecorded],
      ['paused-browser', 'captured', undefined],
      ['after', 'captured', undefined],
    ],
  )
  assert.equal(reopened.learningSummary?.content.steps.length, 1)
})

// Protects from: a chat told to cite a result picture that does not exist, or a learner left without a summary because only that picture is missing.
test('a run without the picture of its result still offers the summary, which ends with a step that cites nothing', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library } =
    await recordedRunInService(context, () =>
      configuredRuntimeHarness(context, undefined, [], {
        timedOutScreenshots: [3],
      }),
    )
  service.action({ ...receipt, key: 'one', action: 'repository-click' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => harness.run.view().status === 'completed', 'the result')
  await service.stop(receipt)

  // Act
  const ended = service.state(record)
  await service.explain({
    ...receipt,
    key: 'summary',
    snapshotUri: ended.observations[0]!.snapshotUri,
    sourceHash: harness.run.view().snapshots[0]!.source.hash,
    valuePaths: ['value:enabled'],
    interpretation: 'The stop shows that the button was not enabled yet.',
    learningSummary: {
      title: 'Theme',
      question: 'What does the click change?',
      summary: 'The click changes the theme.',
      participants: [{ id: 'page', label: 'Page' }],
      steps: [
        {
          id: 'result',
          from: 'page',
          to: 'page',
          label: 'The page shows the new theme',
          explanation:
            'The result conditions held; the picture of it is missing.',
          evidence: 'unknown',
        },
      ],
    },
  })
  const archive = await captureStudy(service, record, library.workspaceKey)

  // Assert
  assert.equal(ended.terminalReference, undefined)
  assert.ok(ended.nextActions.includes('save-learning-summary'))
  assert.match(
    ended.saveLearningSummary ?? '',
    /gives no terminalReference, because the declared result was not seen or has no picture; unmetDeclarations says which\. Write the final step with evidence unknown and no reference/,
  )
  assert.ok(archive?.profile === 'repository-browser')
  assert.equal(archive.finalOutcome, 'partial')
  assert.equal(archive.learningSummary?.content.steps[0]?.evidence, 'unknown')
})

// Protects from: a learner whose app refused the change losing the replay of what ran, or reading there that the change took place.
test('a run whose declared result was not seen is saved, reopens as not demonstrated with what did not hold, and still offers the summary', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      configuredRuntimeHarness(context, undefined, [], {
        operations: {
          operations: [REAL_RUN_OPERATIONS[1]!],
          stopOperations: [1],
        },
      }),
    )
  service.action({ ...receipt, key: 'create', action: 'repository-operation' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  harness.failAfterWith({ conditionIndex: 0, reason: 'selector-missing' })

  // Act
  const answer = await service.continueToNextState(
    service.state(record).participants.browser.continueArguments!,
  )
  await service.stop(receipt)
  const ended = service.state(record)
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  assert.equal('next' in answer ? answer.next : undefined, 'result-not-seen')
  assert.equal(ended.finalOutcome, 'not-demonstrated')
  assert.equal(ended.terminalReference, undefined)
  assert.ok(ended.nextActions.includes('save-learning-summary'))
  assert.equal(ended.operationStatus, 'Completed · declared result not seen')
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  assert.equal(reopened.finalOutcome, 'not-demonstrated')
  assert.equal(reopened.operation?.afterVerified, false)
  assert.match(
    unmetNoteOf(reopened.observations.at(-1)!, reopened).unmetSentence ?? '',
    /^Operation 1 \(Create Invoice\) was sent, but the declared result was not seen: /,
  )
  assert.equal(
    reopened.captures.find(({ phase }) => phase === 'after')?.status,
    'captured',
  )
})
