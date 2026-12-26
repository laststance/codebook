import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  BUN_SCOPES_NOT_SAVED_LIMITATION,
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
} from '../constants'
import { figureDraftOf } from '../replayFigures/figureDraftOf'
import { recordedStopsOf } from '../replayFigures/recordedStops'
import { figureOfSavedRecord } from '../replayFigures/savedExplainers'

import { columnOver } from './utils/drawnValues'
import {
  citableEventsOf,
  debuggerStateOf,
  recordedStopEntry,
  stopsAtMarks,
  type WrittenScope,
  type WrittenVariable,
} from './utils/recordedStopEntry'

/** The scopes around a function's own ones, which Codebook records by name alone. */
const AROUND: WrittenScope[] = [
  ['Closure', {}, REPLAY_SCOPE_NOT_CAPTURED_TEXT],
  ['Global', {}, REPLAY_SCOPE_NOT_CAPTURED_TEXT],
]
/** The scopes a JavaScript debugger names in `poll`: those of the blocks, innermost first, then the function's own. */
const inPoll = (
  blocks: readonly Record<string, WrittenVariable>[],
  own: Record<string, WrittenVariable> = {},
): WrittenScope[] => [
  ...blocks.map((variables): WrittenScope => ['Block: poll', variables]),
  ['Local: poll', own],
  ...AROUND,
]

// Value: protects=the learner from a change that never happened: two blocks of one function each have an `i` of their own; fails_when=one function is enough for one variable, so the second block's first value reads as a change of the first one's; why_new=0.2.196 hosted review; seam=none
test('a variable of one block is no change of the variable of that name in the next block', () => {
  // Arrange
  const lines = [
    'function poll() {',
    '  {',
    '    let i = 7',
    '    /*first*/ wait(i)',
    '  }',
    '  {',
    '    let i = 1',
    '    /*second*/ wait(i)',
    '  }',
    '}',
  ]
  const asVariables = stopsAtMarks(lines, [
    { at: 'first', scopes: inPoll([{ i: '7' }]) },
    { at: 'second', scopes: inPoll([{ i: '1' }]) },
  ])
  const inspected = stopsAtMarks(lines, [
    { at: 'first', values: { i: '7' }, scopes: inPoll([{ i: '7' }]) },
    { at: 'second', values: { i: '1' }, scopes: inPoll([{ i: '1' }]) },
  ])

  // Act
  const columns = [columnOver('i', asVariables), columnOver('i', inspected)]
  const draft = figureDraftOf(inspected, citableEventsOf(inspected))

  // Assert
  assert.deepEqual(columns, [
    ['7', '1'],
    ['7', '1'],
  ])
  assert.deepEqual(draft, {})
})

// Value: protects=the learner from a change between the locals of two functions that share a name: the debugger gives both one name and the same scopes; fails_when=the name and the scopes are enough for one function, in a table, in the draft a chat gets, or for functions without braces; or two lines of one function lose their mark because a block, an object or a call with a callback stands between them; why_new=final check of 0.2.197: two nested poll(i) read 7 and a changed 1; seam=none
test('a local of one function is no change of the local of another function with its name in the same file', () => {
  // Arrange
  const nested = [
    'function first() {',
    '  function poll(i) {',
    '    /*one*/ wait(i)',
    '    const row = { id: i, rest: rows.map((entry) => entry.id) }',
    '    if (row.id) {',
    '      i++',
    '      /*inner*/ wait(i)',
    '    }',
    '    i++',
    '    const next = (row) => read(row)',
    '    /*again*/ wait(next(i))',
    '  }',
    '  poll(7)',
    '}',
    'function second() {',
    '  function poll(i) {',
    '    /*other*/ wait(i)',
    '  }',
    '  poll(1)',
    '}',
  ]
  const local = (i: string) => ({ values: { i }, scopes: inPoll([], { i }) })
  const twoFunctions = stopsAtMarks(nested, [
    { at: 'one', ...local('7') },
    { at: 'other', ...local('1') },
  ])
  const oneFunction = stopsAtMarks(nested, [
    { at: 'one', ...local('7') },
    { at: 'inner', ...local('8') },
    { at: 'again', ...local('9') },
  ])
  const withoutBraces = stopsAtMarks(
    [
      'if (isFast) {',
      '  const poll = (i) =>',
      '    /*fast*/ wait(i)',
      '  poll(7)',
      '} else {',
      '  const poll = (i) =>',
      '    /*slow*/ wait(i)',
      '  poll(1)',
      '}',
    ],
    [
      { at: 'fast', ...local('7') },
      { at: 'slow', ...local('1') },
    ],
  )

  // Act and assert
  assert.deepEqual(columnOver('i', twoFunctions), ['7', '1'])
  assert.deepEqual(
    figureDraftOf(twoFunctions, citableEventsOf(twoFunctions)),
    {},
  )
  assert.deepEqual(columnOver('i', withoutBraces), ['7', '1'])
  assert.deepEqual(columnOver('i', oneFunction), ['7', '8*', '9*'])
})

