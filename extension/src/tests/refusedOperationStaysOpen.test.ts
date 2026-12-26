import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { unmetNoteOf } from '../utils/unmetNoteOf'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './utils/configuredRuntimeHarness'
import { REAL_RUN_OPERATIONS } from './utils/realRunInService'
import { recordedRunInService } from './utils/recordedRunInService'

const OPERATION_ACTION = 'repository-operation'

/** Copies a value out of the run module's realm. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** Opens a run whose first operation names `#amount`, while the page's field is `#amount-field`. */
function wrongFieldHarness(
  context: TestContext,
  options: Parameters<typeof configuredRuntimeHarness>[3] = {},
  first: RepositoryOperation = REAL_RUN_OPERATIONS[0]!,
): Promise<ConfiguredRuntimeHarness> {
  return configuredRuntimeHarness(context, undefined, [], {
    ...options,
    operations: {
      operations: [first, REAL_RUN_OPERATIONS[1]!],
      stopOperations: [2],
      missingControls: ['#amount', '#missing-field'],
      controls: {
        '#amount-field': { tagName: 'input', type: 'text' },
        '#secret-field': { tagName: 'input', type: 'password' },
      },
    },
  })
}

// Protects from: a wrong selector costing the learner a new run: another start of the application and another agreement, for an operation that never reached the page.
test('the chat sends a refused text again with a corrected selector in the same run, and the saved study and its replay say where it went', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () => wrongFieldHarness(context))
  const amount = { ...receipt, action: OPERATION_ACTION } as const

  // Act: the first call is refused, the second one corrects it.
  await service.performAction({ ...amount, key: 'amount' })
  await waitUntil(
    () => harness.run.view().operationRefused,
    'the refused operation',
  )
  const refused = service.state(record)
  const corrected = {
    ...amount,
    key: 'again',
    correctedSelector: '#amount-field',
  }
  const accepted = await service.performAction(corrected)
  await waitUntil(
    () => harness.run.view().operations?.[0]?.state === 'done',
    'operation 1',
  )
  const repeated = await service.performAction(corrected)
  await service.performAction({ ...amount, key: 'create' })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => harness.run.view().status === 'completed', 'the result')
  await service.stop(receipt)
  const archive = await captureStudy(service, record, library.workspaceKey)
  assert.ok(archive)
  await library.saveStudy(archive)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(archive.id)

  // Assert
  assert.equal(refused.state, 'ready')
  assert.ok(refused.nextActions.includes('repository-operation'))
  assert.equal(refused.operationRefused?.path, 'operations[0].selector')
  assert.equal(
    refused.operationRefused?.message,
    'Operation 1 (Amount) was not sent: #amount matches no unique control on the page.',
  )
  assert.deepEqual(plain(repeated), plain(accepted))
  assert.equal(service.state(record).operationRefused, undefined)
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 31)
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.equal(reopened.operations?.[0]?.correctedSelector, '#amount-field')
  assert.deepEqual(unmetNoteOf(reopened.observations.at(-1)!, reopened), {
    unmetSentence:
      'Operation 1 (Amount) was sent to #amount-field, because Codebook had refused its declared target before anything was sent.',
  })
})

// Value: protects=a chat that repeats a call after a lost answer from being told that its text went to another field than it did; fails_when=the key of a corrected operation is accepted again with another correctedSelector and answers the first receipt, or sends the text a second time; why_new=only the exact repeat was tested; seam=the runtime harness in a real service; no_claim=the wording for a key of another action (service tests)
test('the key of a corrected operation refuses another corrected selector, and nothing is sent again', async (context) => {
  // Arrange
  const { harness, service, receipt, record } = await recordedRunInService(
    context,
    () => wrongFieldHarness(context),
  )
  const amount = { ...receipt, action: OPERATION_ACTION } as const
  await service.performAction({ ...amount, key: 'amount' })
  await waitUntil(
    () => harness.run.view().operationRefused,
    'the refused operation',
  )
  const corrected = {
    ...amount,
    key: 'again',
    correctedSelector: '#amount-field',
  }
  await service.performAction(corrected)
  await waitUntil(
    () => harness.run.view().operations?.[0]?.state === 'done',
    'operation 1',
  )
  const inputsSent = harness.inputRequests.length

  // Act
  const elsewhere = service.performAction({
    ...corrected,
    correctedSelector: '#secret-field',
  })
  const { correctedSelector: _dropped, ...withoutCorrection } = corrected
  const uncorrected = service.performAction(withoutCorrection)

  // Assert
  await assert.rejects(elsewhere, { code: 'IDEMPOTENCY_CONFLICT' })
  await assert.rejects(uncorrected, { code: 'IDEMPOTENCY_CONFLICT' })
  assert.equal(harness.inputRequests.length, inputsSent)
  assert.equal(service.state(record).state, 'ready')
})

// Protects from: a chat that quietly sends a declared operation somewhere else than the declaration says.
test('a corrected selector is refused as long as the run refused no operation', async (context) => {
  // Arrange
  const { harness, service, receipt } = await recordedRunInService(
    context,
    () => wrongFieldHarness(context),
  )

  // Act
  const early = service.performAction({
    ...receipt,
    key: 'amount',
    action: OPERATION_ACTION,
    correctedSelector: '#amount-field',
  })

  // Assert
  await assert.rejects(early, {
    code: 'INVALID_CONFIGURATION',
    message:
      'correctedSelector is taken only for an operation the run refused unsent, while the run resource shows operationRefused. Nothing was sent.',
  })
  assert.equal(harness.run.view().operations?.[0]?.state, 'not-run')
})

// Protects from: a password that the chat wrote, or that the learner is asked for, going to a field the chat names after a refusal.
test('a refusal about a secret ends the run: no corrected selector is offered', async (context) => {
  for (const operation of [
    {
      kind: 'text',
      title: 'Password from the chat',
      selector: '#secret-field',
      text: 'correct horse',
    },
    {
      kind: 'text',
      title: 'Password of the learner',
      selector: '#missing-field',
      secret: 'ask-learner',
    },
  ] satisfies RepositoryOperation[]) {
    // Arrange
    const harness = await wrongFieldHarness(context, {}, operation)
    await harness.run.prepare()

    // Act
    harness.run.action('op-1', OPERATION_ACTION, {
      learnerSecret: 'correct horse',
    })
    await waitUntil(() => harness.run.view().status === 'failed', 'the end')

    // Assert
    assert.equal(harness.run.view().operationRefused, undefined)
    assert.equal(harness.run.view().operationFailure?.sent, 'not-sent')
    assert.deepEqual(plain(harness.inputRequests), [])
  }
})

// Protects from: a run with the learner's own sign-in operating a control the learner never agreed to in the editor.
test('a refused operation ends a run that uses the learner’s saved session', async (context) => {
  // Arrange
  const harness = await wrongFieldHarness(context, {
    savedSession: { admission: 'saved' },
  })
  await harness.run.prepare()

  // Act
  harness.run.action('op-1', OPERATION_ACTION)
  await waitUntil(() => harness.run.view().status === 'failed', 'the end')

  // Assert
  assert.equal(harness.run.view().operationRefused, undefined)
  assert.equal(harness.run.view().operationFailure?.code, 'INPUT_NOT_ACCEPTED')
})
