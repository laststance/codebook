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

// protects=a two-element tuple summary that pairs a secret name with its value (`("x-api-key", key)`, how rustc's LLDB formatters summarize a tuple) reads masked whole, while its type stays readable (ship pass 1, findings 19 and 39); fails_when=the tuple's value text reaches the facts; no_claim=what the real lldb-dap writes for a tuple
test('a tuple local that pairs a secret name with its value reads masked whole in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'header',
      value: '("x-api-key", "live-7f3a9c")',
      type: '(&str, &str)',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [
      { path: 'header', mode: 'value', required: true },
      { path: 'header', mode: 'type', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(result.facts, [
    {
      path: 'header',
      mode: 'value',
      display: '[masked]',
      type: '(&str, &str)',
    },
    {
      path: 'header',
      mode: 'type',
      display: '(&str, &str)',
      type: '(&str, &str)',
    },
  ])
})

// protects=a tuple of three elements that holds a secret name reads masked whole, since its positions alone do not say which element is the value (ship pass 1, findings 19 and 39); fails_when=the summary of a longer tuple reaches the facts; no_claim=which element is the secret
test('a three-element tuple that holds a secret name reads masked whole in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'login',
      value: '("password", "hunter2", 3)',
      type: '(&str, &str, i32)',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [{ path: 'login', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    ['[masked]'],
  )
})

// protects=a struct whose summary holds a tuple field pairing a secret name with its value reads masked whole, though the struct's own field names name no secret (ship pass 1, findings 19 and 39); fails_when=a pair nested inside another value's summary reaches the facts; no_claim=the struct's other fields stay readable (the whole summary is masked)
test('a struct whose summary nests a pair of a secret name and its value reads masked whole in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'config',
      value: '{creds:("password", "hunter2"), user:"ada"}',
      type: 'app::Config',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [{ path: 'config', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    ['[masked]'],
  )
})

// protects=an array whose summary lists tuples, one pairing a secret name with its value, reads masked whole (ship pass 1, findings 19 and 39); fails_when=a pair inside a sequence summary reaches the facts; no_claim=a Vec summary with the Rust formatters (`size=2`), which shows no element
test('an array whose summary lists pairs of a secret name and its value reads masked whole in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'pairs',
      value: '{("password", "hunter2"), ("user", "ada")}',
      type: '[(&str, &str); 2]',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [{ path: 'pairs', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    ['[masked]'],
  )
})

// protects=a HashMap entry, which the Rust formatters list as a tuple element `[0]`, reads masked when it pairs a secret name with its value, while the map's own summary keeps its size (ship pass 1, findings 19 and 39); fails_when=the entry's summary reaches the facts, or the map's size is masked; no_claim=a map entry whose name holds no secret word
test('a HashMap entry that pairs a secret name with its value reads masked while the map keeps its size', async () => {
  // Arrange
  const answers: Record<number, DebugProtocol.Variable[]> = {
    1: [
      {
        name: 'env',
        value: 'size=1',
        type: 'std::collections::hash::map::HashMap<&str, &str>',
        variablesReference: 10,
      },
    ],
    10: [
      {
        name: '[0]',
        value: '("DATABASE_PASSWORD", "hunter2")',
        type: '(&str, &str)',
        variablesReference: 0,
      },
    ],
  }

  // Act
  const result = await inspectRustVariables(
    async (reference) => answers[reference] ?? [],
    RUST_SCOPES,
    [
      { path: 'env', mode: 'value', required: true },
      { path: 'env.[0]', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map(({ path, display }) => ({ path, display })),
    [
      { path: 'env', display: 'size=1' },
      { path: 'env.[0]', display: '[masked]' },
    ],
  )
})

// protects=lldb-dap's own summary of a tuple (`{0:"password", 1:"hunter2"}`, written when no Rust formatter summarizes it) reads masked whole like the formatters' `(…)` form (ship pass 1, findings 19 and 39); fails_when=the field-keyed form of a pair reaches the facts; no_claim=which form a given toolchain writes
test('a tuple summary keyed by field positions that pairs a secret name with its value reads masked whole in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'pair',
      value: '{0:"password", 1:"hunter2"}',
      type: '(&str, &str)',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [{ path: 'pair', mode: 'value', required: true }],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    ['[masked]'],
  )
})

// protects=an array of a secret name and its value (summarized `{"password", "hunter2"}` or `["password", "hunter2"]`) reads masked whole (ship pass 1, findings 19 and 39); fails_when=a pair kept in either array form reaches the facts; no_claim=an array of names alone is told apart (it is masked too)
test('an array of a secret name and its value reads masked whole in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'entry',
      value: '{"password", "hunter2"}',
      type: '[&str; 2]',
      variablesReference: 0,
    },
    {
      name: 'preview',
      value: '["password", "hunter2"]',
      type: '[&str; 2]',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [
      { path: 'entry', mode: 'value', required: true },
      { path: 'preview', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    ['[masked]', '[masked]'],
  )
})

// protects=a cut tuple summary fails closed, a reversed pair, an equals-keyed tuple, a bracket-indexed sequence and a tuple after a double-quote char literal read masked whole, while a Rust lifetime apostrophe and a quoted string longer than the secret-name scan cap stay readable (ship pass 1, findings 19 and 39); fails_when=any of the paired shapes leaks its text or either benign shape is masked; no_claim=how a given LLDB version cuts or punctuates a summary
test('a cut tuple, a reversed pair, an equals-keyed tuple and a pair after a char literal read masked while lifetimes and oversized names stay readable', async () => {
  // Arrange
  const longWord = 'A'.repeat(300)
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'cut',
      value: '("password", "hunter2',
      type: '(&str, &str)',
      variablesReference: 0,
    },
    {
      name: 'reversed',
      value: '("hunter2", "password")',
      type: '(&str, &str)',
      variablesReference: 0,
    },
    {
      name: 'equalsKeyed',
      value: '{0 = "password", 1 = "hunter2"}',
      type: '(&str, &str)',
      variablesReference: 0,
    },
    {
      name: 'bracketIndexed',
      value: '[[0]:"password", [1]:"hunter2"]',
      type: '[&str; 2]',
      variablesReference: 0,
    },
    {
      name: 'afterQuoteChar',
      value: `('"', "password", "hunter2")`,
      type: '(char, &str, &str)',
      variablesReference: 0,
    },
    {
      name: 'lifetime',
      value: "Cow<'_, str>",
      type: 'alloc::borrow::Cow<str>',
      variablesReference: 0,
    },
    {
      name: 'oversized',
      value: `("${longWord}", "ok")`,
      type: '(&str, &str)',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    [
      'cut',
      'reversed',
      'equalsKeyed',
      'bracketIndexed',
      'afterQuoteChar',
      'lifetime',
      'oversized',
    ].map((path) => ({ path, mode: 'value' as const, required: true })),
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    [
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      '[masked]',
      "Cow<'_, str>",
      `("${longWord}", "ok")`,
    ],
  )
})

