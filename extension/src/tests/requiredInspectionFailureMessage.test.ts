import assert from 'node:assert/strict'
import { test } from 'node:test'

import { requiredInspectionFailureMessage } from '../utils/inspectConfiguredValues'

// Value: protects=a chat whose required value lies outside the scopes of the callback its stop is in learning why the run failed and what to require instead (Issue 429, criterion 2; Devin Local run 6f290e55 required value:revenue.length inside the revenue.map callback); fails_when=the plain failure ends after "readable." or words the callback sentence differently from the inspection rule; no_claim=that the stop is inside a callback: the sentence is said unconditionally, and V8's real scope pruning is observed only in the native check
test('a required inspection that is unavailable for no cause Codebook can name fails saying what a stop inside a callback reads and what to require instead', () => {
  // Arrange
  const missing = { mode: 'value', path: 'revenue.length' }

  // Act
  const message = requiredInspectionFailureMessage(missing, [], '')

  // Assert
  assert.equal(
    message,
    "Required inspection value:revenue.length is unavailable; captured facts remain readable. A stop inside a callback (a function passed to map, forEach or then, or an event handler) reads that callback's parameters, the bindings its own body declares and those names of the enclosing functions that the callback's own code uses; an outer name the callback does not use can be unavailable there, so require a name the callback uses, declare the outer value optional (required: false), or declare a stop on a line of the enclosing function for it.",
  )
})

// Value: protects=a chat whose required value is a getter the debugger refused as a possible side effect keeping the getter text that names that cause (regression check, Issue 429 criterion 2); fails_when=the getter text changes or gains the callback-scope sentence, which names a cause that is not the stop's; no_claim=the real V8 refusal, which the native check observes
test('a required getter the debugger refused as a possible side effect keeps the getter text without the callback sentence', () => {
  // Arrange
  const missing = { mode: 'value', path: 'response.status' }

  // Act
  const message = requiredInspectionFailureMessage(
    missing,
    ['value:response.status'],
    '',
  )

  // Assert
  assert.equal(
    message,
    "Required inspection value:response.status is unavailable: Codebook reads values without side effects, and reading it runs a getter (an accessor property, such as a fetch Response's status or a Map's size), which the debugger refused. Declare it as an optional inspection (required: false) or choose a value the code holds in a variable or a plain property, then start one new run; the getter's value can be read in the native debugger state of this observation. Captured facts remain readable.",
  )
})

// Value: protects=a chat whose required value is a binding the stop's own line declares keeping the hint that names that line as the cause (regression check, Issue 429 criterion 2); fails_when=the hinted text changes or gains the callback-scope sentence after the hint; no_claim=how the hint itself is worded for other declarations, which selfDeclaredInspectionHint's tests cover
test('a required value the stop’s own line declares keeps the self-declared-binding hint without the callback sentence', () => {
  // Arrange
  const missing = { mode: 'value', path: 'nextTheme' }
  const hint =
    ' Line 1 declares nextTheme, so it has no value yet when the debugger pauses before that line runs; a stop that requires nextTheme must be on a line after line 1, so declare it on a later line within a citation that covers that line, or require a value that already exists before line 1.'

  // Act
  const message = requiredInspectionFailureMessage(missing, [], hint)

  // Assert
  assert.equal(
    message,
    'Required inspection value:nextTheme is unavailable; captured facts remain readable. Line 1 declares nextTheme, so it has no value yet when the debugger pauses before that line runs; a stop that requires nextTheme must be on a line after line 1, so declare it on a later line within a citation that covers that line, or require a value that already exists before line 1.',
  )
})
