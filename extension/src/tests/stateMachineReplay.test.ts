import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawnFigureOf } from '../replayFigures/drawnFigureOf'

import {
  recordedStopEntry,
  stopsAtMarks,
  type WrittenScope,
} from './utils/recordedStopEntry'
import { figureFrom, refusalOf, shownAt } from './utils/replayFigureOf'

/** A connection that opens, drops and opens again; the inspection and the debugger write its state in different quotation marks, and stop 6 does not hold it. */
const STOPS = [
  recordedStopEntry(2, { values: { status: '"connecting"' } }),
  recordedStopEntry(4, { scopes: [['Local', { status: "'open'" }]] }),
  recordedStopEntry(6, {}),
  recordedStopEntry(7, { values: { status: '"open"' } }),
  recordedStopEntry(9, { values: { status: '"connecting"' } }),
  recordedStopEntry(11, { values: { status: '"open"' } }),
]
const CONNECTION = {
  id: 'connection',
  kind: 'state-machine-replay',
  title: 'What state the connection is in',
  point: 'A dropped connection dials again before it opens.',
  fact: 'status',
  events: [
    { stop: 2, label: 'dials' },
    { stop: 4, label: 'server answers' },
    { stop: 6, label: 'waits', gap: true },
    { stop: 7, label: 'message arrives' },
    { stop: 9, label: 'network drops' },
    { stop: 11, label: 'server answers again' },
  ],
}

// Value: protects=the learner who asks what state a thing is in and what moved it on; fails_when=one state is drawn twice because two records write it differently, an arrow leads over a stop that does not hold the state, or a change is told the wrong way round; why_new=Cycle 0209; seam=none
test('a State Machine Replay draws each recorded state once and an arrow only between neighbouring stops that hold it', () => {
  // Act
  const { figure } = shownAt(CONNECTION, STOPS, 4)

  // Assert
  assert.equal(figure.kind, 'state-machine-replay')
  if (figure.kind !== 'state-machine-replay') return
  // Each state stands as the recording wrote it first.
  assert.deepEqual(figure.states, [
    { label: '"connecting"' },
    { label: "'open'" },
  ])
  assert.deepEqual(
    figure.events.map(({ sequence, label, state, change }) => [
      sequence,
      label,
      state,
      change,
    ]),
    [
      [2, 'dials', 0, 'is "connecting"'],
      [4, 'server answers', 1, `"connecting" → 'open'`],
      [6, 'waits', undefined, 'Not recorded at this moment'],
      [7, 'message arrives', 1, "is 'open'"],
      [9, 'network drops', 0, `'open' → "connecting"`],
      [11, 'server answers again', 1, `"connecting" → 'open'`],
    ],
  )
  // The two ways from connecting to open are one arrow, which lights up at each of them.
  assert.deepEqual(figure.moves, [
    { from: 0, to: 1, events: [1, 5] },
    { from: 1, to: 0, events: [4] },
  ])
})

// Value: protects=the learner who plays the replay beside the figure; fails_when=an event stays lit after the playhead left it, or the line above names rows or steps; why_new=Cycle 0209, "No second clock"; seam=none
test('the event of the shown stop is lit and named, and between two stops none is', () => {
  // Act
  const atDrop = shownAt(CONNECTION, STOPS, 9).state
  const between = shownAt(CONNECTION, STOPS, 10).state

  // Assert
  assert.deepEqual(atDrop, {
    current: [4],
    reached: 5,
    now: 'At event 5 of 6',
    previous: 7,
    next: 11,
    selected: 9,
  })
  assert.deepEqual(between.current, [])
  assert.equal(between.now, 'Not recorded at this moment · after event 5')
})