// Value: protects=the learner from a mark nobody can prove; fails_when=two lines of a recording that holds no text of its file count as one function by their name; why_new=final check of 0.2.197; seam=none
test('without the text of the file only stops at one line prove one function', () => {
  // Arrange
  const at = (sequence: number, line: number, i: string) =>
    recordedStopEntry(sequence, { line, scopes: inPoll([], { i }) })

  // Act
  const column = columnOver('i', [at(2, 9, '7'), at(3, 9, '8'), at(5, 14, '9')])

  // Assert
  assert.deepEqual(column, ['7', '8*', '9'])
})

// Value: protects=the learner who follows a loop, for whom the bold value is what the table is there for; fails_when=the check for one variable takes two lines of one loop body for two blocks, or a brace in a text or a comment for the end of one; why_new=0.2.196 hosted review; seam=none
test('a variable of a loop is marked as changed at each stop that shows it changed, on whichever line of the body', () => {
  // Arrange: between the two stops a block opens and closes, and braces stand in a text, a comment and an object.
  const lines = [
    'function poll(limit) {',
    '  for (let i = 0; i < 2; i++) {',
    '    let total = i * 2',
    '    /*before*/ wait(total)',
    '    if (total > limit) {',
    '      log(`} ${total} }`, { total }) // }',
    '    }',
    '    total += limit',
    '    for (const step of steps) {',
    '      /*inside*/ total += step',
    '    }',
    '    /*after*/ wait(total)',
    '  }',
    '}',
  ]
  const around = (i: string, total: string) =>
    inPoll([{ total }, { i }], { limit: '5' })
  const inner = (i: string, total: string) =>
    inPoll([{ step: '1' }, { total }, { i }], { limit: '5' })
  const stops = stopsAtMarks(lines, [
    { at: 'before', scopes: around('0', '0') },
    { at: 'inside', scopes: inner('0', '5') },
    { at: 'after', scopes: around('0', '6') },
    { at: 'before', scopes: around('1', '2') },
    { at: 'inside', scopes: inner('1', '7') },
    { at: 'after', scopes: around('1', '8') },
  ])

  // Act
  const total = columnOver('total', stops)
  const counter = columnOver('i', stops)

  // Assert
  assert.deepEqual(total, ['0', '5*', '6*', '2*', '7*', '8*'])
  assert.deepEqual(counter, ['0', '0', '0', '1*', '1', '1'])
})

