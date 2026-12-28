import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawnFigureOf } from '../replayFigures/drawnFigureOf'

import {
  recordedStopEntry,
  stopsAtMarks,
  textOfFunction,
  type WrittenScope,
  type WrittenVariable,
} from './utils/recordedStopEntry'
import { figureFrom, refusalOf, shownAt } from './utils/replayFigureOf'

/** A list as a JavaScript debugger records it, with its length and its prototype beside the elements. */
const listOf = (...elements: string[]): WrittenVariable => ({
  value: `(${elements.length}) [${elements.join(', ')}]`,
  members: {
    ...Object.fromEntries(elements.map((text, index) => [String(index), text])),
    length: String(elements.length),
    '[[Prototype]]': 'Array(0)',
  },
})
/** A stop of the history after a call, with its variables. */
const after = (sequence: number, scope: Record<string, WrittenVariable>) =>
  recordedStopEntry(sequence, { scopes: [['Local', scope]] })
/** The entries of a browser history after each call: a push after a step back drops what lay ahead, and a replace changes one entry. */
const STOPS = [
  after(2, { entries: listOf("'/'"), index: '0' }),
  after(3, { entries: listOf("'/'", "'/list'", "'/list/7'"), index: '2' }),
  after(5, { entries: listOf("'/'", "'/list'", "'/list/7'"), index: '1' }),
  after(6, { entries: listOf("'/'", "'/list'", "'/new'"), index: '2' }),
  after(8, { index: '2' }),
]
const HISTORY = {
  id: 'history',
  kind: 'operation-state-chain',
  title: 'What push does after back',
  point: 'The entry ahead is gone, so forward leads nowhere.',
  fact: 'entries',
  states: [
    { stop: 2 },
    { stop: 3, operation: "push('/list'), push('/list/7')" },
    { stop: 5, operation: 'back()' },
    { stop: 6, operation: "push('/new')", note: '/list/7 is gone.' },
    { stop: 8, operation: 'closes', gap: true },
  ],
}

// Value: protects=the learner who asks what a few calls do to one thing: each state shows its recorded members, and what is new since the state before stands out; fails_when=a debugger's own entries stand among the members, an element that stayed is marked, a replaced one is not, or a state without a record shows the last one; why_new=Cycle 0209; seam=none
test('a 動作イメージ figure shows the members of a list after each operation and marks those that are new', () => {
  // Act
  const { figure, state } = shownAt(HISTORY, STOPS, 6)

  // Assert
  assert.equal(figure.kind, 'operation-state-chain')
  if (figure.kind !== 'operation-state-chain') return
  assert.deepEqual(
    figure.states.map(({ sequence, operation, members, cell }) => ({
      sequence,
      operation,
      shown:
        members?.map(({ name, text, isNew }) =>
          [name, text, isNew ? 'new' : undefined].filter(Boolean).join(' '),
        ) ?? cell.text,
    })),
    [
      { sequence: 2, operation: undefined, shown: ["'/'"] },
      {
        sequence: 3,
        operation: "push('/list'), push('/list/7')",
        shown: ["'/'", "'/list' new", "'/list/7' new"],
      },
      {
        sequence: 5,
        operation: 'back()',
        shown: ["'/'", "'/list'", "'/list/7'"],
      },
      {
        sequence: 6,
        operation: "push('/new')",
        shown: ["'/'", "'/list'", "'/new' new"],
      },
      {
        sequence: 8,
        operation: 'closes',
        shown: 'Not recorded at this moment',
      },
    ],
  )
  assert.equal(state.now, 'At state 4 of 5')
})

