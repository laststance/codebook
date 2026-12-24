import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { replayDebugSnapshotSchema } from '../replayDebugSchemas'
import {
  buildRustStopSnapshot,
  type RustStopReads,
  type RustStopSnapshotInput,
} from '../utils/buildRustStopSnapshot'
import { inspectRustVariables } from '../utils/inspectRustVariables'
import { createRootHider } from '../utils/sanitizeCause'

/** The stop's file as the article cites it and as it was compiled. */
const SOURCE_TEXT =
  'pub fn closest_match(typo: &str) -> Option<&str> {\n    let candidates = ["length"];\n    candidates.first().copied()\n}\n'

/** The SHA-256 of {@link SOURCE_TEXT}, which Codebook checked against the file before and after the build. */
const SOURCE_HASH =
  '63e818212b8dc62021b158e85c15e3381554059ecf7143ed1e18ce63bc123796'

/** The stopped frame, matched to the declared stop at line 3. */
const TOP: DebugProtocol.StackFrame = {
  id: 1,
  name: 'fallow_types::levenshtein::closest_match',
  line: 3,
  column: 5,
  source: { path: '/repo/crates/types/src/levenshtein.rs' },
}

/** The test function that called it, in the same file inside the workspace. */
const TEST_CALLER: DebugProtocol.StackFrame = {
  id: 2,
  name: 'fallow_types::levenshtein::tests::closest_match_finds_typo',
  line: 40,
  column: 9,
  source: {
    name: 'levenshtein.rs',
    path: '/repo/crates/types/src/levenshtein.rs',
  },
}

/** A frame of the standard library, outside the workspace. */
const LIBRARY_CALLER: DebugProtocol.StackFrame = {
  id: 3,
  name: 'core::ops::function::FnOnce::call_once',
  line: 250,
  column: 5,
  source: { path: '/rustc/90b35a6/library/core/src/ops/function.rs' },
}

/** The Locals of the stopped frame: a leaf, an array whose element a declared path opened, and a struct nobody opened. */
const LOCALS: DebugProtocol.Variable[] = [
  { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 },
  {
    name: 'candidates',
    value: '{"length"}',
    type: '[&str; 1]',
    variablesReference: 7,
  },
  {
    name: 'options',
    value: '{limit:3}',
    type: 'fallow_types::Options',
    variablesReference: 9,
  },
]

/** The children the declared path `candidates.[0]` opened. */
const OPENED = new Map<number, DebugProtocol.Variable[]>([
  [
    7,
    [{ name: '[0]', value: '"length"', type: '&str', variablesReference: 0 }],
  ],
])

/** The input of a stop at line 3 that read {@link LOCALS}, with the stop's cited text; `reads` and the rest overridable. */
function snapshotInput(
  overrides: Partial<Omit<RustStopSnapshotInput, 'reads'>> & {
    reads?: Partial<RustStopReads>
  } = {},
): RustStopSnapshotInput {
  const { reads, ...rest } = overrides
  return {
    stop: {
      citedPath: 'crates/types/src/levenshtein.rs',
      hash: SOURCE_HASH,
    },
    citedSources: [
      { path: 'crates/types/src/levenshtein.rs', text: SOURCE_TEXT },
    ],
    workspaceRoot: '/repo',
    hideRoots: (text) => text,
    unavailableFacts: [],
    ...rest,
    reads: {
      frames: [TOP],
      moreFrames: false,
      locals: { listed: LOCALS },
      opened: OPENED,
      ...reads,
    },
  }
}

/** The one scope of the stopped frame of a snapshot. */
function localsScopeOf(snapshot: ReturnType<typeof buildRustStopSnapshot>) {
  return snapshot?.frames[0]?.scopes[0]
}

