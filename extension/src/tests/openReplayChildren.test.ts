import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { sha256 } from '../runtimeSupport/utils/sha256'
import {
  buildRustStopSnapshot,
  type RustStopReads,
} from '../utils/buildRustStopSnapshot'
import { openReplayChildren } from '../utils/openReplayChildren'

/** A variable as the debugger lists it; `reference` makes it expandable. */
function variable(
  name: string,
  value: string,
  type: string,
  reference = 0,
  elements?: number,
): DebugProtocol.Variable {
  return {
    name,
    value,
    type,
    variablesReference: reference,
    ...(elements === undefined ? {} : { indexedVariables: elements }),
  }
}

/** The replay's variables of a stop with these locals, whose children the debugger gives from a table, as `name = value`, indented by depth. */
async function replayedVariables(
  locals: DebugProtocol.Variable[],
  children: Record<number, DebugProtocol.Variable[]>,
) {
  const asked: number[] = []
  const reads: Pick<RustStopReads, 'locals' | 'opened'> = {
    locals: { listed: locals },
    opened: new Map(),
  }
  const { opened, cut } = await openReplayChildren(
    reads,
    async (reference, count) => {
      asked.push(reference)
      const listed = children[reference]
      if (!listed) throw new Error('the debugger refused')
      return listed.slice(0, count)
    },
  )
  const snapshot = buildRustStopSnapshot({
    reads: {
      frames: [{ id: 1, name: 'discounted(_:by:)', line: 1, column: 1 }],
      moreFrames: false,
      ...reads,
      opened,
      cut,
    },
    stop: { citedPath: 'Sources/Price.swift', hash: sha256('let a = 1\n') },
    citedSources: [{ path: 'Sources/Price.swift', text: 'let a = 1\n' }],
    workspaceRoot: '/repo',
    hideRoots: (text) => text,
    unavailableFacts: [],
  })
  assert.ok(snapshot)
  const lines: string[] = []
  const write = (indexes: readonly number[], indent: string): void => {
    for (const index of indexes) {
      const shown = snapshot.variables[index]
      if (!shown) continue
      const note = shown.unavailable ? ` (${shown.unavailable})` : ''
      lines.push(`${indent}${shown.name} = ${shown.value}${note}`)
      write(shown.children, `${indent}  `)
    }
  }
  write(snapshot.frames[0]?.scopes[0]?.variables ?? [], '')
  return { lines, asked }
}

// Protects from: a replay in which a Swift struct is only the name of its type.
test('a replayed struct shows its fields, and a dictionary its first entries', async () => {
  // Act
  const { lines } = await replayedVariables(
    [
      variable('price', 'main.Price', 'main.Price', 2),
      variable('labels', '1 key/value pair', '[Int : String]', 3, 1),
      variable('percent', '25', 'Int'),
    ],
    {
      2: [variable('amount', '200', 'Int')],
      3: [variable('[0]', '', '(key: Int, value: String)', 4)],
      4: [variable('key', '7', 'Int'), variable('value', '"sale"', 'String')],
    },
  )

  // Assert
  assert.deepEqual(lines, [
    'price = main.Price',
    '  amount = 200',
    'labels = 1 key/value pair',
    '  [0] = ',
    '    key = 7',
    '    value = "sale"',
    'percent = 25',
  ])
})

// Protects from: a long array that fills the history, or that is cut without a word.
test('a long array is recorded with its first 16 elements and says so', async () => {
  // Arrange
  const rows = Array.from({ length: 601 }, (_value, index) =>
    variable(`[${index}]`, String(index), 'Int'),
  )

  // Act
  const { lines } = await replayedVariables(
    [variable('rows', '601 values', '[Int]', 2, 601)],
    { 2: rows },
  )

  // Assert
  assert.equal(lines.length, 17)
  assert.equal(
    lines[0],
    'rows = 601 values (The first 16 of 601 elements were recorded.)',
  )
  assert.equal(lines[16], '  [15] = 15')
})