// Value: protects=the learner from a change that nobody saw: the debugger lists a getter as `(...)` until it is opened; fails_when=a getter opened at one stop alone marks its object as changed, or hides a change of a member beside it; why_new=review of 0.2.198; seam=none
test('a getter that was opened at one stop alone is no change of its object, and a member beside it that changed is one', () => {
  // Arrange
  const lines = [
    'function poll(order) {',
    '  /*before*/ wait(order)',
    '  /*after*/ wait(order)',
    '}',
  ]
  const orderOf = (count: string, total: string): WrittenScope[] =>
    inPoll([], { order: { value: '{…}', members: { count, total } } })
  const orderAt = (before: WrittenScope[], after: WrittenScope[]) =>
    columnOver(
      'order',
      stopsAtMarks(lines, [
        { at: 'before', scopes: before },
        { at: 'after', scopes: after },
      ]),
    )

  // Act
  const openedLater = orderAt(orderOf('1', '(...)'), orderOf('1', '42'))
  const changedBeside = orderAt(orderOf('1', '(...)'), orderOf('2', '42'))

  // Assert
  assert.deepEqual(openedLater, ['{…}', '{…}'])
  assert.deepEqual(changedBeside, ['{…}', '{…}*'])
})

// Value: protects=the learner of a function whose variable changes inside its blocks; fails_when=a variable of the function itself, or of the code around it, counts as another one in each block, or because the debugger state had no room for the whole scope; why_new=0.2.196 hosted review; seam=none
test('a variable of the function itself stays one variable in every block of it', () => {
  // Arrange: `tries` is the function's own, `limit` stands around it; at the last two stops the function's scope found no room.
  const lines = [
    'function poll() {',
    '  let tries = 0',
    '  if (isOpen) {',
    '    const first = 1',
    '    /*first*/ wait(first)',
    '  }',
    '  try {',
    '    const second = 2',
    '    /*second*/ wait(second)',
    '  } catch {',
    '    const third = 3',
    '    /*third*/ wait(third)',
    '  }',
    '}',
  ]
  const noRoom = (block: Record<string, string>): WrittenScope[] => [
    ['Block: poll', block],
    ['Local: poll', {}, 'Historical variable count limit reached.'],
    ...AROUND,
  ]
  const stops = stopsAtMarks(lines, [
    {
      at: 'first',
      values: { tries: '1', limit: '5' },
      scopes: inPoll([{ first: '1' }], { tries: '1' }),
    },
    {
      at: 'second',
      values: { tries: '2', limit: '6' },
      scopes: noRoom({ second: '2' }),
    },
    {
      at: 'third',
      values: { tries: '3', limit: '7' },
      scopes: noRoom({ third: '3' }),
    },
  ])

  // Act
  const own = columnOver('tries', stops)
  const outside = columnOver('limit', stops)

  // Assert
  assert.deepEqual(own, ['1', '2*', '3*'])
  assert.deepEqual(outside, ['5', '6*', '7*'])
})

// Value: protects=the learner from a change between a function's variable and the one of a block that hides it; fails_when=the scope a name is bound in is not compared, or a scope without room is taken for one that does not hold the name; why_new=0.2.196 hosted review; seam=none
test('a variable that a block hides behind one of its own is another variable', () => {
  // Arrange
  const lines = [
    'function poll() {',
    '  let i = 7',
    '  /*own*/ wait(i)',
    '  if (isOpen) {',
    '    let i = 1',
    '    /*hidden*/ wait(i)',
    '  }',
    '}',
  ]
  const stops = stopsAtMarks(lines, [
    { at: 'own', values: { i: '7' }, scopes: inPoll([], { i: '7' }) },
    {
      at: 'hidden',
      values: { i: '1' },
      scopes: inPoll([{ i: '1' }], { i: '7' }),
    },
  ])
  const withoutRoom = stopsAtMarks(lines, [
    { at: 'own', values: { i: '7' }, scopes: inPoll([], { i: '7' }) },
    {
      at: 'hidden',
      values: { i: '1' },
      scopes: [
        ['Block: poll', {}, 'Historical variable count limit reached.'],
        ['Local: poll', {}, 'Historical variable count limit reached.'],
        ...AROUND,
      ],
    },
  ])

  // Act
  const columns = [columnOver('i', stops), columnOver('i', withoutRoom)]

  // Assert
  assert.deepEqual(columns, [
    ['7', '1'],
    ['7', '1'],
  ])
})