// protects=a history's stop holds what the replay shows: the stopped frame with the verified executed text under the stop's recorded path, every local in the debugger's order, the field a declared path opened, an unopened struct saying so, and the caller frames with their recorded locations and the sentence that their values were not recorded (Issue 443 Task 4, design 10.1); fails_when=a local, the opened field, the source text, a caller frame or its location is missing or wrong, or the snapshot fails the replay schema; no_claim=what the real lldb-dap lists
test('a stop snapshot holds the stack, every local, the opened fields and the verified source text', () => {
  // Arrange
  const input = snapshotInput({
    reads: { frames: [TOP, TEST_CALLER, LIBRARY_CALLER] },
  })

  // Act
  const snapshot = buildRustStopSnapshot(input)

  // Assert
  assert.deepEqual(snapshot, {
    version: 1,
    frames: [
      {
        name: 'fallow_types::levenshtein::closest_match',
        line: 3,
        column: 5,
        source: {
          text: SOURCE_TEXT,
          hash: SOURCE_HASH,
          line: 3,
          name: 'crates/types/src/levenshtein.rs',
        },
        scopes: [{ name: 'Locals', variables: [0, 1, 2] }],
      },
      {
        name: 'fallow_types::levenshtein::tests::closest_match_finds_typo',
        line: 40,
        column: 9,
        recordedLocation: {
          name: 'levenshtein.rs',
          path: 'crates/types/src/levenshtein.rs',
        },
        scopes: [],
      },
      {
        name: 'core::ops::function::FnOnce::call_once',
        line: 250,
        column: 5,
        recordedLocation: { name: 'function.rs' },
        scopes: [],
      },
    ],
    variables: [
      { name: 'typo', value: '"lenght"', type: '&str', children: [] },
      {
        name: 'candidates',
        value: '{"length"}',
        type: '[&str; 1]',
        children: [3],
      },
      {
        name: 'options',
        value: '{limit:3}',
        type: 'fallow_types::Options',
        children: [],
        unavailable: 'Not opened during the run.',
      },
      { name: '[0]', value: '"length"', type: '&str', children: [] },
    ],
    limitations: ['Values were recorded for the stopped function only.'],
  })
  assert.equal(replayDebugSnapshotSchema.safeParse(snapshot).success, true)
})

// protects=a stop whose cited text is not the text that ran (no cited source of its path, or one whose SHA-256 is not the stop's) gets no snapshot, so the history stores the stop as not presentable instead of a source that did not run (design 3 step 1); fails_when=a snapshot is built from an unverified or absent text; no_claim=how the history words the missing snapshot (slice A)
test('a stop whose cited text is missing or hashes otherwise has no snapshot', () => {
  // Arrange
  const withoutSource = snapshotInput({ citedSources: [] })
  const withEditedSource = snapshotInput({
    citedSources: [
      {
        path: 'crates/types/src/levenshtein.rs',
        text: `// edited\n${SOURCE_TEXT}`,
      },
    ],
  })

  // Act
  const snapshots = [withoutSource, withEditedSource].map(buildRustStopSnapshot)

  // Assert
  assert.deepEqual(snapshots, [undefined, undefined])
})

// protects=a value the stop's facts mask (a secret-named local, a value a sibling names secret) reads masked in the snapshot too, and a private folder in a value is hidden in both, because both use one display function (design 8 risk: the two masking rules must agree); fails_when=the snapshot shows a value the facts mask, or hides folders another way; no_claim=every secret shape (the masking helpers' own tests)
test('a value the facts mask or hide reads the same text in the snapshot', async () => {
  // Arrange
  const hideRoots = createRootHider({ storage: [], home: '/Users/learner' })
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'api_key',
      value: '"live-1234"',
      type: '&str',
      variablesReference: 0,
    },
    {
      name: 'header',
      value: '{name:"Authorization"}',
      type: 'fallow::Header',
      variablesReference: 5,
    },
    {
      name: 'manifest',
      value: '"/Users/learner/repo/Cargo.toml"',
      type: '&str',
      variablesReference: 0,
    },
  ]
  const headerFields: DebugProtocol.Variable[] = [
    {
      name: 'name',
      value: '"Authorization"',
      type: '&str',
      variablesReference: 0,
    },
    {
      name: 'value',
      value: '"Bearer abc"',
      type: '&str',
      variablesReference: 0,
    },
  ]
  const answers: Record<number, DebugProtocol.Variable[]> = {
    1: locals,
    5: headerFields,
  }
  const inspected = await inspectRustVariables(
    async (reference) => answers[reference] ?? [],
    [{ name: 'Locals', variablesReference: 1, expensive: false }],
    [
      { path: 'api_key', mode: 'value', required: true },
      { path: 'header.value', mode: 'value', required: true },
      { path: 'manifest', mode: 'value', required: true },
    ],
    new AbortController().signal,
    hideRoots,
  )

  // Act
  const snapshot = buildRustStopSnapshot(
    snapshotInput({
      hideRoots,
      reads: {
        locals: { listed: locals },
        opened: new Map([[5, headerFields]]),
      },
    }),
  )

  // Assert
  const valueOf = (name: string) =>
    snapshot?.variables.find((variable) => variable.name === name)?.value
  assert.deepEqual(
    inspected.facts.map((fact) => fact.display),
    ['[masked]', '[masked]', '"~/repo/Cargo.toml"'],
  )
  assert.deepEqual(
    [valueOf('api_key'), valueOf('value'), valueOf('manifest')],
    ['[masked]', '[masked]', '"~/repo/Cargo.toml"'],
  )
})