// Value: protects=the learner from a machine that is none and from states nobody can tell apart; fails_when=no value, one value, nine values, a hidden value, a long one or the preview of an object is drawn as a state, or the refusal does not say what to write instead; why_new=Cycle 0209; seam=none
test('a variable with one value or too many, and a value that hides what it is, are refused as states', () => {
  // Arrange
  const stops = Array.from({ length: 9 }, (_, index) =>
    recordedStopEntry(index + 1, {
      values: {
        same: '"idle"',
        count: String(index),
        shopper: 'Cart {n: 2}',
        items: '(2) [1, 2]',
        words: '(3)',
        story: `"${'x'.repeat(1_100)}"`,
      },
      scopes: [['Local', { password: "'hunter2'" }]],
    }),
  )
  const answerFor = (
    fact: string,
    count: number,
    event: Record<string, unknown> = {},
  ) =>
    refusalOf(
      [
        {
          ...CONNECTION,
          fact,
          events: stops
            .slice(0, count)
            .map(({ sequence }) => ({ stop: sequence, label: 'on', ...event })),
        },
      ],
      stops,
    )

  // Act and assert
  assert.equal(
    answerFor('same', 3),
    '1 place in the figures (explainers) must be corrected:\n- “connection” fact: “same” has one value at these stops, so no change of state is recorded. Cite a stop with another one, or say it in a sentence.',
  )
  assert.equal(
    answerFor('count', 9),
    '1 place in the figures (explainers) must be corrected:\n- “connection” fact: “count” has 9 different values at these stops; at most 8 states fit. Choose a variable with few values, or a Trace Table.',
  )
  assert.equal(
    answerFor('nowhere', 2, { gap: true }),
    '1 place in the figures (explainers) must be corrected:\n- “connection” fact: “nowhere” is a gap at every stop. Take another variable.',
  )
  assert.match(
    answerFor('shopper', 2),
    /^2 places .*\n- “connection” events\[0\]: “shopper” is an object, a list or a function at stop 1\. Name a field inside it or another value, or leave this stop out\.\n/,
  )
  assert.match(answerFor('items', 2), /“items” is an object, a list or a/)
  // An array of Bash reads as the number of its elements.
  assert.match(answerFor('words', 2), /“words” is an object, a list or a/)
  assert.match(answerFor('password', 2), /“password” is hidden at stop 1\./)
  assert.match(
    answerFor('story', 2),
    /“story” has 1102 characters, more than the 1000 a state may have, at stop 1\./,
  )
})

// Value: protects=the learner from a change nobody recorded, where one stop was inspected and the next one only holds the variable; fails_when=the text `open` and the variable `'open'` are two states, or the number 1 and the text "1" are one although the debugger shows both; why_new=Cycle 0209; seam=none
test('one state is recognized in whichever record a stop holds it', () => {
  // Arrange: an inspection of a test writes a text without quotation marks, and stop 4 has both records.
  const stops = [
    recordedStopEntry(2, { values: { code: 'open' } }),
    recordedStopEntry(4, {
      values: { code: 'open' },
      scopes: [['Local', { code: "'open'" }]],
    }),
    recordedStopEntry(6, { scopes: [['Local', { code: "'open'" }]] }),
    recordedStopEntry(8, { scopes: [['Local', { code: "'1'" }]] }),
    recordedStopEntry(9, { scopes: [['Local', { code: '1' }]] }),
  ]

  // Act
  const { shows } = drawnFigureOf(
    figureFrom(
      {
        ...CONNECTION,
        fact: 'code',
        events: [
          { stop: 2, label: 'starts' },
          { stop: 4, label: 'waits' },
          { stop: 6, label: 'waits on' },
          { stop: 8, label: 'is a text' },
          { stop: 9, label: 'is a number' },
        ],
      },
      stops,
    ),
    (text) => text,
  )

  // Assert
  assert.deepEqual(shows, [
    'stop 2 (starts): code is open',
    'stop 4 (waits): code stays open',
    'stop 6 (waits on): code stays open',
    "stop 8 (is a text): code open → '1'",
    "stop 9 (is a number): code '1' → 1",
  ])
})

