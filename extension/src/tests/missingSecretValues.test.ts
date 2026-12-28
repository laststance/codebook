import assert from 'node:assert/strict'
import { test } from 'node:test'

import { maskExtensionObservedRead } from '../utils/maskExtensionObservedRead'
import { maskInspections } from '../utils/maskInspections'
import {
  maskedStateOf,
  maskSavedDebugSnapshot,
} from '../utils/maskSavedDebugSnapshot'
import {
  redactInspectedDisplay,
  redactInspectedValue,
} from '../utils/redactInspectedValue'

import { debuggerStateOf } from './utils/recordedStopEntry'

// Value: protects=the answer to "why was I sent away?" in a check of a sign-in: the token is missing; fails_when=a variable, a member in a preview or an inspection reads [masked] although the debugger says that there is no value, or a text that spells `undefined` passes for a missing one; no_claim=a secret under a name that does not say so
test('a stop shows that a token is missing and still hides one that is there', () => {
  // Arrange
  const state = debuggerStateOf('canActivate', [
    [
      'Local: canActivate',
      {
        token: 'undefined',
        sessionToken: "'opaque-7'",
        password: "''",
        pinToken: '4711',
        apiToken: "'undefined'",
        request: {
          value: "{authorization: undefined, cookie: 'opaque-8'}",
          members: { authorization: 'undefined', cookie: "'opaque-8'" },
        },
      },
    ],
  ])

  // Act
  const rows = maskSavedDebugSnapshot(state).variables.map(
    ({ name, value }) => [name, value],
  )
  const facts = maskInspections(
    { 'value:token': 'undefined', 'value:sessionToken': "'opaque-7'" },
    maskedStateOf(state),
  )

  // Assert
  assert.deepEqual(rows, [
    ['token', 'undefined'],
    ['sessionToken', '[masked]'],
    ['password', "''"],
    ['pinToken', '[masked]'],
    ['apiToken', '[masked]'],
    ['request', '{authorization: undefined, cookie: [masked]}'],
    ['authorization', 'undefined'],
    ['cookie', '[masked]'],
  ])
  assert.deepEqual(facts, {
    'value:token': 'undefined',
    'value:sessionToken': '[masked]',
  })
})

// Value: protects=the same answer in the languages whose debuggers name a missing value otherwise; fails_when=Rust's None, Swift's nil or PHP's null under a secret's name is hidden, or their written texts are shown; no_claim=a wrapped value such as Some("…"), which stays hidden
test('an inspected password says in every language that there is none, and no more', () => {
  // Arrange
  const displays = ['None', 'nil', 'null', '""', 'false', 'Some("hunter2")']

  // Act
  const shown = displays.map((display) =>
    redactInspectedDisplay({ path: 'form.password', mode: 'value' }, display),
  )
  const fromThePage = [
    { type: 'undefined' as const },
    null,
    false,
    '',
    'false',
  ].map((value) =>
    redactInspectedValue({ path: 'form.password', mode: 'value' }, value),
  )

  // Assert
  assert.deepEqual(shown, ['None', 'nil', 'null', '""', 'false', '[masked]'])
  // The page gives a typed text as it is, so the word `false` may be what somebody typed.
  assert.deepEqual(fromThePage, [
    { type: 'undefined' },
    null,
    false,
    '',
    '[masked]',
  ])
})

// Value: protects=a setting such as "remember the password" that an extension stores as yes or no; fails_when=its yes or no is hidden for the word in its name, also in settings that are stored as one text, or the password beside it shows; no_claim=how a chat reads a long stored text
test('a stored yes or no is shown although its name holds the word password', () => {
  // Arrange
  const settings = {
    rememberPassword: true,
    lastToken: null,
    password: 'hunter2',
  }
  const roots = { storage: [], home: [] }

  // Act
  const asObject = maskExtensionObservedRead({ value: settings }, roots)
  const asText = maskExtensionObservedRead(
    { value: JSON.stringify(settings) },
    roots,
  )
  const ofSecretKey = maskExtensionObservedRead({ value: false }, roots, true)

  // Assert
  assert.deepEqual(asObject, {
    value: { rememberPassword: true, lastToken: null, password: '[masked]' },
  })
  assert.deepEqual(asText, {
    value: '{"rememberPassword":true,"lastToken":null,"password":[masked]}',
  })
  assert.deepEqual(ofSecretKey, { value: false })
})