// Protects from: two bindings that a macro of another file made, recorded as if lines of the stopped file had made them, and a secret bound twice recorded in clear.
test('names bound twice keep the file and line that made them in a Rust snapshot', () => {
  // Arrange
  const local = (name: string, value: string): DebugProtocol.Variable => ({
    name,
    value,
    type: '&str',
    variablesReference: 0,
  })

  // Act
  const snapshot = buildRustStopSnapshot(
    snapshotInput({
      reads: {
        locals: {
          listed: [
            local('n @ macros.rs:4', '"1"'),
            local('n @ macros.rs:5', '"2"'),
            local('password @ levenshtein.rs:8', '"hunter2 "'),
            local('password @ levenshtein.rs:9', '"hunter2"'),
          ],
        },
        opened: new Map(),
      },
    }),
  )

  // Assert
  assert.deepEqual(
    snapshot?.variables.map(({ name, value }) => `${name} = ${value}`),
    [
      'n @ macros.rs:4 = "1"',
      'n @ macros.rs:5 = "2"',
      'password @ levenshtein.rs:8 = [masked]',
      'password @ levenshtein.rs:9 = [masked]',
    ],
  )
})

// protects=a tuple local that pairs a secret name with its value — whether undeclared and unopened or opened into fields, including an expandable struct field — reads masked in the snapshot exactly as the facts read it: the tuple's summary whole, of its opened fields the value beside the name, and never any child below a masked field (ship pass 1, findings 19 and 39); fails_when=the snapshot keeps the value's text anywhere, expands a masked tuple field, or reads another text than the facts; no_claim=what the real lldb-dap writes for a tuple
test('a tuple local that pairs a secret name with its value reads masked in the snapshot as in the facts', async () => {
  // Arrange
  const locals: DebugProtocol.Variable[] = [
    {
      name: 'header',
      value: '("api_key", "live-7f3a9c")',
      type: '(&str, &str)',
      variablesReference: 5,
    },
    {
      name: 'creds',
      value: '("DATABASE_PASSWORD", "hunter2")',
      type: '(&str, &str)',
      variablesReference: 0,
    },
    {
      name: 'nested',
      value: '("token", {raw:"live-9e2b1d"})',
      type: '(&str, app::Secret)',
      variablesReference: 8,
    },
  ]
  const headerFields: DebugProtocol.Variable[] = [
    { name: '0', value: '"api_key"', type: '&str', variablesReference: 0 },
    { name: '1', value: '"live-7f3a9c"', type: '&str', variablesReference: 0 },
  ]
  const nestedFields: DebugProtocol.Variable[] = [
    { name: '0', value: '"token"', type: '&str', variablesReference: 0 },
    {
      name: '1',
      value: '{raw:"live-9e2b1d"}',
      type: 'app::Secret',
      variablesReference: 9,
    },
  ]
  const nestedInner: DebugProtocol.Variable[] = [
    {
      name: 'raw',
      value: '"live-9e2b1d"',
      type: '&str',
      variablesReference: 0,
    },
  ]
  const answers: Record<number, DebugProtocol.Variable[]> = {
    1: locals,
    5: headerFields,
    8: nestedFields,
    9: nestedInner,
  }
  const inspected = await inspectRustVariables(
    async (reference) => answers[reference] ?? [],
    [{ name: 'Locals', variablesReference: 1, expensive: false }],
    [
      { path: 'header', mode: 'value', required: true },
      { path: 'header.0', mode: 'value', required: true },
      { path: 'header.1', mode: 'value', required: true },
      { path: 'nested.1', mode: 'value', required: true },
    ],
    new AbortController().signal,
  )

  // Act
  const snapshot = buildRustStopSnapshot(
    snapshotInput({
      reads: {
        locals: { listed: locals },
        opened: new Map([
          [5, headerFields],
          [8, nestedFields],
          [9, nestedInner],
        ]),
      },
    }),
  )

  // Assert
  assert.deepEqual(
    inspected.facts.map((fact) => fact.display),
    ['[masked]', '"api_key"', '[masked]', '[masked]'],
  )
  assert.deepEqual(snapshot?.variables, [
    {
      name: 'header',
      value: '[masked]',
      type: '(&str, &str)',
      children: [3, 4],
    },
    { name: 'creds', value: '[masked]', type: '(&str, &str)', children: [] },
    {
      name: 'nested',
      value: '[masked]',
      type: '(&str, app::Secret)',
      children: [5, 6],
    },
    { name: '0', value: '"api_key"', type: '&str', children: [] },
    { name: '1', value: '[masked]', type: '&str', children: [] },
    { name: '0', value: '"token"', type: '&str', children: [] },
    {
      name: '1',
      value: '[masked]',
      type: 'app::Secret',
      children: [],
      unavailable: 'The fields of a masked value are not recorded.',
    },
  ])
  const serialized = JSON.stringify(snapshot)
  assert.equal(serialized.includes('live-7f3a9c'), false)
  assert.equal(serialized.includes('hunter2'), false)
  assert.equal(serialized.includes('live-9e2b1d'), false)
  assert.equal(replayDebugSnapshotSchema.safeParse(snapshot).success, true)
})

