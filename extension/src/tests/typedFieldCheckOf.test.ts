import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CdpErrorAnswer } from '../runtimeSupport/utils/cdpErrorAnswer'
import { CdpRequestTimeoutError } from '../runtimeSupport/utils/cdpRequestTimeoutError'
import { TextControlRefusal } from '../utils/textControlRefusal'
import { typedFieldCheckOf } from '../utils/typedFieldCheckOf'

// Value: protects=which failures of the check after a typed text let the run go on, and what each says of the field; fails_when=a refusal that read nothing counts as another text, or an answer nobody can read, a request without an answer or a lost browser lets the run go on; why_new=the tests with a real page start Chrome, so the mutation job never runs them; seam=the failures as the page's channel throws them; no_claim=when a real page gives each (configuredOperations.test.ts)
test('only a field that read another text counts as changed, and only an answer of the page lets a text go on', () => {
  // Arrange
  const refused = (reason: string | undefined): Error =>
    new TextControlRefusal('Operation 1 (Search) verify failed', reason)

  // Act
  const goesOn = [
    refused('input-result-changed'),
    refused('input-focus-changed'),
    refused('input-obscured'),
    refused('input-not-editable'),
    refused('unique-text-control-required'),
    new CdpErrorAnswer('Runtime.callFunctionOn', 'Cannot find context'),
  ].map((error) => typedFieldCheckOf(error, false))
  const perhapsElsewhere = [true, false].map((isTyped) =>
    typedFieldCheckOf(refused('input-changed-and-left'), isTyped),
  )
  const ends = [
    refused(undefined),
    refused('something-new'),
    new CdpRequestTimeoutError('Runtime.callFunctionOn'),
    new Error('CDP disconnected'),
  ].map((error) => typedFieldCheckOf(error, true))

  // Assert
  assert.deepEqual(goesOn, [
    { passed: false },
    { passed: true },
    { passed: undefined },
    { passed: undefined },
    { passed: undefined },
    { passed: undefined },
  ])
  // Key by key the field itself counted each key; a text put in at once may have gone to whatever took the focus.
  assert.deepEqual(perhapsElsewhere, [{ passed: false }, undefined])
  assert.deepEqual(ends, [undefined, undefined, undefined, undefined])
})