// Value: protects=the learner from a list that looks complete and is not, and from a hidden member; fails_when=a list the debugger could not read to its end shows its first members as all of them, a credential inside an object is shown, a text or a number is taken apart, or an object's fields lose their names; why_new=Cycle 0209; seam=none
test('an object shows its fields by name, a hidden one masked; a list that is not recorded whole and a plain value stand as one', () => {
  // Arrange
  const stops = [
    after(2, {
      cart: {
        value: '{items: 1, password: "hunter2"}',
        members: { items: '1', password: '"hunter2"' },
      },
      long: {
        ...(listOf('1', '2') as object),
        value: '(900) [1, 2, …]',
        unavailable: 'Historical variable count limit reached.',
      },
      name: { value: "'ada'", members: { length: '3' } },
      many: listOf(...Array.from({ length: 15 }, (_, index) => String(index))),
      // The mask must see the whole member: cut at 40 characters, the secret would lose its end and stay.
      typed: listOf(`'${'x'.repeat(34)}maple-word'`),
      unread: listOf("'a'", '[value not shown: longer than 4,096 characters]'),
    }),
    after(4, {
      cart: {
        value: '{items: 2, password: "hunter2"}',
        members: { items: '2', password: '"hunter2"' },
      },
      long: '(901) [1, 2, …]',
      name: "'bob'",
      many: listOf(),
      typed: listOf(),
      unread: listOf("'a'"),
    }),
  ]
  const showsFor = (fact: string) =>
    drawnFigureOf(
      figureFrom(
        {
          ...HISTORY,
          fact,
          states: [{ stop: 2 }, { stop: 4, operation: 'changes()' }],
        },
        stops,
      ),
      (text) => text.replaceAll('maple-word', '[masked]'),
    ).shows

  // Act and assert
  assert.deepEqual(showsFor('cart'), [
    'stop 2: cart = items: 1 | password: [masked]',
    'stop 4 after changes(): cart = items: 2 (new) | password: [masked]; not compared with the state before: password',
  ])
  assert.deepEqual(showsFor('long'), [
    'stop 2: long = (900) [1, 2, …]',
    'stop 4 after changes(): long = (901) [1, 2, …]',
  ])
  assert.deepEqual(showsFor('name'), [
    "stop 2: name = 'ada'",
    "stop 4 after changes(): name = 'bob'",
  ])
  assert.deepEqual(showsFor('many'), [
    'stop 2: many = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 and 3 more',
    'stop 4 after changes(): many = empty',
  ])
  assert.equal(showsFor('typed')[0], `stop 2: typed = '${'x'.repeat(34)}…`)
  // One element was too long to record, so the list stands as the debugger wrote it.
  assert.equal(
    showsFor('unread')[0],
    "stop 2: unread = (2) ['a', [value not shown: longer than 4,096 characters]]",
  )
})

// Value: protects=the learner from “this call changed nothing” where nobody compared, and from “new” between two lists that only share a name; fails_when=the list of another block is compared with this one's, or a state without a comparison looks like one without a change; why_new=the rule of 0.2.196 that a comparison stands only between two readings of one variable; seam=none
test('a member is new only where both states are one variable, and a state that was not compared says so', () => {
  // Arrange: a list of the function itself, and one of the loop's body, seen again behind it.
  const lines = [
    'function fill(shelf) {',
    '  /*start*/ for (const book of shelf.incoming) {',
    '    const read = []',
    '    /*inside*/ shelf.books.push(book)',
    '  }',
    '  const read = shelf.books',
    '  /*end*/ return read',
    '}',
  ]
  const holding = (
    books: string[],
    block?: string[],
  ): Pick<
    Parameters<typeof stopsAtMarks>[1][number],
    'functionName' | 'scopes'
  > => ({
    functionName: 'fill',
    scopes: [
      ...(block
        ? [['Block: fill', { read: listOf(...block) }] as WrittenScope]
        : []),
      ['Local: fill', { books: listOf(...books) }],
    ],
  })
  const stops = stopsAtMarks(lines, [
    { at: 'start', ...holding([]) },
    { at: 'inside', ...holding(["'a'"], []) },
    { at: 'end', ...holding(["'a'", "'b'"]) },
  ])
  const anonymous = [2, 3].map((sequence) =>
    recordedStopEntry(sequence, {
      functionName: '<anonymous>',
      line: sequence,
      scopes: [['Local', { books: listOf("'a'", `'${sequence}'`) }]],
    }),
  )
  const recordOf = (states: object[]) => ({ ...HISTORY, fact: 'books', states })
  const showsOf = (
    states: object[],
    recorded: Parameters<typeof figureFrom>[1],
  ) =>
    drawnFigureOf(figureFrom(recordOf(states), recorded), (text) => text).shows

  // Act and assert
  assert.deepEqual(
    showsOf(
      [
        { stop: 2 },
        { stop: 3, operation: 'push(a)' },
        { stop: 4, operation: 'push(b)' },
      ],
      stops,
    ),
    [
      'stop 2: books = empty',
      "stop 3 after push(a): books = 'a' (new)",
      "stop 4 after push(b): books = 'a' | 'b' (new)",
    ],
  )
  // Two functions without a name cannot be told apart, and a gap is no state to compare with.
  assert.deepEqual(
    showsOf([{ stop: 2 }, { stop: 3, operation: 'push(3)' }], anonymous),
    [
      "stop 2: books = 'a' | '2'",
      "stop 3 after push(3): books = 'a' | '3'; not compared with the state before",
    ],
  )
  const { figure } = shownAt(
    {
      ...HISTORY,
      states: [
        { stop: 2 },
        { stop: 8, operation: 'closes', gap: true },
        { stop: 9, operation: 'opens' },
      ],
    },
    [...STOPS, after(9, { entries: listOf("'/'") })],
    9,
  )
  assert.deepEqual(
    figure.kind === 'operation-state-chain' &&
      figure.states.map(({ notCompared }) => notCompared),
    [undefined, undefined, 'Not compared with the state before.'],
  )
})