// protects=a stop whose Locals list was not answered in time, or whose frame had no Locals scope, records the scope with no value and one fixed sentence, never the debugger's text, so the history reads it as not presentable by structure (design 10.1); fails_when=a value or a debugger message appears, or the scope is dropped; no_claim=the run's timeout itself (rustLaunchAndPause5)
test('a Locals scope that was not listed records no value and its fixed reason', () => {
  // Arrange
  const timedOut = snapshotInput({
    reads: { locals: { notListed: 'timeout' }, opened: new Map() },
  })
  const missing = snapshotInput({
    reads: { locals: { notListed: 'no-locals-scope' }, opened: new Map() },
  })

  // Act
  const scopes = [timedOut, missing].map((input) =>
    localsScopeOf(buildRustStopSnapshot(input)),
  )

  // Assert
  assert.deepEqual(scopes, [
    {
      name: 'Locals',
      variables: [],
      unavailable: 'The locals of this function were not listed in time.',
    },
    {
      name: 'Locals',
      variables: [],
      unavailable: 'The debugger listed no locals scope for this function.',
    },
  ])
})

// protects=a Locals list the debugger answered with an error, and a stop whose declared value's read ran out of time after the list answered, each record the scope with no value and their own fixed sentence, so a replay never says the locals were not listed in time when the list answered (review slice 3, findings on the replay-only list and on the timeout's description); fails_when=either reason reads another reason's sentence, a value appears, or the scope is dropped; no_claim=which read the debugger timed out (rustLaunchAndPause6)
test('a refused Locals list and a timed-out value read record no value and their own fixed reasons', () => {
  // Arrange
  const refused = snapshotInput({
    reads: { locals: { notListed: 'refused' }, opened: new Map() },
  })
  const valueTimedOut = snapshotInput({
    reads: { locals: { notListed: 'value-timeout' }, opened: new Map() },
  })

  // Act
  const scopes = [refused, valueTimedOut].map((input) =>
    localsScopeOf(buildRustStopSnapshot(input)),
  )

  // Assert
  assert.deepEqual(scopes, [
    {
      name: 'Locals',
      variables: [],
      unavailable: 'The debugger did not list the locals of this function.',
    },
    {
      name: 'Locals',
      variables: [],
      unavailable:
        'A declared value of this function was not read in time, so none of its locals were recorded.',
    },
  ])
})