// Protects from: an inspected element such as `rows.[0]` bringing its whole array into the replay, which can use up the room for every other value.
test('an array that a declared value opened is recorded with its first 16 elements too, also when nothing is read after it', async () => {
  // Arrange
  const rows = Array.from({ length: 601 }, (_value, index) =>
    variable(`[${index}]`, String(index), 'Int'),
  )
  const raw = variable('[raw]', '', '[Int]')
  let clockMs = 0

  // Act
  const { opened, cut } = await openReplayChildren(
    {
      locals: { listed: [variable('price', 'Price', 'Price', 3)] },
      opened: new Map([[2, [...rows, raw]]]),
    },
    async () => [],
    // The time for reads is over at once.
    () => (clockMs += 60_000),
  )

  // Assert
  assert.equal(opened.has(2), false)
  assert.equal(cut.get(2)?.rows.length, 16)
  assert.equal(cut.get(2)?.rows.at(-1)?.name, '[15]')
  assert.equal(cut.get(2)?.total, 601)
})

// Protects from: a password saved because it is a field of a struct, or a value in a dictionary beside its key.
test('a secret field and the value beside a secret key are masked in the replay', async () => {
  // Act
  const { lines } = await replayedVariables(
    [
      variable('login', 'main.Login', 'main.Login', 2),
      variable('headers', '1 key/value pair', '[String : String]', 3, 1),
    ],
    {
      2: [
        variable('name', '"ada"', 'String'),
        variable('password', '"plain words"', 'String'),
      ],
      3: [variable('[0]', '', '(key: String, value: String)', 4)],
      4: [
        variable('key', '"password"', 'String'),
        variable('value', '"plain words"', 'String'),
      ],
    },
  )

  // Assert
  assert.deepEqual(lines, [
    'login = main.Login',
    '  name = "ada"',
    '  password = [masked]',
    'headers = 1 key/value pair',
    '  [0] = ',
    '    key = "password"',
    '    value = [masked]',
  ])
})

/** A list of texts with the name of a secret at one place. */
function textsNaming(place: number, count: number): DebugProtocol.Variable[] {
  return Array.from({ length: count }, (_value, index) =>
    variable(
      `[${index}]`,
      index === place ? '"password"' : `"word ${index}"`,
      'String',
    ),
  )
}

// Protects from: a password that is masked while the run is live and saved readable, because the element that names it lies behind the first 16.
test('an element that a later one names a secret is masked in the replay, whoever read the collection', async () => {
  // Arrange
  const words = textsNaming(20, 40)

  // Act
  const walked = await replayedVariables(
    [variable('words', '40 values', '[String]', 2, 40)],
    { 2: words },
  )
  const { cut } = await openReplayChildren(
    { locals: { listed: [] }, opened: new Map([[2, words]]) },
    async () => [],
  )

  // Assert
  assert.deepEqual(walked.lines.slice(0, 3), [
    'words = 40 values (The first 16 of 40 elements were recorded.)',
    '  [0] = [masked]',
    '  [1] = [masked]',
  ])
  assert.equal(walked.lines.join().includes('word 5'), false)
  assert.deepEqual(
    [...(cut.get(2)?.secretIndexes ?? [])].slice(0, 3),
    [0, 1, 2],
  )
})

// Protects from: texts saved from a collection nobody read to its end, where the rest can name one of them a secret.
test('of a long collection of texts that is not read whole no element is recorded, and the replay says why', async () => {
  // Act
  const texts = await replayedVariables(
    [variable('words', '5,000 values', '[String]', 2, 5_000)],
    { 2: textsNaming(4_000, 5_000) },
  )
  // The debugger stops answering after the first elements.
  const mixed = await replayedVariables(
    [variable('list', '300 values', '[Any]', 2, 300)],
    {
      2: Array.from({ length: 300 }, (_value, index) =>
        variable(`[${index}]`, String(index), 'Int'),
      ),
    },
  )

  // Assert
  assert.deepEqual(texts, {
    lines: [
      'words = 5,000 values (None of the 5,000 elements were recorded: Codebook could not check them all for names of secrets.)',
    ],
    asked: [2],
  })
  assert.deepEqual(mixed.lines, [
    'list = 300 values (None of the 300 elements were recorded: Codebook could not check them all for names of secrets.)',
  ])
})