// Value: protects=the learner whose run inspected the parts of an object that was not recorded whole: what is known of a part is told, and only of that; fails_when=a part both stops read stands without a comparison, a part one stop does not hold reads as unchanged, or two lines of functions without a name are compared; why_new=seen natively in Devin Desktop: `state` of a form, whose `message` both stops had inspected; seam=none
test('a member both stops read by itself is compared although the object was not recorded whole, and the others are named', () => {
  // Arrange: a form's state; only the last stop holds all of it.
  const cut = {
    value: '{message: "", …}',
    unavailable: 'Historical variable count limit reached.',
  }
  const sourceText = textOfFunction('Form')
  const submitted = (sequence: number, functionName: string) => [
    recordedStopEntry(sequence, {
      functionName,
      sourceText,
      values: { 'state.message': '""', 'state.tries': '1' },
      scopes: [['Local: Form', { state: { ...cut, members: {} } }]],
    }),
    recordedStopEntry(sequence + 2, {
      functionName,
      sourceText,
      line: 12,
      values: { 'state.message': '"The form fails."', 'state.tries': '1' },
      scopes: [
        [
          'Local: Form',
          {
            state: {
              value: '{…}',
              members: {
                message: "'The form fails.'",
                tries: '1',
                errors: '{…}',
              },
            },
          },
        ],
      ],
    }),
  ]
  const lastOf = (functionName: string) =>
    drawnFigureOf(
      figureFrom(
        {
          ...HISTORY,
          fact: 'state',
          states: [{ stop: 2 }, { stop: 4, operation: 'createBooking()' }],
        },
        submitted(2, functionName),
      ),
      (text) => text,
    ).shows[1]

  // Act and assert
  assert.equal(
    lastOf('Form'),
    "stop 4 after createBooking(): state = message: 'The form fails.' (new) | tries: 1 | errors: {…}; not compared with the state before: errors",
  )
  assert.equal(
    lastOf('<anonymous>'),
    "stop 4 after createBooking(): state = message: 'The form fails.' | tries: 1 | errors: {…}; not compared with the state before",
  )
})

// Value: protects=the learner's session and header names inside a list of members; fails_when=a member shows what the debugger masks, the content of a masked object is opened, or a hidden value is told to have changed; why_new=the rule of 0.2.196 that a figure shows nothing the debugger masks; seam=none
test('a masked member stays masked and is never told to have changed, and a masked object is not opened', () => {
  // Arrange
  const signIn = (sequence: number, id: string) =>
    recordedStopEntry(sequence, {
      values: { 'entry.value': `{ id: ${id} }` },
      scopes: [
        [
          'Local',
          {
            entry: {
              value: '{…}',
              members: {
                key: "'session'",
                value: { value: '{…}', members: { id } },
                tries: String(sequence),
              },
            },
          },
        ],
      ],
    })
  const showsFor = (fact: string) =>
    drawnFigureOf(
      figureFrom(
        {
          ...HISTORY,
          fact,
          states: [{ stop: 2 }, { stop: 4, operation: 'signIn()' }],
        },
        [signIn(2, "'runtime-1'"), signIn(4, "'runtime-2'")],
      ),
      (text) => text,
    ).shows

  // Act and assert
  assert.deepEqual(showsFor('entry'), [
    "stop 2: entry = key: 'session' | value: [masked] | tries: 2",
    "stop 4 after signIn(): entry = key: 'session' | value: [masked] | tries: 4 (new); not compared with the state before: value",
  ])
  assert.deepEqual(showsFor('entry.value'), [
    'stop 2: entry.value = [masked]',
    'stop 4 after signIn(): entry.value = [masked]',
  ])
})