// Value: protects=a stop whose top-level scope read was skipped because another stack frame was selected records the Locals scope with no variables and its fixed sentence while keeping source and stack intact (Cycle 0177 Task 1); fails_when=frame-changed leaks opened children, emits another reason's sentence, or fails the replay schema; seam=buildRustStopSnapshot + replayDebugSnapshotSchema; no_claim=when VscodeRustLldbDebugger emits frame-changed (rustLaunchAndPause5)
test('a frame-changed Locals read records no variables, omits opened children, and uses its fixed reason', () => {
  // Arrange
  const input = snapshotInput({
    reads: {
      frames: [TOP, TEST_CALLER],
      locals: { notListed: 'frame-changed' },
      opened: OPENED,
    },
  })

  // Act
  const snapshot = buildRustStopSnapshot(input)

  // Assert
  assert.equal(replayDebugSnapshotSchema.safeParse(snapshot).success, true)
  assert.equal(snapshot?.frames.length, 2)
  assert.deepEqual(localsScopeOf(snapshot), {
    name: 'Locals',
    variables: [],
    unavailable:
      'Another stack frame was selected while reading the locals of this function, so none were recorded.',
  })
  assert.deepEqual(snapshot?.variables, [])
})

// protects=a frame with more locals than the snapshot keeps reads its Locals as not listed instead of a list cut in the middle (design 10.1, RUST_REPLAY_DEBUG_MAX_VARIABLES 256); fails_when=the first 256 locals are kept as if they were all; no_claim=the bound's final value (the native check sets it)
test('a frame with more locals than the bound records none of them', () => {
  // Arrange
  const listed = Array.from({ length: 257 }, (_unused, index) => ({
    name: `local_${index}`,
    value: `${index}`,
    variablesReference: 0,
  }))

  // Act
  const snapshot = buildRustStopSnapshot(
    snapshotInput({ reads: { locals: { listed } } }),
  )

  // Assert
  assert.deepEqual(localsScopeOf(snapshot), {
    name: 'Locals',
    variables: [],
    unavailable:
      'This function had more than 256 locals, so none were recorded.',
  })
  assert.deepEqual(snapshot?.variables, [])
})

// protects=a value too long for a snapshot text reads one marker and none of its text, a value a sibling names secret shows no fields even when an answer holds them, and fields below the replay's depth bound are left out with their sentence, so the snapshot always passes the schema (design 10.1, REPLAY_DEBUG_MAX_DEPTH 5); fails_when=a long value is cut, a masked value's fields appear, or a deep path breaks the schema and the stop loses its snapshot; no_claim=lldb-dap's own summary lengths
test('a long value, a masked value and fields past the depth bound are recorded without their text', () => {
  // Arrange
  const fields = (name: string, reference: number) => [
    { name, value: `{${name}}`, variablesReference: reference },
  ]
  const listed: DebugProtocol.Variable[] = [
    { name: 'text', value: `"${'x'.repeat(5_000)}"`, variablesReference: 0 },
    { name: 'name', value: '"password"', variablesReference: 0 },
    { name: 'value', value: '{hunter}', variablesReference: 30 },
    { name: 'a', value: '{a}', variablesReference: 11 },
  ]
  const opened = new Map<number, DebugProtocol.Variable[]>([
    [30, fields('inner', 0)],
    [11, fields('b', 12)],
    [12, fields('c', 13)],
    [13, fields('d', 14)],
    [14, fields('e', 15)],
    [15, fields('f', 0)],
  ])

  // Act
  const snapshot = buildRustStopSnapshot(
    snapshotInput({ reads: { locals: { listed }, opened } }),
  )

  // Assert
  assert.deepEqual(snapshot?.variables, [
    {
      name: 'text',
      value: '[value not shown: longer than 4,096 characters]',
      children: [],
    },
    { name: 'name', value: '"password"', children: [] },
    {
      name: 'value',
      value: '[masked]',
      children: [],
      unavailable: 'The fields of a masked value are not recorded.',
    },
    { name: 'a', value: '{a}', children: [4] },
    { name: 'b', value: '{b}', children: [5] },
    { name: 'c', value: '{c}', children: [6] },
    { name: 'd', value: '{d}', children: [7] },
    {
      name: 'e',
      value: '{e}',
      children: [],
      unavailable: 'Fields below this level were not recorded.',
    },
  ])
  assert.equal(replayDebugSnapshotSchema.safeParse(snapshot).success, true)
})

