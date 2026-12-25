import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'

const OPERATION_ACTION = 'repository-operation'
/** The text a learner's todo gets, typed into the app's own field. */
const typeTodo: RepositoryOperation = {
  kind: 'text',
  title: 'Type the todo',
  selector: '#new',
  text: 'Buy milk',
}
const addTodo: RepositoryOperation = {
  kind: 'click',
  title: 'Add the todo',
  selector: '#add',
}
/** The condition two chats wrote after a typed text (Solid's todos and Remix's demos/spa, 2026-12-25). */
const TYPED_VALUE = {
  kind: 'visible',
  selector: '#new[value="Buy milk"]',
} as const

// Value: protects=the learner's one run: a chat that checks the typed text with [value="…"] reaches the result, and the run says what was compared; fails_when=the condition asks for the HTML attribute and the run ends with OPERATION_AFTER_NOT_MET, or the run resource does not name the comparison; no_claim=a real page, which livePropertyConditions.test.ts reads in Chrome
test('a run whose after compares a typed value completes, and says it compared what the field holds', async (context) => {
  // Arrange: typing changes what the field holds, never its value attribute.
  const { run, showBeforePage, showAfterPage } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      after: [TYPED_VALUE],
      operations: { operations: [typeTodo], stopOperations: [1] },
    },
  )
  showBeforePage([{ selector: '#new', textContent: '', value: '' }])
  showAfterPage([{ selector: '#new', textContent: '', value: 'Buy milk' }])
  await run.prepare()

  // Act
  run.action('type', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')

  // Assert
  assert.equal(run.view().operation?.afterVerified, true)
  assert.deepEqual(
    [...(run.view().conditionNotes ?? [])],
    [
      'The condition on #new[value="Buy milk"] was compared with what the form field holds now, not with its HTML attribute.',
    ],
  )
})

// Value: protects=the learner's run and the truth of its result when an earlier operation typed the text the after asks for: the last operation is still sent, and the result is proven by the attribute the app writes itself; fails_when=the run ends before the last operation because the condition holds already, or it calls the result verified by the text typed before; no_claim=an app that never writes the attribute, whose run ends with the condition named
test('an after that the typed text already meets is proven by the attribute the app writes after the last operation', async (context) => {
  // Arrange: the field holds the text before the click; only the app's answer to the click writes the attribute.
  const { run, showBeforePage, showAfterPage } = await configuredRuntimeHarness(
    context,
    undefined,
    [],
    {
      after: [TYPED_VALUE],
      operations: { operations: [typeTodo, addTodo], stopOperations: [2] },
    },
  )
  showBeforePage([{ selector: '#new', textContent: '', value: 'Buy milk' }])
  showAfterPage([
    {
      selector: '#new[value="Buy milk"]',
      textContent: '',
      value: 'Buy milk',
      attributes: { value: 'Buy milk' },
    },
  ])
  await run.prepare()
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'typed')

  // Act
  run.action('add', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')

  // Assert
  assert.equal(run.view().operation?.afterVerified, true)
  assert.deepEqual(
    [...(run.view().conditionNotes ?? [])],
    [
      'The condition on #new[value="Buy milk"] already held by what the form field held before the input, so it was read by its HTML attribute.',
    ],
  )
})