// Value: protects=the learner from a change between two blocks' variables however each block declares its own; fails_when=a declaration in a pattern, in a list, or in the head of a loop or a catch is read as a use of the function's variable; why_new=0.2.196 hosted review; seam=the scopes had no room, so the source alone tells
test('a block that declares the name in any way has a variable of its own', () => {
  // Arrange: one line of each block declares `size`, and the function has a `size` too.
  const declarations = [
    'if (isOpen) { let size = 1',
    'if (isOpen) { let first = 1, size = 2',
    'if (isOpen) { const { size } = row',
    'if (isOpen) { const { of: { size } } = row',
    'if (isOpen) { const [first, ...size] = row',
    'if (isOpen) { const { of: size = 3 } = row',
    'for (let size = 0; size < 2; size++) {',
    'for (const [index, size] of rows) {',
    'try { wait() } catch (size) {',
    'if (isOpen) { const { /* wide */ size } = row',
    'for (const row of rows) /* each */ { let /* high */ size = 2',
    'try { wait() } catch /* it */ (size) /* then */ {',
    'for /* all */ (const size of rows) if (isOpen) {',
  ]
  const uses = [
    'if (size > 2) {',
    'if (isOpen) { wait(first, size); const other = [size]',
    'for (const row of rowsOf(size)) { const { first = size } = row',
  ]
  const noRoom: WrittenScope[] = [
    ['Block: poll', {}, 'Historical variable count limit reached.'],
    ['Local: poll', {}, 'Historical variable count limit reached.'],
    ...AROUND,
  ]
  const columnWith = (block: string) =>
    columnOver(
      'size',
      stopsAtMarks(
        [
          'function poll() {',
          '  let size = 7',
          '  /*own*/ wait(size)',
          `  ${block}`,
          '    /*block*/ wait(size)',
          '  }',
          '}',
        ],
        [
          { at: 'own', values: { size: '7' }, scopes: inPoll([]) },
          { at: 'block', values: { size: '1' }, scopes: noRoom },
        ],
      ),
    )

  // Act
  const declared = declarations.map(columnWith)
  const used = uses.map(columnWith)

  // Assert
  assert.deepEqual(
    declared,
    declarations.map(() => ['7', '1']),
  )
  assert.deepEqual(
    used,
    uses.map(() => ['7', '1*']),
  )
})

// Value: protects=the learner from a change that the recorded scopes only seem to prove; fails_when=a stop above its block's own declaration counts as one outside it, or a variable found in the function hides that a block in front of it was not recorded whole; why_new=0.2.196 hosted review, found by comparing with V8's own scopes; seam=none
test('a block that was not recorded whole is no proof for the variable of the function', () => {
  // Arrange
  const lines = [
    'function poll() {',
    '  let size = 7',
    '  /*own*/ wait(size)',
    '  if (isOpen) {',
    '    /*above*/ wait()',
    '    let size = 1',
    '    /*below*/ wait(size)',
    '  }',
    '}',
  ]
  const values = { size: '1' }
  const own = {
    at: 'own',
    values: { size: '7' },
    scopes: inPoll([], { size: '7' }),
  }
  const around: WrittenScope[] = [['Local: poll', { size: '7' }], ...AROUND]
  const noRoom: WrittenScope = [
    'Block: poll',
    {},
    'Historical variable count limit reached.',
  ]
  const maskedNames: WrittenScope = ['Block: poll', { 's[masked]ze': '1' }]

  // Act
  const columns = [
    stopsAtMarks(lines, [
      own,
      { at: 'above', values, scopes: [noRoom, ...around] },
    ]),
    stopsAtMarks(lines, [
      own,
      { at: 'below', values, scopes: [noRoom, ...around] },
    ]),
    stopsAtMarks(lines, [
      own,
      { at: 'below', values, scopes: [maskedNames, ...around] },
    ]),
  ].map((stops) => columnOver('size', stops))

  // Assert
  assert.deepEqual(columns, [
    ['7', '1'],
    ['7', '1'],
    ['7', '1'],
  ])
})