// Value: protects=the learner from a machine whose arrow leads from the state of one thing to that of another; fails_when=one name is enough for one variable: the `status` of two blocks, of two functions, or on both sides of a gap; why_new=the rule of 0.2.196 that a change stands only between two readings of one variable; seam=none
test('a state of another variable of that name is refused, and one variable is followed through the lines of its function', () => {
  // Arrange: two loops with a `status` of their own, and one that the function itself holds.
  const lines = [
    'function connect(sockets) {',
    "  let phase = 'new'",
    '  for (const socket of sockets) {',
    '    const status = socket.dial()',
    '    /*first*/ phase = status',
    '  }',
    '  for (const socket of sockets) {',
    '    const status = socket.close()',
    '    /*second*/ phase = status',
    '  }',
    '  /*end*/ return phase',
    '}',
  ]
  const inBlock = (status: string, phase: string) => ({
    functionName: 'connect',
    scopes: [
      ['Block: connect', { status }],
      ['Local: connect', { phase }],
    ] satisfies WrittenScope[],
  })
  const stops = stopsAtMarks(lines, [
    { at: 'first', ...inBlock("'open'", "'new'") },
    { at: 'second', ...inBlock("'closed'", "'open'") },
    {
      at: 'end',
      functionName: 'connect',
      scopes: [['Local: connect', { phase: "'closed'" }]],
    },
  ])
  const machineOf = (fact: string, cited: readonly object[]) => ({
    ...CONNECTION,
    fact,
    events: cited.map((event) => ({ label: 'goes on', ...event })),
  })
  const elsewhere = [
    ...stops,
    recordedStopEntry(9, {
      functionName: 'retry',
      scopes: [['Local: retry', { phase: "'waiting'" }]],
    }),
  ]

  // Act and assert
  assert.deepEqual(
    drawnFigureOf(
      figureFrom(
        machineOf('phase', [{ stop: 2 }, { stop: 3 }, { stop: 4 }]),
        stops,
      ),
      (text) => text,
    ).shows,
    [
      "stop 2 (goes on): phase is 'new'",
      "stop 3 (goes on): phase 'new' → 'open'",
      "stop 4 (goes on): phase 'open' → 'closed'",
    ],
  )
  assert.equal(
    refusalOf([machineOf('status', [{ stop: 2 }, { stop: 3 }])], stops),
    '1 place in the figures (explainers) must be corrected:\n- “connection” events[1]: “status” at stop 3 is not shown to be the variable that stop 2 read; it can be another one of that name, as in another function, block, page or worker. Cite stops that read one variable, or take a Trace Table.',
  )
  // A gap between them hides nothing: the stops around it are compared.
  assert.match(
    refusalOf(
      [machineOf('status', [{ stop: 2 }, { stop: 4, gap: true }, { stop: 9 }])],
      [
        ...stops,
        recordedStopEntry(9, {
          functionName: 'retry',
          scopes: [['Local: retry', { status: "'waiting'" }]],
        }),
      ],
    ),
    /events\[2\]: “status” at stop 9 is not shown to be the variable that stop 2 read;/,
  )
  assert.match(
    refusalOf([machineOf('phase', [{ stop: 4 }, { stop: 9 }])], elsewhere),
    /events\[1\]: “phase” at stop 9 is not shown to be the variable that stop 4 read;/,
  )
})

// Value: protects=the learner's session from a drawing of its states; fails_when=an inspection shows what stands in a place the debugger masks, an object the debugger names by its class alone becomes a state, or the refusal repeats the value; why_new=the rule of 0.2.196 that a figure shows nothing the debugger masks; seam=none
test('a value in a masked place, and an object that reads as its class alone, are no states', () => {
  // Arrange
  const stops = [2, 4].map((sequence) =>
    recordedStopEntry(sequence, {
      values: { 'entry.value.phase': `'signed-in-${sequence}'` },
      scopes: [
        [
          'Local',
          {
            entry: {
              value: '{…}',
              members: {
                key: "'session'",
                value: {
                  value: '{…}',
                  members: { phase: `'signed-in-${sequence}'` },
                },
              },
            },
            peer:
              sequence === 2
                ? { value: 'undefined', type: 'undefined' }
                : { value: 'Socket', type: 'Socket' },
          },
        ],
      ],
    }),
  )
  const answerFor = (fact: string) =>
    refusalOf(
      [
        {
          ...CONNECTION,
          fact,
          events: [
            { stop: 2, label: 'starts' },
            { stop: 4, label: 'goes on' },
          ],
        },
      ],
      stops,
    )

  // Act
  const hidden = answerFor('entry.value.phase')
  const unopened = answerFor('peer')

  // Assert
  assert.match(
    hidden,
    /events\[0\]: “entry\.value\.phase” is hidden at stop 2\./,
  )
  assert.doesNotMatch(hidden, /signed-in/)
  assert.equal(
    unopened,
    '1 place in the figures (explainers) must be corrected:\n- “connection” events[1]: “peer” is an object, a list or a function at stop 4. Name a field inside it or another value, or leave this stop out.',
  )
})