// protects=a declared path that opened more children than the snapshot records (REPLAY_DEBUG_MAX_VARIABLES 2,000 with the locals already listed) records that value with no fields and the fixed sentence, keeps the other locals, and the snapshot still passes the replay schema, so the stop keeps its snapshot (ship pass 1, finding 30); fails_when=the children are recorded past the bound (the schema then refuses the snapshot and the stop is stored without one) or the sentence differs; no_claim=how many children the real lldb-dap answers
test('a value whose opened children pass the variable bound records none of them and the snapshot passes the schema', () => {
  // Arrange
  const listed: DebugProtocol.Variable[] = [
    { name: 'typo', value: '"lenght"', type: '&str', variablesReference: 0 },
    {
      name: 'words',
      value: 'size=2000',
      type: 'alloc::vec::Vec<&str>',
      variablesReference: 7,
    },
  ]
  const words = Array.from({ length: 2_000 }, (_unused, index) => ({
    name: `[${index}]`,
    value: `"word_${index}"`,
    type: '&str',
    variablesReference: 0,
  }))

  // Act
  const snapshot = buildRustStopSnapshot(
    snapshotInput({
      reads: { locals: { listed }, opened: new Map([[7, words]]) },
    }),
  )

  // Assert
  assert.deepEqual(snapshot?.variables, [
    { name: 'typo', value: '"lenght"', type: '&str', children: [] },
    {
      name: 'words',
      value: 'size=2000',
      type: 'alloc::vec::Vec<&str>',
      children: [],
      unavailable:
        'This value had more fields than Codebook records, so none were recorded.',
    },
  ])
  assert.equal(replayDebugSnapshotSchema.safeParse(snapshot).success, true)
})

// protects=a snapshot says when the debugger reported frames below the recorded ones and names each required value the stop could not read, in fixed sentences (design 10.1, design 3 step 5); fails_when=a deeper stack reads as whole, or an unread required value is not named; no_claim=how the replay draws limitations (slice D)
test('a deeper stack and an unread required value are named as limitations', () => {
  // Arrange
  const input = snapshotInput({
    reads: { moreFrames: true },
    unavailableFacts: ['value:typo'],
  })

  // Act
  const snapshot = buildRustStopSnapshot(input)

  // Assert
  assert.deepEqual(snapshot?.limitations, [
    'The stack below these frames was not recorded.',
    'Required fact value:typo could not be read at this stop.',
  ])
})

// protects=the stopped frame's source is named by the stop's one recorded path (private folders hidden, a credential-shaped folder name masked), the same string the history records the stop under, so the replay's source check compares like with like (design 10.5); fails_when=the snapshot names the declared path unmasked, or another spelling than the stop's; no_claim=the sink's own path (slice A)
test('a stop in a folder named like a token names its source by the masked recorded path', () => {
  // Arrange
  const citedPath = `ghp_${'a'.repeat(36)}/lib.rs`
  const input = snapshotInput({
    stop: { citedPath, hash: SOURCE_HASH },
    citedSources: [{ path: citedPath, text: SOURCE_TEXT }],
  })

  // Act
  const snapshot = buildRustStopSnapshot(input)

  // Assert
  assert.equal(snapshot?.frames[0]?.source?.name, '[masked]/lib.rs')
})
