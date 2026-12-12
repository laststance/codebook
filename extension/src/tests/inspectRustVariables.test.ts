import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { inspectRustVariables } from '../utils/inspectRustVariables'

import { defer } from './utils/defer'

/** The scopes `lldb-dap` offers for a Rust frame: Locals, Globals and Registers. */
const RUST_SCOPES: DebugProtocol.Scope[] = [
  { name: 'Locals', variablesReference: 1, expensive: false },
  { name: 'Globals', variablesReference: 2, expensive: false },
  { name: 'Registers', variablesReference: 3, expensive: true },
]

/** The variables of each reference: the frame's locals, a global and a register sharing their names, and the children of `order` and `header`. */
const VARIABLES: Record<number, DebugProtocol.Variable[]> = {
  1: [
    { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 },
    {
      name: 'order',
      value: '{customer:"Ada"}',
      type: 'shop::Order',
      variablesReference: 10,
    },
    {
      name: 'header',
      value: '{name:"sid", value:"abc123"}',
      type: 'http::Header',
      variablesReference: 20,
    },
  ],
  2: [
    {
      name: 'typo',
      value: '"from a global"',
      type: '&str',
      variablesReference: 0,
    },
    { name: 'pc', value: '"global pc"', type: '&str', variablesReference: 0 },
  ],
  3: [{ name: 'pc', value: '0x0000000100003f20', variablesReference: 0 }],
  10: [
    {
      name: 'customer',
      value: '"Ada"',
      type: 'alloc::string::String',
      variablesReference: 0,
    },
  ],
  20: [
    { name: 'name', value: '"sid"', type: '&str', variablesReference: 0 },
    { name: 'value', value: '"abc123"', type: '&str', variablesReference: 0 },
  ],
}

/** A `variables` reader over {@link VARIABLES} that records each reference it was asked for. */
function recordingReader() {
  const requested: number[] = []
  const read = async (reference: number) => {
    requested.push(reference)
    return VARIABLES[reference] ?? []
  }
  return { read, requested }
}

// protects=only the Locals and Arguments scopes are read: a Globals or Registers variable of the same name is never returned and those scopes are never asked for; fails_when=the scope allowlist admits Globals or Registers; no_claim=other adapters' scope names
test('a declared path is read from Locals and never from Globals or Registers', async () => {
  // Arrange
  const reader = recordingReader()

  // Act
  const result = await inspectRustVariables(
    reader.read,
    RUST_SCOPES,
    [
      { path: 'typo', mode: 'value', required: true },
      { path: 'pc', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, {
    facts: [{ path: 'typo', mode: 'value', display: '"lenght"', type: '&str' }],
    unavailable: ['value:pc'],
  })
  assert.deepEqual(reader.requested, [1])
})

// protects=a dotted path walks the children of a local by name (no evaluate request), and its type is kept; fails_when=the walk stops at the root or reads the wrong child; no_claim=LLDB's formatting of the value
test('a dotted path reads a field of a local struct', async () => {
  // Arrange
  const reader = recordingReader()

  // Act
  const result = await inspectRustVariables(
    reader.read,
    RUST_SCOPES,
    [{ path: 'order.customer', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result.facts, [
    {
      path: 'order.customer',
      mode: 'value',
      display: '"Ada"',
      type: 'alloc::string::String',
    },
  ])
  assert.deepEqual(reader.requested, [1, 10])
})

// protects=a value whose sibling names it a secret (`name: "sid"` beside `value`) is masked before it leaves the debugger; fails_when=the sibling-secret mask is dropped; no_claim=every secret shape (secretShapes owns them)
test('a value beside a sibling that names a secret is masked', async () => {
  // Arrange
  const reader = recordingReader()

  // Act
  const result = await inspectRustVariables(
    reader.read,
    RUST_SCOPES,
    [{ path: 'header.value', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result.facts, [
    { path: 'header.value', mode: 'value', display: '[masked]', type: '&str' },
  ])
})

// Value: protects=a declared path that goes below a value whose sibling names a secret reads as the mask and the debugger is never asked for that value's children, so a field inside a secret (whose own siblings name nothing) cannot leak; fails_when=the walk expands the children of a sibling-secret variable; why_new=the masking test above stops at the secret value itself; seam=none; no_claim=secret shapes other than a name and value pair (the path's words name no secret, so only the sibling rule masks it)
test('a path below a value a sibling names secret is masked and its fields are never read', async () => {
  // Arrange
  const entryFields: Record<number, DebugProtocol.Variable[]> = {
    1: [
      {
        name: 'entry',
        value: '{name:"sid", value:{raw:"abc123"}}',
        type: 'store::Entry',
        variablesReference: 30,
      },
    ],
    30: [
      { name: 'name', value: '"sid"', type: '&str', variablesReference: 0 },
      {
        name: 'value',
        value: '{raw:"abc123"}',
        type: 'store::EntryValue',
        variablesReference: 40,
      },
    ],
    40: [
      { name: 'raw', value: '"abc123"', type: '&str', variablesReference: 0 },
    ],
  }
  const requested: number[] = []
  const read = async (reference: number) => {
    requested.push(reference)
    return entryFields[reference] ?? []
  }

  // Act
  const result = await inspectRustVariables(
    read,
    RUST_SCOPES,
    [{ path: 'entry.value.raw', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map(({ path, mode, display }) => ({ path, mode, display })),
    [{ path: 'entry.value.raw', mode: 'value', display: '[masked]' }],
  )
  assert.deepEqual(result.unavailable, [])
  assert.deepEqual(requested, [1, 30])
})

// protects=a required inspection the frame cannot read is listed as unavailable, never silently dropped, while an optional one is just left out; fails_when=unavailable stays empty for a missing required path; no_claim=why the variable is missing (optimized out, not in scope)
test('a missing required inspection is listed as unavailable', async () => {
  // Arrange
  const reader = recordingReader()

  // Act
  const result = await inspectRustVariables(
    reader.read,
    RUST_SCOPES,
    [
      { path: 'distance', mode: 'value', required: true },
      { path: 'cache', mode: 'type', required: false },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result, { facts: [], unavailable: ['value:distance'] })
})

// protects=a pause that ends while its values are read (the learner resumed, the run stopped) stops the reads: no further variables request goes out and the read rejects; fails_when=the abort is not checked between reads; no_claim=cancelling a request already sent
test('an aborted pause stops reading variables', async () => {
  // Arrange
  const controller = new AbortController()
  const firstRead = defer<DebugProtocol.Variable[]>()
  const requested: number[] = []
  const read = (reference: number) => {
    requested.push(reference)
    return reference === 1
      ? firstRead.promise
      : Promise.resolve(VARIABLES[reference] ?? [])
  }
  const reading = inspectRustVariables(
    read,
    RUST_SCOPES,
    [
      { path: 'order.customer', mode: 'value', required: true },
      { path: 'typo', mode: 'value', required: true },
    ],
    controller.signal,
  )

  // Act
  controller.abort(new Error('the learner resumed'))
  firstRead.resolve(VARIABLES[1] ?? [])
  const failure = await reading.catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof Error)
  assert.equal(failure.message, 'the learner resumed')
  assert.deepEqual(requested, [1])
})