// Value: protects=the learner whose state holds an emoji where its label is cut; fails_when=the label ends with half of it, which reads as an unknown character; why_new=review of 0.2.198; seam=none
test('the label of a long state never ends inside an emoji', () => {
  // Arrange
  const sentence = (end: string) =>
    `'abcdefghij😀 ${'y'.repeat(40)} one ${end}'`
  const stops = [
    recordedStopEntry(2, { values: { status: sentence('two') } }),
    recordedStopEntry(4, { values: { status: sentence('six') } }),
  ]

  // Act
  const { figure } = shownAt(
    {
      ...CONNECTION,
      events: [
        { stop: 2, label: 'starts' },
        { stop: 4, label: 'goes on' },
      ],
    },
    stops,
    4,
  )

  // Assert
  assert.deepEqual(
    figure.kind === 'state-machine-replay' &&
      figure.states.map(({ label }) => label),
    ["'abcdefghij…one two'", "'abcdefghij…one six'"],
  )
})

// Value: protects=the learner whose form keeps a whole sentence in its state, which starts empty: they see each state, can tell two that begin alike, and read the one they stand at whole; fails_when=the sentence is refused, two sentences become one state because their labels are cut alike, an empty text leaves a box without words, or the answer to the chat shows half of a typed secret; why_new=seen natively in Devin Desktop: `state.message` of an invoice form, 43 characters, was refused; seam=none
test('a state can be a sentence: its box shows a label, its stop the whole, and two that begin alike stay two states', () => {
  // Arrange
  const amount =
    "'Missing Fields. Failed to Create Invoice. Please enter an amount greater than $0.'"
  const customer =
    "'Missing Fields. Failed to Create Invoice. Please select a customer.'"
  const stops = [
    recordedStopEntry(2, { scopes: [['Local', { message: "''" }]] }),
    recordedStopEntry(4, { scopes: [['Local', { message: amount }]] }),
    recordedStopEntry(6, { scopes: [['Local', { message: customer }]] }),
    recordedStopEntry(8, { scopes: [['Local', { message: amount }]] }),
  ]
  const record = {
    ...CONNECTION,
    fact: 'message',
    events: [2, 4, 6, 8].map((stop) => ({ stop, label: 'Create Invoice' })),
  }

  // Act
  const { figure } = shownAt(record, stops, 4)
  const { shows } = drawnFigureOf(figureFrom(record, stops), (text) =>
    text.replaceAll('greater than $0', '[masked]'),
  )

  // Assert
  assert.ok(figure.kind === 'state-machine-replay')
  assert.deepEqual(figure.states, [
    { label: "''" },
    { label: "'Missing Fie…Please enter an amount gre…", whole: amount },
    { label: "'Missing Fie…Please select a customer.'", whole: customer },
  ])
  assert.deepEqual(
    figure.events.map(({ state, change }) => [state, change]),
    [
      [0, "is ''"],
      [1, "'' → 'Missing Fie…Please enter an amount gre…"],
      [
        2,
        "'Missing Fie…Please enter an amount gre… → 'Missing Fie…Please select a customer.'",
      ],
      [
        1,
        "'Missing Fie…Please select a customer.' → 'Missing Fie…Please enter an amount gre…",
      ],
    ],
  )
  assert.equal(
    shows[1],
    "stop 4 (Create Invoice): message '' → 'Missing Fields. Failed to Create Invoice. Please enter an amount [masked].'",
  )
})

