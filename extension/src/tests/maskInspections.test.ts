import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { captureReplayDebugSnapshot } from '../utils/captureReplayDebugSnapshot'
import { maskInspections } from '../utils/maskInspections'
import {
  maskedStateOf,
  maskSavedDebugSnapshot,
} from '../utils/maskSavedDebugSnapshot'

import { OPAQUE_ID } from './utils/olderRecording'
import {
  debuggerStateOf,
  type WrittenVariable,
} from './utils/recordedStopEntry'

/** Ends a reading that would never end by itself; one that works takes less than a millisecond. */
const READING_DEADLINE_MS = 5_000

/** The debugger state of a stop whose function holds the given locals. */
const stateWith = (
  locals: Record<string, WrittenVariable>,
): ReplayDebugSnapshot => debuggerStateOf('poll', [['Local: poll', locals]])
/** What an inspection of `entry` that read `text` shows beside the given debugger state. */
const shownEntry = (text: string, state: ReplayDebugSnapshot): string =>
  maskInspections({ 'value:entry': text }, maskedStateOf(state))['value:entry']!
/** What the debugger's row of `entry` reads in a replay. */
const rowOfEntry = (state: ReplayDebugSnapshot): string | undefined =>
  maskSavedDebugSnapshot(state).variables[0]?.value

/** An entry whose key names its value a session, with more members than a preview shows. */
const LONG_ENTRY = [
  ['value', `'${OPAQUE_ID}'`],
  ['page', '1'],
  ['size', '2'],
  ['order', "'asc'"],
  ['tries', '4'],
  ['key', "'session'"],
] as const

// Value: protects=a session value that stands early in an object whose key a preview cuts off, as V8 cuts long ones; fails_when=the preview of the object is kept beside its masked member, in the debugger's row or in an inspection of the whole object; why_new=0.2.196, Codex check of the fixes; seam=the debug adapter is scripted, the capture is the real one
test('an object whose preview shows a member that its cut-off key names a session reads by its checked members alone', async () => {
  // Arrange
  const preview = `{value: '${OPAQUE_ID}', page: 1, size: 2, order: 'asc', tries: 4, …}`
  const state = await captureReplayDebugSnapshot({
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
    request: async (command, { variablesReference }) =>
      command === 'scopes'
        ? {
            scopes: [
              {
                name: 'Local: poll',
                presentationHint: 'locals',
                variablesReference: 1,
                expensive: false,
              },
            ],
          }
        : {
            variables:
              variablesReference === 1
                ? [
                    {
                      name: 'entry',
                      value: preview,
                      type: 'Object',
                      variablesReference: 2,
                    },
                  ]
                : LONG_ENTRY.map(([name, value]) => ({
                    name,
                    value,
                    type: 'string',
                    variablesReference: 0,
                  })),
          },
  })

  // Act
  const row = rowOfEntry(state)
  const inspected = shownEntry(preview, state)

  // Assert
  const checked =
    "{value: [masked], page: 1, size: 2, order: 'asc', tries: 4, key: 'session'}"
  assert.equal(state.variables[0]?.value, checked)
  assert.equal(row, checked)
  assert.equal(inspected, checked)
})

// Value: protects=the same value in a recording that exists already, whose debugger row still holds the preview; fails_when=the inspection falls back to that row, or another masked member makes up for the one that is not; why_new=0.2.196, Codex check of the fixes; seam=none
test('a preview that a recording kept beside a masked member is shown neither for the row nor for an inspection of it', () => {
  // Arrange
  const state = stateWith({
    entry: {
      value: `{value: "${OPAQUE_ID}", password: [masked], …}`,
      type: 'Object',
      members: { value: '[masked]', password: '[masked]', key: "'session'" },
    },
  })

  // Act
  const shown = [
    rowOfEntry(state),
    shownEntry('{…}', state),
    shownEntry(`{value: "${OPAQUE_ID}", password: [masked], …}`, state),
  ]

  // Assert
  const checked = "{value: [masked], password: [masked], key: 'session'}"
  assert.deepEqual(shown, [checked, checked, checked])
})

// Value: protects=a secret deep inside a value whose debugger writes nested members out, as LLDB does; fails_when=only the members right below are looked at, so an outer preview spells the inner secret; why_new=0.2.196, Codex check of the fixes; seam=none
test('a value that holds a masked member further down is shown without what its preview spells of it', () => {
  // Arrange
  const state = stateWith({
    entry: {
      value: `{id:7, store:{key:"session", value:"${OPAQUE_ID}"}}`,
      type: 'demo::Entry',
      members: {
        id: '7',
        store: {
          value: `{key:"session", value:"${OPAQUE_ID}"}`,
          type: 'demo::Store',
          members: { key: '"session"', value: '[masked]' },
        },
      },
    },
  })

  // Act
  const masked = maskSavedDebugSnapshot(state)
  const inspected = shownEntry(state.variables[0]!.value, state)

  // Assert
  assert.deepEqual(
    masked.variables.map(({ name, value }) => `${name} = ${value}`),
    [
      // A preview that shows the shape of a credential gives way to the class, as before; the members stand below it.
      'entry = demo::Entry',
      'id = 7',
      'store = demo::Store',
      'key = "session"',
      'value = [masked]',
    ],
  )
  assert.equal(inspected, '{id: 7, store: {…}}')
  // Reading a recording again changes nothing more.
  assert.deepEqual(maskSavedDebugSnapshot(masked), masked)
})

