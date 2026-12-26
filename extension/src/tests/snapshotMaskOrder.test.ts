import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { buildRecordingContext } from '../utils/buildRecordingContext'
import { captureReplayDebugSnapshot } from '../utils/captureReplayDebugSnapshot'
import { CheckedVariables } from '../utils/checkedVariables'
import { maskInspections } from '../utils/maskInspections'
import { maskSavedContext } from '../utils/maskSavedContext'
import {
  maskedStateOf,
  maskSavedDebugSnapshot,
} from '../utils/maskSavedDebugSnapshot'
import { maskStopInspections } from '../utils/maskStopInspections'

import { createConfiguredStudy } from './utils/createConfiguredStudy'
import {
  debuggerStateOf,
  type WrittenVariable,
} from './utils/recordedStopEntry'

/** A secret the learner typed for the run, of two halves that a cut can part; no pattern knows it. */
const FIRST_HALF = 'violet-harbor'
const SECOND_HALF = 'seven-lanterns'
const TYPED_SECRET = `${FIRST_HALF}-${SECOND_HALF}`
/** The run's own rule, which only finds the secret whole. */
const maskTypedSecret = (text: string): string =>
  text.replaceAll(TYPED_SECRET, '[masked]')

/** A variable as the debug adapter lists it. */
type ListedVariable = {
  name: string
  value: string
  type?: string
  members?: ListedVariable[]
}
/** Captures one stop whose function holds the given locals, as a run that knows the typed secret does. */
async function capturedStop(
  locals: ListedVariable[],
): Promise<ReplayDebugSnapshot> {
  const lists = [locals]
  return captureReplayDebugSnapshot({
    stack: {
      stackFrames: [{ id: 1, name: 'poll', line: 1, column: 1 }],
      totalFrames: 1,
    },
    verifiedSource: {
      name: 'src/poll.ts',
      text: 'poll()\n',
      hash: 'a'.repeat(64),
      line: 1,
    },
    assertCurrent: () => undefined,
    maskKnownText: maskTypedSecret,
    request: async (command, { variablesReference = 1 }) =>
      command === 'scopes'
        ? {
            scopes: [
              {
                name: 'Local: poll',
                presentationHint: 'locals',
                variablesReference: 1,
              },
            ],
          }
        : {
            variables: lists[variablesReference - 1]!.map(
              ({ members, ...variable }) => ({
                ...variable,
                variablesReference: members ? lists.push(members) : 0,
              }),
            ),
          },
  })
}
/** The rows of a stop that hold a half of the typed secret. */
const rowsWithAHalf = (state: ReplayDebugSnapshot): string[] =>
  state.variables
    .map(({ value }) => value)
    .filter((value) => value.includes(FIRST_HALF) || value.includes('lanterns'))
/** The debugger state of a stop whose function holds the given locals. */
const stateWith = (
  locals: Record<string, WrittenVariable>,
): ReplayDebugSnapshot => debuggerStateOf('poll', [['Local: poll', locals]])

// Value: protects=a secret the learner typed, held in a long text beside a password; fails_when=the object is written from its members before the run's own rule has seen them, so a member is cut inside the secret and its first half stays in the debugger's row and in an inspection of the object; why_new=0.2.196, Codex check of the masking; seam=the debug adapter is scripted, the capture is the real one
test('an object that holds a password shows no half of a typed secret that stands in a long text beside it', async () => {
  // Arrange
  const note = `'${'n'.repeat(40)} ${TYPED_SECRET} ${'m'.repeat(80)}'`
  const preview = `{password: 'x', note: ${note}, page: 1}`

  // Act
  const state = await capturedStop([
    {
      name: 'entry',
      value: preview,
      type: 'Object',
      members: [
        { name: 'password', value: "'x'", type: 'string' },
        { name: 'note', value: note, type: 'string' },
        { name: 'page', value: '1', type: 'number' },
      ],
    },
  ])
  const inspected = maskInspections(
    { 'value:entry': '{password: [masked], …}' },
    maskedStateOf(state),
  )

  // Assert
  assert.deepEqual(rowsWithAHalf(state), [])
  assert.equal(
    inspected['value:entry'],
    '{password: [masked], note: …, page: 1}',
  )
})

// Value: protects=the same secret where the debugger itself shortens a long text in the middle, as V8 does in the preview of an object; fails_when=the preview is kept because no member of the object is hidden whole; why_new=0.2.196, found beside the Codex finding; seam=the debug adapter is scripted
test('a preview that the debugger cut inside a typed secret is not shown for the object nor for an inspection of it', async () => {
  // Arrange
  const cutPreview = `{note: 'key ${FIRST_HALF}…lanterns end', page: 1}`

  // Act
  const state = await capturedStop([
    {
      name: 'entry',
      value: cutPreview,
      type: 'Object',
      members: [
        { name: 'note', value: `'key ${TYPED_SECRET} end'`, type: 'string' },
        { name: 'page', value: '1', type: 'number' },
      ],
    },
  ])
  const inspected = maskInspections(
    { 'value:entry': cutPreview },
    maskedStateOf(state),
  )

  // Assert
  const checked = "{note: 'key [masked] end', page: 1}"
  assert.equal(state.variables[0]?.value, checked)
  assert.equal(inspected['value:entry'], checked)
})