// Value: protects=the learner from a change between the counters of two loops that have no braces, and of two functions on one line; fails_when=braces alone, or the line alone, tell variables apart; why_new=0.2.196 hosted review; seam=none
test('the counters of two loops without braces, and the parameters of two functions on one line, are no change of each other', () => {
  // Arrange
  const loops = stopsAtMarks(
    [
      'function poll() {',
      '  for (let i = 0; i < 1; i++) /*first*/ wait(i)',
      '  for (let i = 5; i < 6; i++) /*second*/ wait(i)',
      '}',
    ],
    [
      { at: 'first', scopes: inPoll([{ i: '0' }]) },
      { at: 'second', scopes: inPoll([{ i: '5' }]) },
    ],
  )
  const unnamed: WrittenScope[] = [['Local', {}], ...AROUND]
  const functions = stopsAtMarks(
    ['rows.map((row) => /*map*/ row.id).filter((row) => /*filter*/ row > 1)'],
    [
      {
        at: 'map',
        functionName: '<anonymous>',
        values: { row: '1' },
        scopes: unnamed,
      },
      {
        at: 'map',
        functionName: '<anonymous>',
        values: { row: '2' },
        scopes: unnamed,
      },
      {
        at: 'filter',
        functionName: '<anonymous>',
        values: { row: '3' },
        scopes: unnamed,
      },
    ],
  )

  // Act
  const columns = [columnOver('i', loops), columnOver('row', functions)]

  // Assert
  assert.deepEqual(columns, [
    ['0', '5'],
    ['1', '2*', '3'],
  ])
})

// Value: protects=the learner of a run on Bun, whose scopes are recorded by name alone; fails_when=an inspected variable of a block counts as the function's own, one of the function is lost where a block begins or ends, or no value of a Bun run is ever marked; why_new=0.2.196 hosted review; seam=the scopes are named as recorded Bun runs name them
test('on Bun a change is marked for a variable of the function and inside one block, and not from block to block', () => {
  // Arrange
  const lines = [
    'function poll() {',
    '  /*start*/ let tries = 0',
    '  tries++',
    '  /*end*/ wait(tries)',
    '  for (const row of rows) {',
    '    /*in*/ let size = row.size',
    '    size++',
    '    /*still*/ wait(size)',
    '  }',
    '  for (const { size } of rows) {',
    '    /*other*/ tries += size',
    '  }',
    '  /*last*/ wait(tries)',
    '}',
  ]
  const named = (...names: string[]): WrittenScope[] =>
    names.map((name) => [name, {}, REPLAY_SCOPE_NOT_CAPTURED_TEXT])
  const ofFunction = named('Closure (poll)', 'Closure (poll)', 'Global')
  const inBlock = named(
    'Block: poll',
    'Closure (poll)',
    'Closure (poll)',
    'Global',
  )
  const limitations = [BUN_SCOPES_NOT_SAVED_LIMITATION]
  const stops = stopsAtMarks(lines, [
    { at: 'start', values: { tries: '0' }, scopes: ofFunction, limitations },
    { at: 'end', values: { tries: '1' }, scopes: ofFunction, limitations },
    { at: 'in', values: { tries: '2' }, scopes: inBlock, limitations },
    { at: 'other', values: { tries: '3' }, scopes: inBlock, limitations },
    { at: 'last', values: { tries: '4' }, scopes: ofFunction, limitations },
  ])
  const blocks = stopsAtMarks(lines, [
    { at: 'in', values: { size: '4' }, scopes: inBlock, limitations },
    { at: 'still', values: { size: '5' }, scopes: inBlock, limitations },
    { at: 'other', values: { size: '0' }, scopes: inBlock, limitations },
  ])

  // Act
  const columns = [columnOver('tries', stops), columnOver('size', blocks)]

  // Assert
  assert.deepEqual(columns, [
    ['0', '1*', '2*', '3*', '4*'],
    ['4', '5*', '0'],
  ])
})

