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
  const { opened, shortened } = await openReplayChildren(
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
      shortened,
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
  const { opened, shortened } = await openReplayChildren(
    {
      locals: { listed: [variable('price', 'Price', 'Price', 3)] },
      opened: new Map([[2, [...rows, raw]]]),
    },
    async () => [],
    // The time for reads is over at once.
    () => (clockMs += 60_000),
  )

  // Assert
  assert.equal(opened.get(2)?.length, 16)
  assert.equal(opened.get(2)?.at(-1)?.name, '[15]')
  assert.deepEqual([...shortened], [[2, 601]])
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
