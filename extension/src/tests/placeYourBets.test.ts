import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawnFigureOf } from '../replayFigures/drawnFigureOf'

import { recordedStopEntry } from './utils/recordedStopEntry'
import { figureFrom, refusalOf, shownAt } from './utils/replayFigureOf'

/** Stops of a query: the first inspects its limit, the second holds the row count as a number, a text and what a guess can never be. */
const STOPS = [
  recordedStopEntry(2, { values: { limit: '6' } }),
  recordedStopEntry(5, {
    line: 18,
    values: { theme: 'dark' },
    scopes: [
      [
        'Local',
        {
          count: '6',
          label: "'open'",
          rows: '(6) [{…}]',
          password: "'hunter2'",
        },
      ],
    ],
  }),
]
const ROWS = {
  id: 'rows',
  kind: 'place-your-bets',
  title: 'How many rows come back',
  point: 'The query asks for six rows, not for all.',
  question: 'How many rows does the query return?',
  stop: 5,
  fact: 'count',
  guesses: ['12', '0'],
}

// Value: protects=the learner who guesses first: the recorded value stands among the answers without a hint, and the reason waits until they chose; fails_when=the figure shows the reason before the guess, the recorded value stands last or first because it was added, or the answer is not the recorded one; why_new=Cycle 0209; seam=none
test('a Place Your Bets figure puts the recorded value among the guesses by size and keeps its reason for later', () => {
  // Act
  const { figure } = shownAt(ROWS, STOPS, 2)

  // Assert
  assert.deepEqual(figure, {
    kind: 'place-your-bets',
    id: 'rows',
    title: 'How many rows come back',
    question: 'How many rows does the query return?',
    fact: 'count',
    choices: ['0', '6', '12'],
    recorded: 1,
    reason: 'The query asks for six rows, not for all.',
    answer: {
      sequence: 5,
      when: '0.05 s · poll.ts:18',
      wholePlace: 'poll · src/poll.ts:18',
    },
    part: 'answer',
  })
})

// Value: protects=the learner from an answer its form gives away; fails_when=the one answer in other quotation marks, or the only one without them, is the recorded one, or the text "6" and the number 6 become one answer; why_new=Cycle 0209; seam=none
test('every guess of a text is written as the recording writes its own, and a number stays a number', () => {
  // Arrange
  const choicesFor = (fact: string, guesses: string[]) => {
    const figure = figureFrom({ ...ROWS, fact, guesses }, STOPS)
    return figure.kind === 'place-your-bets' ? figure.choices : figure
  }

  // Act and assert
  assert.deepEqual(choicesFor('label', ['"closed"', 'waiting', 'null']), [
    "'closed'",
    "'open'",
    "'waiting'",
    'null',
  ])
  // An inspection of a test writes a text without quotation marks.
  assert.deepEqual(choicesFor('theme', ['"light"', "'system'"]), [
    'dark',
    'light',
    'system',
  ])
  assert.deepEqual(choicesFor('count', ['"6"']), ['"6"', '6'])
})

// Value: protects=the learner from a question without one recorded answer; fails_when=a guess that is the recorded value, a missing value, a hidden one or an object is accepted, or the refusal repeats the value; why_new=Cycle 0209; seam=none
test('a guess that is the recorded value, and a value that cannot be guessed, are refused without repeating it', () => {
  // Act and assert
  assert.equal(
    refusalOf([{ ...ROWS, guesses: ['6', '12', '12'] }], STOPS),
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “rows” guesses[0]: is what the stop recorded. Write only the other answers; Codebook adds the recorded one.',
      '- “rows” guesses[2]: repeats guesses[1].',
    ].join('\n'),
  )
  assert.match(
    refusalOf([{ ...ROWS, fact: 'total' }], STOPS),
    /“rows” fact: stop 5 does not hold “total”\. Stop 5 holds theme, count, label, rows, password\./,
  )
  assert.match(
    refusalOf([{ ...ROWS, fact: 'rows' }], STOPS),
    /“rows” fact: “rows” is an object, a list or a function at stop 5\./,
  )
  assert.match(
    refusalOf([{ ...ROWS, fact: 'password' }], STOPS),
    /“rows” fact: “password” is hidden at stop 5\./,
  )
  assert.match(
    refusalOf([{ ...ROWS, stop: 3 }], STOPS),
    /“rows” stop: 3 is no stop of this recording\. Its stops are 2 \(src\/poll\.ts:9\), 5 \(src\/poll\.ts:18\)\./,
  )
  assert.match(
    refusalOf([{ ...ROWS, answer: '6' }], STOPS),
    /has no field “answer”; its fields are id, title, point, kind, question, stop, fact, guesses\./,
  )
})