// Value: protects=the learner of a Rust or Swift test, whose debugger lists the variables of every open block in one scope; fails_when=two blocks' variables are one because they stand in one list, or a loop loses its marks; why_new=0.2.196 hosted review; seam=none
test('in Rust and Swift a variable of one block is no change of the next block’s, and one of a loop is marked', () => {
  // Arrange
  const lines = [
    'fn poll() {',
    '    {',
    '        let i = 7;',
    '        /*first*/ wait(i);',
    '    }',
    '    for i in 1..3 {',
    '        /*second*/ wait(i);',
    '        /*third*/ rest(i);',
    '    }',
    '}',
  ]
  const locals = (i: string): WrittenScope[] => [['Locals', { i }]]
  const stopsOf = (path: string) =>
    stopsAtMarks(lines, [
      { at: 'first', path, scopes: locals('7') },
      { at: 'second', path, scopes: locals('1') },
      { at: 'third', path, scopes: locals('1') },
      { at: 'second', path, scopes: locals('2') },
    ])

  // Act
  const columns = [
    columnOver('i', stopsOf('src/poll.rs')),
    columnOver('i', stopsOf('Sources/Poll.swift')),
  ]

  // Assert
  assert.deepEqual(columns, [
    ['7', '1', '1', '2*'],
    ['7', '1', '1', '2*'],
  ])
})

// Value: protects=the learner of a Bash script, where `local` makes a new variable of a name the script has already; fails_when=the script's variable and the function's local count as one, or a local on two lines counts as two; why_new=0.2.196 hosted review; seam=none
test('in Bash a local is no change of the script’s variable of that name, and a local that changes is marked', () => {
  // Arrange
  const lines = [
    'poll() {',
    '  /*global*/ echo "$tries"',
    '  local tries=1',
    '  if true; then',
    '    /*local*/ tries=2',
    '  fi',
    '  /*later*/ echo "$tries"',
    '}',
  ]
  const shell: WrittenScope[] = [
    ['Arguments', { '$#': '"0"' }],
    ['Shell', { '$?': '"0"' }],
  ]
  const locals = (tries: string): WrittenScope[] => [
    ['Locals', { tries }],
    ...shell,
  ]
  const path = 'scripts/poll'
  const stops = stopsAtMarks(lines, [
    {
      at: 'global',
      path,
      scopes: [...shell, ['Globals and Callers', { tries: '"9"' }]],
    },
    { at: 'local', path, scopes: locals('"1"') },
    { at: 'later', path, scopes: locals('"2"') },
  ])

  // Act
  const column = columnOver('tries', stops)

  // Assert
  assert.deepEqual(column, ['"9"', '"1"', '"2"*'])
})

// Value: protects=the learner of a server, script, Rust, Swift or Bash replay, whose stops keep their source in an entry of its own; fails_when=the text is looked for in the stop alone, so no variable of a block is ever marked there; why_new=0.2.196 hosted review; seam=none
test('the source that a journal keeps apart from its stops tells the blocks as well', () => {
  // Arrange
  const lines = [
    'function poll() {',
    '  for (const row of rows) {',
    '    let size = row.size',
    '    /*in*/ size++',
    '    /*still*/ wait(size)',
    '  }',
    '}',
  ]
  const stops = stopsAtMarks(lines, [
    { at: 'in', values: { size: '4' }, scopes: inPoll([{ size: '4' }]) },
    { at: 'still', values: { size: '5' }, scopes: inPoll([{ size: '5' }]) },
  ])
  const withoutText = stops.map((stop) => ({
    ...stop,
    debuggerSnapshot: {
      ...stop.debuggerSnapshot,
      frames: stop.debuggerSnapshot.frames.map((frame) => ({
        ...frame,
        source: { ...frame.source!, text: '' },
      })),
    },
  }))
  const source = {
    type: 'source',
    sequence: 1,
    elapsedMs: 0,
    path: 'src/poll.ts',
    hash: 'a'.repeat(64),
    text: lines.join('\n'),
  }

  // Act
  const drafted = figureDraftOf(
    [source, ...withoutText],
    citableEventsOf(stops),
  )
  const textMissing = figureDraftOf(withoutText, citableEventsOf(stops))

  // Assert
  assert.deepEqual(drafted.figureDraft?.columns, [{ fact: 'size' }])
  assert.deepEqual(textMissing, {})
})