// Protects from: a long list of structs or a long dictionary that shows nothing, although its type says that no element is a text.
test('a long collection of one closed type is recorded from its first elements alone', async () => {
  // Arrange
  const rules = Array.from({ length: 5_000 }, (_value, index) =>
    variable(`[${index}]`, 'main.Rule', 'main.Rule', 100 + index),
  )
  const prices = Array.from({ length: 5_000 }, (_value, index) =>
    variable(
      `[${index}]`,
      '(key: String, value: Int)',
      '(key: String, value: Int)',
    ),
  )

  // Act
  const { lines, asked } = await replayedVariables(
    [
      variable('rules', '5,000 values', '[main.Rule]', 2, 5_000),
      variable('prices', '5,000 pairs', '[String : Int]', 3, 5_000),
    ],
    {
      2: rules,
      3: prices,
      ...Object.fromEntries(
        rules.map((_rule, index) => [
          100 + index,
          [variable('percent', String(index), 'Int')],
        ]),
      ),
    },
  )

  // Assert
  assert.equal(
    lines[0],
    'rules = 5,000 values (The first 16 of 5,000 elements were recorded.)',
  )
  assert.equal(lines[2], '    percent = 0')
  assert.equal(
    lines[33],
    'prices = 5,000 pairs (The first 16 of 5,000 elements were recorded.)',
  )
  assert.deepEqual(asked.slice(0, 2), [2, 3])
})

// Protects from: a stop that is lost, or a run that waits, because one value cannot be opened.
test('a value the debugger refuses to open ends the reads and keeps the rest', async () => {
  // Act
  const { lines, asked } = await replayedVariables(
    [
      variable('price', 'main.Price', 'main.Price', 2),
      variable('report', 'main.Report', 'main.Report', 9),
      variable('other', 'main.Price', 'main.Price', 2),
    ],
    { 2: [variable('amount', '200', 'Int')] },
  )

  // Assert
  assert.deepEqual(asked, [2, 9])
  assert.deepEqual(lines, [
    'price = main.Price',
    '  amount = 200',
    'report = main.Report (Not opened during the run.)',
    'other = main.Price',
    '  amount = 200',
  ])
})

// Protects from: a password saved in clear because the function has two bindings of its name, which the debugger lists as `password @ Login.swift:12`, and a replay that names the file the debugger got wrong.
test('a secret that is bound twice is masked in the replay, and so is the value beside a renamed key; the names tell the lines', async () => {
  // Act
  const { lines } = await replayedVariables(
    [
      variable('password @ password.swift:12', '"hunter2 "', 'String'),
      variable('password @ password.swift:13', '"hunter2"', 'String', 2),
      variable('count @ password.swift:7', '3', 'Int'),
      variable('count @ password.swift:8', '4', 'Int'),
      variable('name @ password.swift:14', '"sessionToken"', 'String'),
      variable('name @ password.swift:15', '"sessionToken"', 'String'),
      variable('value', '"abc"', 'String'),
    ],
    { 2: [variable('utf8', '"hunter2"', 'String')] },
  )
  const ofAMacro = await replayedVariables(
    [
      variable('left @ lib.rs:3', '1', 'i32'),
      variable('left @ macros.rs:40', '2', 'i32'),
    ],
    {},
  )

  // Assert
  assert.deepEqual(lines, [
    'password (line 12) = [masked]',
    'password (line 13) = [masked]',
    '  utf8 = [masked]',
    'count (line 7) = 3',
    'count (line 8) = 4',
    'name (line 14) = "sessionToken"',
    'name (line 15) = "sessionToken"',
    'value = [masked]',
  ])
  assert.deepEqual(ofAMacro.lines, [
    'left @ lib.rs:3 = 1',
    'left @ macros.rs:40 = 2',
  ])
})