// Value: protects=the learner's session from a question about it, and the reader from two answers that look the same; fails_when=an inspection gives the value of a place the debugger masks as an answer, the refusal repeats it, or a guess with an invisible character stands beside the recorded value; why_new=the rule of 0.2.196 that a figure shows nothing the debugger masks; seam=none
test('a value in a masked place is no answer, and a guess is compared as it is seen', () => {
  // Arrange
  const stops = [
    recordedStopEntry(5, {
      values: { 'entry.value.id': "'runtime-7'" },
      scopes: [
        [
          'Local',
          {
            entry: {
              value: '{…}',
              members: {
                key: "'session'",
                value: { value: '{…}', members: { id: "'runtime-7'" } },
              },
            },
            peer: { value: 'Socket', type: 'Socket' },
            label: "'open'",
          },
        ],
      ],
    }),
  ]
  const answerFor = (fact: string, guess: string) =>
    refusalOf([{ ...ROWS, fact, guesses: [guess] }], stops)

  // Act
  const hidden = answerFor('entry.value.id', 'runtime-8')

  // Assert
  assert.match(hidden, /“rows” fact: “entry\.value\.id” is hidden at stop 5\./)
  assert.doesNotMatch(hidden, /runtime-7/)
  assert.match(
    answerFor('peer', 'null'),
    /“rows” fact: “peer” is an object, a list or a function at stop 5\./,
  )
  assert.match(
    answerFor('label', "'op\u202Een'"),
    /“rows” guesses\[0\]: is what the stop recorded\./,
  )
})

// Value: protects=a figure about a number below zero, or a text with a hyphen; fails_when=the question cannot be saved because an earlier stop shows the value inside an object that was not opened, or that stop shows it before the guess; why_new=review of 0.2.198; seam=none
test('an answer with a hyphen is found inside an object that an earlier stop did not open', () => {
  // Arrange
  const stopsWith = (value: string) => [
    recordedStopEntry(2, {
      scopes: [['Local', { cart: `{total: ${value}}` }]],
    }),
    recordedStopEntry(5, {
      line: 18,
      scopes: [
        ['Local', { cart: { value: '{…}', members: { total: value } } }],
      ],
    }),
  ]
  const betOn = (value: string, guess: string) =>
    shownAt(
      { ...ROWS, fact: 'cart.total', guesses: [guess] },
      stopsWith(value),
      2,
    )

  // Act
  const number = betOn('-1', '4').figure
  const text = betOn("'on-hold'", 'sent').figure

  // Assert
  assert.deepEqual(number && 'choices' in number && number.choices, ['-1', '4'])
  assert.deepEqual(text && 'choices' in text && text.choices, [
    "'on-hold'",
    "'sent'",
  ])
})

// Value: protects=the chat that has to see whether its question gives the answer away and its reason fits; fails_when=the answer to the save leaves out the choices or the recorded value; why_new=Cycle 0209; seam=none
test('the answer to a save tells what a reader sees before the guess and after it', () => {
  // Act
  const { shows } = drawnFigureOf(figureFrom(ROWS, STOPS), (text) => text)

  // Assert
  assert.deepEqual(shows, [
    'before the guess: “How many rows does the query return?” 0, 6, 12',
    'after it: stop 5 recorded count = 6',
  ])
})

// Value: protects=the learner whose guess is spoiled by words that stand there before it: the title in the Learning Library, the figure's title and its question; fails_when=the chat is not told which of its words hold the recorded value, or is told so for a number that only contains it; why_new=Cycle 0213, seen natively: a title and a question with the value in them; seam=none
test('the answer to a save names the words that hold the recorded value before the guess', () => {
  // Arrange
  const tell = (record: object, title = 'Rows', question = 'What returns?') =>
    drawnFigureOf(figureFrom({ ...ROWS, ...record }, STOPS), (text) => text, {
      title,
      question,
    }).shows.slice(2)

  // Act and assert
  assert.deepEqual(tell({}, 'Reading 16 rows of page 60, 6.5 ms each'), [])
  assert.deepEqual(
    tell({ question: '6件のとき、いくつ返る？' }, 'Why the list has 6 rows'),
    [
      'the title of the explanation holds the recorded value: it stands in the Learning Library and above the question. Write another title.',
      'the question holds the recorded value: the reader sees it before the guess. Ask without it.',
    ],
  )
  assert.deepEqual(
    tell({
      fact: 'label',
      guesses: ["'closed'"],
      title: 'Why the door is open',
    }),
    [
      'the title holds the recorded value: the reader sees it before the guess. Write another one.',
    ],
  )
  assert.deepEqual(tell({}, 'Rows', 'Why do only 6 rows come back?'), [
    'the question of the explanation holds the recorded value: it stands in the Learning Library and above the guess. Write it without the value.',
  ])
})

// Value: protects=the learner whose guess is spoiled by the look of the answers: one text in quotation marks among numbers is the recorded one; fails_when=the chat is not told that the recorded value is the only one of its look, or is told so although a guess looks the same; why_new=review of 0.2.198: '120', 12, 1200; seam=none
test('the answer to a save says when the recorded value stands out from the guesses by its look', () => {
  // Arrange
  const stops = [
    recordedStopEntry(5, {
      scopes: [['Local', { amount: "'120'", state: 'undefined' }]],
    }),
  ]
  const tell = (fact: string, guesses: string[]) =>
    drawnFigureOf(
      figureFrom({ ...ROWS, fact, guesses }, stops),
      (text) => text,
    ).shows.slice(2)

  // Act and assert
  assert.deepEqual(tell('amount', ['12', '1200']), [
    'the recorded value is the only answer that is a text in quotation marks, so the reader can tell it by its look. Write guesses of its kind.',
  ])
  assert.deepEqual(tell('amount', ['"12"', '1200']), [])
  assert.deepEqual(tell('state', ["'open'"]), [
    'the recorded value is the only answer that is a word without quotation marks, so the reader can tell it by its look. Write guesses of its kind.',
  ])
  assert.deepEqual(tell('state', ["'open'", 'null']), [])
})