// Value: protects=the learner of a Chrome extension, whose page and worker can run one file: each has variables of its own; fails_when=the function's name, file and line are enough for one variable, a worker that was started again, or a page that was loaded again, keeps the variables of the one before, or a reload of the page takes the worker's away; why_new=0.2.196 hosted review; seam=none
test('a value of the page is no change of the worker’s, nor of a page or a worker that was started again, and the worker outlives a reload', () => {
  // Arrange: one shared function stops in the page twice, in the worker twice, in the same worker after the page was loaded again, in a new worker, and in the page before and after its reload. A pause of the worker carries the page's document too.
  const page = {
    context: 'page',
    targetUrl: 'chrome-extension://notes/popup.html',
    workerGeneration: 0,
    documentGeneration: 1,
  }
  const worker = {
    context: 'service-worker',
    targetUrl: 'chrome-extension://notes/worker.js',
    workerGeneration: 1,
    documentGeneration: 1,
  }
  const places = [
    page,
    page,
    worker,
    worker,
    { ...worker, documentGeneration: 2 },
    { ...worker, workerGeneration: 2 },
    page,
    { ...page, documentGeneration: 2 },
  ]
  const entries = places.flatMap((place, index) => [
    {
      type: 'pause-open',
      sequence: index * 2 + 1,
      elapsedMs: index * 20,
      pauseId: `pause-${index}`,
      ...place,
    },
    {
      type: 'capture',
      sequence: index * 2 + 2,
      elapsedMs: index * 20 + 10,
      pauseId: `pause-${index}`,
      facts: { 'value:unread': String(index + 1) },
      debuggerSnapshot: debuggerStateOf('load', []),
    },
  ])
  const captures = places.map((_, index) => index * 2 + 2)
  const citable = new Map(
    captures.map((sequence) => [
      sequence,
      {
        type: 'stop' as const,
        sourceHash: 'a'.repeat(64),
        path: 'shared.js',
        line: 2,
      },
    ]),
  )

  // Act
  const figure = figureOfSavedRecord(
    {
      id: 'unread',
      kind: 'trace-table',
      title: 'Unread notes',
      point: 'Each place counts for itself.',
      columns: [{ label: 'unread', fact: 'unread' }],
      rows: captures.map((stop) => ({ stop })),
    },
    1,
    recordedStopsOf(entries, citable),
  )

  // Assert
  assert.deepEqual(
    figure.kind === 'trace-table' &&
      figure.rows.map(({ cells: [cell] }) =>
        cell && 'text' in cell ? [cell.text, cell.isChanged ?? false] : 'gap',
      ),
    [
      ['1', false],
      ['2', true],
      ['3', false],
      ['4', true],
      ['5', true],
      ['6', false],
      ['7', false],
      ['8', false],
    ],
  )
})

// Value: protects=the learner of a library that runs as its built file, whose variables can have other names than the source on the screen; fails_when=a name the source does not hold counts as declared by no block, so two blocks' variables become one; why_new=0.2.196 hosted review; seam=none
test('a variable that the recorded source does not name is not taken for one variable in two blocks', () => {
  // Arrange: the built file names both variables `t`.
  const lines = [
    'function poll() {',
    '  if (isOpen) {',
    '    let first = 7',
    '    /*first*/ wait(first)',
    '  } else {',
    '    let second = 1',
    '    /*second*/ wait(second)',
    '  }',
    '}',
  ]
  const stops = stopsAtMarks(lines, [
    { at: 'first', scopes: inPoll([{ t: '7' }]) },
    { at: 'second', scopes: inPoll([{ t: '1' }]) },
  ])

  // Act
  const column = columnOver('t', stops)

  // Assert
  assert.deepEqual(column, ['7', '1'])
})