// protects=an opened tuple's field beside a field that holds a secret name is masked by structure, the field holding the name stays readable, and a path below the masked field reads the mask without its fields ever being asked for (ship pass 1, findings 19 and 39: the sibling rule the struct form has); fails_when=the value field shows its text, or the walk reads below it; no_claim=a secret name wrapped in another value (`Some("password")`)
test('an opened tuple field beside a field that holds a secret name is masked and its own fields are never read', async () => {
  // Arrange
  const answers: Record<number, DebugProtocol.Variable[]> = {
    1: [
      {
        name: 'pair',
        value: '("password", {raw:"hunter2"})',
        type: '(&str, app::Secret)',
        variablesReference: 30,
      },
    ],
    30: [
      { name: '0', value: '"password"', type: '&str', variablesReference: 0 },
      {
        name: '1',
        value: '{raw:"hunter2"}',
        type: 'app::Secret',
        variablesReference: 40,
      },
    ],
    40: [
      { name: 'raw', value: '"hunter2"', type: '&str', variablesReference: 0 },
    ],
  }
  const requested: number[] = []
  const read = async (reference: number) => {
    requested.push(reference)
    return answers[reference] ?? []
  }

  // Act
  const result = await inspectRustVariables(
    read,
    RUST_SCOPES,
    [
      { path: 'pair.0', mode: 'value', required: true },
      { path: 'pair.1', mode: 'value', required: true },
      { path: 'pair.1.raw', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map(({ path, display }) => ({ path, display })),
    [
      { path: 'pair.0', display: '"password"' },
      { path: 'pair.1', display: '[masked]' },
      { path: 'pair.1.raw', display: '[masked]' },
    ],
  )
  assert.deepEqual(requested, [1, 30])
})

// protects=an opened sequence's element (`[1]`) and a tuple variant's raw field (`__1`) beside an element that holds a secret name are masked by structure, like a tuple's `1` (ship pass 1, findings 19 and 39); fails_when=either positional field shows its text; no_claim=a sequence of plain words (no element names a secret)
test('an opened sequence element and a raw tuple field beside a secret name are masked', async () => {
  // Arrange
  const answers: Record<number, DebugProtocol.Variable[]> = {
    1: [
      {
        name: 'words',
        value: 'size=2',
        type: 'alloc::vec::Vec<&str>',
        variablesReference: 50,
      },
      {
        name: 'grant',
        value: '{__0:"token", __1:"abc123"}',
        type: 'app::Grant',
        variablesReference: 60,
      },
      {
        name: 'bothSecrets',
        value: '("password", "token")',
        type: '(&str, &str)',
        variablesReference: 70,
      },
    ],
    50: [
      { name: '[0]', value: '"password"', type: '&str', variablesReference: 0 },
      { name: '[1]', value: '"hunter2"', type: '&str', variablesReference: 0 },
    ],
    60: [
      { name: '__0', value: '"token"', type: '&str', variablesReference: 0 },
      { name: '__1', value: '"abc123"', type: '&str', variablesReference: 0 },
    ],
    70: [
      { name: '0', value: '"password"', type: '&str', variablesReference: 0 },
      { name: '1', value: '"token"', type: '&str', variablesReference: 0 },
    ],
  }

  // Act
  const result = await inspectRustVariables(
    async (reference) => answers[reference] ?? [],
    RUST_SCOPES,
    [
      { path: 'words.[0]', mode: 'value', required: true },
      { path: 'words.[1]', mode: 'value', required: true },
      { path: 'grant.__1', mode: 'value', required: true },
      { path: 'bothSecrets.0', mode: 'value', required: true },
      { path: 'bothSecrets.1', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map(({ path, display }) => ({ path, display })),
    [
      { path: 'words.[0]', display: '"password"' },
      { path: 'words.[1]', display: '[masked]' },
      { path: 'grant.__1', display: '[masked]' },
      { path: 'bothSecrets.0', display: '[masked]' },
      { path: 'bothSecrets.1', display: '[masked]' },
    ],
  )
})

// protects=the pair rule masks only a secret name paired with another element: a lone secret name, a name in a one-element wrapper, a one-field tuple, a plain pair and a struct's `name` field keep their text (the struct form masking only its `value`), so the facts stay readable where nothing is paired (ship pass 1, findings 19 and 39); fails_when=any of these reads masked whole; no_claim=a name wrapped inside a pair (`(Some("password"), x)`), which is not masked
test('a lone secret name, a one-element wrapper and a struct name field keep their readable text in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    { name: 'field', value: '"password"', type: '&str', variablesReference: 0 },
    {
      name: 'maybe',
      value: 'Some("password")',
      type: 'core::option::Option<&str>',
      variablesReference: 0,
    },
    {
      name: 'single',
      value: '{0:"password"}',
      type: '(&str,)',
      variablesReference: 0,
    },
    {
      name: 'user',
      value: '("name", "ada")',
      type: '(&str, &str)',
      variablesReference: 0,
    },
    {
      name: 'record',
      value: '{name:"password", value:"hunter2"}',
      type: 'app::Record',
      variablesReference: 0,
    },
  ]

  // Act
  const result = await inspectRustVariables(
    async (reference) => (reference === 1 ? locals : []),
    RUST_SCOPES,
    ['field', 'maybe', 'single', 'user', 'record'].map((path) => ({
      path,
      mode: 'value' as const,
      required: true,
    })),
    new AbortController().signal,
  )

  // Assert
  assert.deepEqual(
    result.facts.map((fact) => fact.display),
    [
      '"password"',
      'Some("password")',
      '{0:"password"}',
      '("name", "ada")',
      '{name:"password", value:[masked]}',
    ],
  )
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

// Protects from: a declared value read as unavailable, or as the hidden one, because the function has two bindings of its name (`let scale = max(1, scale)`).
test('of two bindings of one name the one the stopped line reads is given, also for a path below it', async () => {
  // Arrange
  const local = (name: string, value: string, reference = 0) => ({
    name,
    value,
    type: 'Int',
    variablesReference: reference,
  })
  const lists: Record<number, ReturnType<typeof local>[]> = {
    1: [
      local('scale @ Glow.swift:147', '0'),
      local('scale @ Glow.swift:148', '2'),
      local('order @ Glow.swift:150', '{…}', 2),
      local('order @ Glow.swift:149', '{…}', 3),
      local('early @ Glow.swift:140', '1'),
      local('early @ Glow.swift:160', 'garbage'),
      local('mixed @ Glow.swift:3', '1'),
      local('mixed @ macros.swift:9', '2'),
      local('late @ Glow.swift:158', '1'),
      local('late @ Glow.swift:159', '2'),
      local('onTheLine @ Glow.swift:141', '12'),
      local('onTheLine @ Glow.swift:157', '5'),
    ],
    2: [local('total', '50')],
    3: [local('total', '10')],
  }
  const required = (path: string) => ({
    path,
    mode: 'value' as const,
    required: true,
  })
  const inspectAt = (stopLine?: number) =>
    inspectRustVariables(
      async (reference) => lists[reference] ?? [],
      [{ name: 'Locals', variablesReference: 1, expensive: false }],
      ['scale', 'order.total', 'early', 'mixed', 'late', 'onTheLine'].map(
        required,
      ),
      new AbortController().signal,
      undefined,
      undefined,
      stopLine === undefined
        ? undefined
        : { line: stopLine, path: 'overlay/Glow.swift' },
    )

  // Act
  const atTheStop = await inspectAt(157)
  const withoutALine = await inspectAt()

  // Assert
  assert.deepEqual(
    atTheStop.facts.map(({ path, display }) => `${path} = ${display}`),
    ['scale = 2', 'order.total = 50', 'early = 1'],
  )
  assert.deepEqual(atTheStop.unavailable, [
    'value:mixed',
    'value:late',
    'value:onTheLine',
  ])
  assert.deepEqual(withoutALine.facts, [])
})

// Protects from: a value of the wrong binding, chosen because a macro's line numbers were compared with the stopped file's.
test('two bindings that a macro of another file made are not told apart by the stopped line', async () => {
  // Arrange
  const local = (name: string, value: string) => ({
    name,
    value,
    type: 'i32',
    variablesReference: 0,
  })

  // Act
  const result = await inspectRustVariables(
    async () => [
      local('n @ macros.rs:4', '1'),
      local('n @ macros.rs:20', '2'),
      local('kept @ main.rs:3', '1'),
      local('kept @ main.rs:4', '2'),
    ],
    [{ name: 'Locals', variablesReference: 1, expensive: false }],
    ['n', 'kept'].map((path) => ({
      path,
      mode: 'value' as const,
      required: true,
    })),
    new AbortController().signal,
    undefined,
    undefined,
    { line: 10, path: 'src/main.rs' },
  )

  // Assert
  assert.deepEqual(result.unavailable, ['value:n'])
  assert.deepEqual(
    result.facts.map(({ path, display }) => `${path} = ${display}`),
    ['kept = 2'],
  )
})