// Value: protects=the learner's ordinary objects and arrays, live and in a replay; fails_when=a value without a hidden member loses its preview, an array's masked element takes its other elements along, or a class that is never opened shows its content through an inspection; why_new=0.2.196, Codex check of the fixes; seam=none
test('a value without a hidden member keeps its text, and an array with one keeps its other elements', () => {
  // Arrange
  const card = { value: '{id: 7, note: undefined}', type: 'Object' }
  const plain = stateWith({
    entry: {
      ...card,
      members: { id: '7', note: { value: 'undefined', type: 'undefined' } },
    },
  })
  const list = stateWith({
    entry: {
      value: '(3)',
      type: 'array',
      members: { '[token]': '[masked]', '[page]': '"2"', '[size]': '"9"' },
    },
  })
  const headers = stateWith({
    entry: {
      value: "(2) ['Cookie', {…}]",
      type: 'Array',
      members: {
        0: "'Cookie'",
        1: { value: '{…}', type: 'Object', members: { raw: `'${OPAQUE_ID}'` } },
        length: '2',
        '[[Prototype]]': 'Array(0)',
      },
    },
  })
  const environment = stateWith({
    entry: { value: 'Socket', type: 'Socket' },
  })

  // Act
  const shown = [
    shownEntry('{id: 7, note: undefined}', plain),
    shownEntry('([token]=[masked] [page]="2" [size]="9")', list),
    shownEntry("(2) ['Cookie', {…}]", headers),
    shownEntry("Socket {remoteAddress: '10.1.2.3'}", environment),
  ]
  const rows = [plain, list, headers, environment].map(rowOfEntry)

  // Assert
  assert.deepEqual(shown, [
    '{id: 7, note: undefined}',
    '([token]=[masked] [page]="2" [size]="9")',
    "(2) ['Cookie', [masked]]",
    'Socket',
  ])
  assert.deepEqual(rows, [
    '{id: 7, note: undefined}',
    '(3)',
    "(2) ['Cookie', [masked]]",
    'Socket',
  ])
})

// Value: protects=a secret in one of two objects that share a name in two scopes; fails_when=two candidates make the inspected text pass unchecked, or two ordinary variables of one name read masked; why_new=0.2.196, a second look at the rule; seam=none
test('an inspected object whose name stands in two scopes is shown only when neither hides a member', () => {
  // Arrange
  const inTwoScopes = (outer: WrittenVariable) =>
    debuggerStateOf('poll', [
      ['Block: poll', { entry: { value: '{id: 7}', members: { id: '7' } } }],
      ['Local: poll', { entry: outer }],
    ])
  const secret = {
    value: '{…}',
    members: { key: "'session'", value: '[masked]' },
  }

  // Act
  const shown = [
    shownEntry(`{value: '${OPAQUE_ID}', …}`, inTwoScopes(secret)),
    shownEntry(
      '{id: 7}',
      inTwoScopes({ value: '{id: 8}', members: { id: '8' } }),
    ),
  ]

  // Assert
  assert.deepEqual(shown, ['[masked]', '{id: 7}'])
})

// Value: protects=the learner who opens a Bash replay from before the mask knew the working folder: its saved state reads PWD masked, though no password stood there; fails_when=the inspected folder reads masked because of its name, or a password beside it does not; why_new=0.2.196, read out of real recordings; seam=none
test('the folder a Bash script works in reads as recorded, also in a recording whose debugger state has it masked', () => {
  // Arrange
  const bash = (folder: string) =>
    debuggerStateOf('main', [
      ['Script variables', { DB_PWD: '"hunter2"' }],
      ['Shell', { '$?': '"0"', PWD: folder }],
    ])
  const facts = { 'value:PWD': '"<workspace>/scripts"', 'value:DB_PWD': '"x"' }

  // Act
  const older = maskInspections(facts, maskedStateOf(bash('[masked]')))
  const newer = maskInspections(
    facts,
    maskedStateOf(bash('"<workspace>/scripts"')),
  )
  const row = maskSavedDebugSnapshot(
    bash('"<workspace>/scripts"'),
  ).variables.at(-1)?.value

  // Assert
  const shown = {
    'value:PWD': '"<workspace>/scripts"',
    'value:DB_PWD': '[masked]',
  }
  assert.deepEqual([older, newer], [shown, shown])
  assert.equal(row, '"<workspace>/scripts"')
})

// Value: protects=the editor's window from a recorded name of nothing but masks; fails_when=each mask in a name multiplies the ways to match a path, so one reading of a recording holds the extension host; why_new=0.2.196, Codex check of the fixes; seam=the reading runs under a deadline of node:vm, since the runner cannot end a loop that never yields
test('a value is still read beside a recorded name of many masks', () => {
  // Arrange
  const state = stateWith({ [`${'[masked]'.repeat(40)}x`]: '7' })
  const path = 'a'.repeat(200)

  // Act
  const read: unknown[] = []
  runInNewContext(
    'readRecording()',
    {
      readRecording: () => {
        read.push(
          maskInspections({ [`value:${path}`]: '9' }, maskedStateOf(state)),
        )
      },
    },
    { timeout: READING_DEADLINE_MS },
  )

  // Assert
  assert.deepEqual(read, [{ [`value:${path}`]: '9' }])
})