// Value: protects=the chat that has to see whether its sentence fits the recorded states; fails_when=the answer leaves out an event or its change; why_new=Cycle 0209; seam=none
test('the answer to a save tells each event with the state it left and the one it reached', () => {
  // Act
  const { shows } = drawnFigureOf(figureFrom(CONNECTION, STOPS), (text) => text)
  const { shows: masked } = drawnFigureOf(
    figureFrom(CONNECTION, STOPS),
    (text) => text.replaceAll('open', '[masked]'),
  )

  // Assert
  assert.deepEqual(shows.slice(0, 3), [
    'stop 2 (dials): status is "connecting"',
    `stop 4 (server answers): status "connecting" → 'open'`,
    'stop 6 (waits): status Not recorded at this moment',
  ])
  // A state that repeats what the learner typed as a secret is hidden there.
  assert.equal(
    masked[1],
    `stop 4 (server answers): status "connecting" → '[masked]'`,
  )
})

// Value: protects=the learner from a machine that denies what the recording holds: “stays open” over a stop where it had failed; fails_when=a stop with another state between two events is left out without a word, or one that only sees the change earlier, or another variable of that name, refuses a true record; why_new=review of 0.2.198: the page adds that no state is recorded between two stops; seam=none
test('a stop with another state between two events is asked for, and one that shows nothing new is not', () => {
  // Arrange
  const loop = (sequence: number, status: string, functionName = 'poll') =>
    recordedStopEntry(sequence, {
      functionName,
      line: sequence,
      scopes: [['Local', { status }]],
    })
  const stops = [
    loop(2, "'open'"),
    loop(3, "'failed'"),
    loop(4, "'failed'"),
    loop(5, "'open'"),
    loop(6, "'closed'"),
    loop(7, "'closed'"),
    loop(8, "'lost'", 'retry'),
    loop(9, "'closed'"),
  ]
  const answerFor = (...cited: number[]) =>
    refusalOf(
      [
        {
          ...CONNECTION,
          events: cited.map((stop) => ({ stop, label: 'goes on' })),
        },
      ],
      stops,
    )

  // Act and assert
  assert.equal(
    answerFor(2, 5, 7),
    '1 place in the figures (explainers) must be corrected:\n- “connection” events[1]: between stop 2 and stop 5, “status” has another state at stop 3. Add what is left out, so that the figure does not deny it, or take a Trace Table.',
  )
  assert.match(
    answerFor(2, 7),
    /events\[1\]: between stop 2 and stop 7, “status” has another state at stops 3, 5\./,
  )
  assert.equal(answerFor(2, 3, 5, 7), 'saved')
  assert.equal(answerFor(2, 4, 5, 9), 'saved')
})

// Value: protects=the learner whose recording writes one text in two ways; fails_when=a text with an apostrophe becomes two states because the inspection and the debugger escape it differently, or a state is guessed where the recording cannot tell; why_new=review of 0.2.198, one rule for what two recorded values prove; seam=none
test('a text is one state however its quotation marks are escaped, and a value the recording cannot tell is refused', () => {
  // Arrange
  const stops = [
    recordedStopEntry(2, { values: { status: '"it\'s on"' } }),
    recordedStopEntry(4, { scopes: [['Local', { status: "'it\\'s on'" }]] }),
    recordedStopEntry(6, { scopes: [['Local', { status: "'off'" }]] }),
    recordedStopEntry(8, { scopes: [['Local', { status: "'1'" }]] }),
    recordedStopEntry(9, { values: { status: '1' } }),
  ]
  const recordOf = (...cited: number[]) => ({
    ...CONNECTION,
    events: cited.map((stop) => ({ stop, label: 'goes on' })),
  })

  // Act and assert
  assert.deepEqual(
    drawnFigureOf(figureFrom(recordOf(2, 4, 6), stops), (text) => text).shows,
    [
      'stop 2 (goes on): status is "it\'s on"',
      'stop 4 (goes on): status stays "it\'s on"',
      "stop 6 (goes on): status \"it's on\" → 'off'",
    ],
  )
  assert.match(
    refusalOf([recordOf(6, 8, 9)], stops),
    /events\[2\]: the recording does not tell whether “status” at stop 9 is a state of an earlier event or another one\. Leave this stop out\./,
  )
})