// Value: protects=the learner who asks what a call does to a Map or a Set: they see its entries, and the one that changed; fails_when=only the size stands there, an entry with another value reads as unchanged, or a Set names its elements by their place; why_new=review of 0.2.198: `size: 1` before and after set('tea', 2); seam=none
test('a Map shows its entries by their keys and a Set its elements, and what a call put there is marked', () => {
  // Arrange: what a JavaScript debugger lists inside a Map and a Set.
  const collectionOf = (
    value: string,
    ...entries: Record<string, WrittenVariable>[]
  ): WrittenVariable => ({
    value,
    members: {
      size: String(entries.length),
      '[[Entries]]': {
        value: `Array(${entries.length})`,
        members: Object.fromEntries(
          entries.map((members, place) => [
            String(place),
            { value: '{…}', members },
          ]),
        ),
      },
      '[[Prototype]]': {
        value: 'Map',
        unavailable: 'Engine internals are not recorded.',
      },
    },
  })
  const stops = [
    after(2, {
      cart: collectionOf("Map(1) {'tea' => 1}", { key: "'tea'", value: '1' }),
      seen: collectionOf(
        "Set(2) {'a', 'b'}",
        { value: "'a'" },
        { value: "'b'" },
      ),
    }),
    after(4, {
      cart: collectionOf(
        "Map(2) {'tea' => 2, 'milk' => 1}",
        { key: "'tea'", value: '2' },
        { key: "'milk'", value: '1' },
      ),
      seen: collectionOf(
        "Set(2) {'b', 'c'}",
        { value: "'b'" },
        { value: "'c'" },
      ),
    }),
    after(6, {
      cart: collectionOf(
        "Map(2) {'tea' => 2, 'milk' => 1}",
        { key: "'tea'", value: '2' },
        { key: "'milk'", value: '1' },
      ),
      seen: collectionOf('Set(0) {size: 0}'),
    }),
  ]
  const showsFor = (fact: string) =>
    drawnFigureOf(
      figureFrom(
        {
          ...HISTORY,
          fact,
          states: [
            { stop: 2 },
            { stop: 4, operation: 'changes()' },
            { stop: 6, operation: 'reads()' },
          ],
        },
        stops,
      ),
      (text) => text,
    ).shows

  // Act and assert
  assert.deepEqual(showsFor('cart'), [
    "stop 2: cart = 'tea': 1",
    "stop 4 after changes(): cart = 'tea': 2 (new) | 'milk': 1 (new)",
    "stop 6 after reads(): cart = 'tea': 2 | 'milk': 1",
  ])
  assert.deepEqual(showsFor('seen'), [
    "stop 2: seen = 'a' | 'b'",
    "stop 4 after changes(): seen = 'b' | 'c' (new)",
    'stop 6 after reads(): seen = empty',
  ])
})

// Value: protects=the learner from “this call changed nothing” where a preview hides the change, or nobody can tell; fails_when=an amount that changed two levels down stands unmarked, a function or an object that was not opened reads as unchanged without a word, or one whose recorded members are all the same is called not compared; why_new=review of 0.2.198: `items: (1) [{…}]` before and after the amount changed; seam=none
test('a member that reads alike is compared by what is inside it, and one the recording cannot tell is named', () => {
  // Arrange
  const cartOf = (amount: string, note: string): WrittenVariable => ({
    value: '{items: Array(1), owner: {…}, …}',
    members: {
      items: {
        value: '(1) [{…}]',
        members: {
          0: { value: '{…}', members: { name: "'tea'", amount } },
          length: '1',
        },
      },
      owner: { value: '{…}', members: { name: "'ada'", address: '{}' } },
      note: {
        value: '{…}',
        unavailable: `Historical variable depth limit reached.${note}`,
      },
      add: {
        value: 'ƒ add()',
        type: 'Function',
        unavailable: 'Engine internals are not recorded.',
      },
    },
  })
  const stops = [
    after(2, { cart: cartOf('1', '') }),
    after(4, { cart: cartOf('2', '') }),
  ]

  // Act
  const { shows } = drawnFigureOf(
    figureFrom(
      {
        ...HISTORY,
        fact: 'cart',
        states: [{ stop: 2 }, { stop: 4, operation: "add('tea')" }],
      },
      stops,
    ),
    (text) => text,
  )

  // Assert
  assert.equal(
    shows[1],
    "stop 4 after add('tea'): cart = items: (1) [{…}] (new) | owner: {…} | note: {…} | add: ƒ add(); not compared with the state before: note, add",
  )
})