// Value: protects=a typed secret at the start of a value the debugger names no type for; fails_when=the first word of the value is taken for the name of its class, so the rest of the secret is gone when the run's own rule looks for it; why_new=0.2.196, found beside the Codex finding; seam=the debug adapter is scripted
test('a value without a type is not named by the first word of a typed secret', async () => {
  // Arrange
  const [firstWord] = FIRST_HALF.split('-')

  // Act
  const state = await capturedStop([
    { name: 'previewData', value: `${TYPED_SECRET} and more` },
    { name: 'connection', value: `Socket {peer: '${'n'.repeat(20_000)}'}` },
  ])

  // Assert
  assert.equal(firstWord, 'violet')
  assert.deepEqual(
    state.variables.map(({ value }) => value),
    ['Object', 'Socket'],
  )
})

// Value: protects=a private folder that only the run's history or a later answer hides; fails_when=an object is written with the first characters of a long member, so the rule that comes later finds half a folder and leaves it; why_new=0.2.196, the member limit of the text; seam=none
test('a folder in a long member is never shown in half to a rule that comes later', () => {
  // Arrange
  const folder = '/Users/ada/projects/lantern-shop'
  const hiddenName = 'password'
  const state = maskSavedDebugSnapshot(
    stateWith({
      entry: {
        value: '{…}',
        type: 'Object',
        members: {
          [hiddenName]: '[masked]',
          log: `'${'l'.repeat(45)} ${folder}/${'d'.repeat(60)}'`,
        },
      },
    }),
  )

  // Act
  const later = maskSavedDebugSnapshot(state, (text) =>
    text.replaceAll(folder, '<workspace>'),
  )

  // Assert
  assert.equal(JSON.stringify(later).includes('/Users'), false)
})

// Value: protects=the time a browser recording takes to open; fails_when=the debugger state of a stop is read again for every value and every cited fact; why_new=0.2.196, Codex check of the masking (600 ms for ten values and 32 explanations beside 2,000 variables); seam=counts how often the variables are prepared
test('a browser stop prepares its debugger state once, however many values and cited facts it holds', (context) => {
  // Arrange
  const study = createConfiguredStudy()
  const observation = study.observations[0]!
  const [interpretation] = observation.interpretations
  const { line, text, hash } = observation.source
  const state = stateWith({ nextTheme: '[masked]' })
  observation.debugger = {
    ...state,
    frames: state.frames.map((frame) => ({
      ...frame,
      line,
      source: { name: study.configuration.source.path, text, hash, line },
    })),
  }
  observation.interpretations = [1, 2, 3].map((place) => ({
    ...interpretation!,
    id: `44444444-4444-4444-8444-44444444444${place}`,
    facts: [{ path: 'value:nextTheme', value: 'dark' }],
  }))
  study.observations = [observation]
  const recorded = buildRecordingContext(study, [], 1, (text) => text)
  const prepared = context.mock.method(CheckedVariables, 'of')

  // Act
  const { study: shown } = maskSavedContext(recorded)

  // Assert
  assert.equal(prepared.mock.callCount(), 1)
  assert.deepEqual(
    shown.observations[0]?.interpretations.flatMap(({ facts }) => facts),
    [
      { path: 'value:nextTheme', value: '[masked]' },
      { path: 'value:nextTheme', value: '[masked]' },
      { path: 'value:nextTheme', value: '[masked]' },
    ],
  )
})

// Value: protects=the time a saved test or server replay takes to open; fails_when=the debugger state of a stop is read again for each of its inspections; why_new=0.2.196, asked beside the browser's; seam=counts how often the variables are prepared
test('a stop of a saved history prepares its debugger state once for all its inspections', (context) => {
  // Arrange
  const stop = {
    facts: { 'value:a': '1', 'value:b': '2', 'value:entry.value': "'x'" },
    debuggerSnapshot: stateWith({
      a: '1',
      b: '2',
      entry: { value: '{…}', members: { value: '[masked]' } },
    }),
  }
  const prepared = context.mock.method(CheckedVariables, 'of')

  // Act
  const { facts } = maskStopInspections(stop)

  // Assert
  assert.equal(prepared.mock.callCount(), 1)
  assert.deepEqual(facts, {
    'value:a': '1',
    'value:b': '2',
    'value:entry.value': '[masked]',
  })
})

// Value: protects=which element of a sparse array a learner reads; fails_when=the recorded elements are written one behind the other, as if they began at 0; why_new=0.2.196, Codex check of the masking; seam=none
test('an array with empty places shows each recorded element at its own place', () => {
  // Arrange
  const rowOf = (list: WrittenVariable): string | undefined =>
    maskSavedDebugSnapshot(stateWith({ list })).variables[0]?.value
  const secret: WrittenVariable = {
    value: '{…}',
    type: 'Object',
    members: { password: '[masked]' },
  }
  const list = { value: '(4) […]', type: 'Array' }

  // Act
  const rows = {
    before: rowOf({
      ...list,
      members: { 2: "'item'", 3: secret, length: '4' },
    }),
    between: rowOf({
      ...list,
      members: { 0: "'item'", 2: secret, length: '4' },
    }),
    // The debugger lists a long array in groups, and a cut list ends anywhere.
    grouped: rowOf({
      ...list,
      members: { '[0…99]': secret, length: '250' },
    }),
    cut: rowOf({
      ...list,
      members: { 0: secret, length: '4' },
      unavailable: 'Historical variable count limit reached.',
    }),
  }

  // Assert
  assert.deepEqual(rows, {
    before: "(4) [empty × 2, 'item', {…}]",
    between: "(4) ['item', empty, {…}, empty]",
    grouped: '(250) […]',
    cut: '(4) [{…}, …]',
  })
})