// Value: protects=the learner of an object with a computed field; fails_when=the chain shows (...) for it, or does not mark that the computed value changed; why_new=final check of 0.2.197; seam=none
test('a computed field of an object stands with the value it gave', () => {
  // Arrange
  const cartOf = (total: string): WrittenVariable => ({
    value: '{lines: Array(1), …}',
    members: {
      paid: 'false',
      total: { value: '(...)', type: 'function', members: { total } },
    },
  })

  // Act
  const { shows } = drawnFigureOf(
    figureFrom(
      {
        ...HISTORY,
        fact: 'cart',
        states: [{ stop: 2 }, { stop: 4, operation: "add('tea')" }],
      },
      [after(2, { cart: cartOf('3') }), after(4, { cart: cartOf('6') })],
    ),
    (text) => text,
  )

  // Assert
  assert.deepEqual(shows, [
    'stop 2: cart = paid: false | total: 3',
    "stop 4 after add('tea'): cart = paid: false | total: 6 (new)",
  ])
})

// Value: protects=the learner who reads a stock by its article numbers; fails_when=an object whose names are numbers stands as a list without them, or a name of a thousand characters fills the pane; why_new=review of 0.2.198: `{42: 5, 7: 1}` read `1 | 5`; seam=none
test('an object with numbers as names keeps them, and a long name stands by its start', () => {
  // Arrange
  const stops = [
    after(2, {
      stock: { value: '{7: 1, 42: 5}', members: { 7: '1', 42: '5' } },
      index: {
        value: '{…}',
        members: { [`page-${'x'.repeat(1_000)}`]: '1' },
      },
    }),
    after(4, {
      stock: { value: '{7: 1, 42: 4}', members: { 7: '1', 42: '4' } },
      index: {
        value: '{…}',
        members: { [`page-${'x'.repeat(1_000)}`]: '1' },
      },
    }),
  ]
  const record = (fact: string) => ({
    ...HISTORY,
    fact,
    states: [{ stop: 2 }, { stop: 4, operation: 'sell(42)' }],
  })

  // Act
  const { shows } = drawnFigureOf(
    figureFrom(record('stock'), stops),
    (text) => text,
  )
  const { figure } = shownAt(record('index'), stops, 4)

  // Assert
  assert.deepEqual(shows, [
    'stop 2: stock = 7: 1 | 42: 5',
    'stop 4 after sell(42): stock = 7: 1 | 42: 4 (new)',
  ])
  assert.equal(
    figure.kind === 'operation-state-chain' &&
      figure.states[0]?.members?.[0]?.name,
    `page-${'x'.repeat(34)}…`,
  )
})

// Value: protects=the learner from a chain that skips what happened; fails_when=a state without an operation before it, an operation before the first state, states out of order or a chain of gaps is accepted; why_new=Cycle 0209; seam=none
test('a chain that does not go state, operation, state is refused with what is missing', () => {
  // Arrange
  const answerFor = (states: object[]) =>
    refusalOf([{ ...HISTORY, states }], STOPS)

  // Act and assert
  assert.equal(refusalOf([HISTORY], STOPS), 'saved')
  assert.equal(
    answerFor([
      { stop: 5, operation: 'back()' },
      { stop: 3 },
      { stop: 8, operation: 'closes', gap: true },
    ]),
    [
      '3 places in the figures (explainers) must be corrected:',
      '- “history” states[1].stop: stop 3 comes before stop 5 in the recording. Write the states in the order of the recording.',
      '- “history” states[0].operation: stands before the first state. Take it out, or cite a stop before it first.',
      '- “history” states[1].operation: is missing. Write what ran between the state before and this one.',
    ].join('\n'),
  )
  assert.match(
    answerFor([{ stop: 2 }, { stop: 8, operation: 'closes', gap: true }]),
    /“history” states: at least two states need a recorded value\./,
  )
})
