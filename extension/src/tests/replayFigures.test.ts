import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawnFigureOf } from '../replayFigures/drawnFigureOf'
import { projectReplayFigures } from '../replayFigures/projectReplayFigures'
import { recordedStopsOf } from '../replayFigures/recordedStops'
import type { SavedFigure } from '../replayFigures/resolveExplainer'
import {
  checkedExplainers,
  figureOfSavedRecord,
  type SavedExplainers,
  type SavedRecord,
} from '../replayFigures/savedExplainers'
import { buildBashStopSnapshot } from '../utils/buildBashStopSnapshot'

import {
  citableEventsOf,
  debuggerStateOf,
  recordedStopEntry,
  textOfFunction,
  type RecordedStopEntry,
  type WrittenVariable,
} from './utils/recordedStopEntry'
import {
  figureFrom,
  NO_FIGURES,
  refusalOf,
  stopsOf,
} from './utils/replayFigureOf'

/** Three stops of one function: the first knows no `delay` yet, the third inspected `tries` and holds `delay` as a variable. */
const POLL_STOPS = [
  recordedStopEntry(3, {
    sourceText: textOfFunction('poll'),
    values: { tries: '1' },
  }),
  recordedStopEntry(5, {
    sourceText: textOfFunction('poll'),
    line: 12,
    values: { tries: '2', delay: '200' },
  }),
  recordedStopEntry(8, {
    sourceText: textOfFunction('poll'),
    line: 12,
    values: { tries: '3', delay: '400' },
    scopes: [['Local: poll', { url: { value: "'/feed'", type: 'string' } }]],
  }),
]
const RETRIES: SavedRecord = {
  id: 'retries',
  kind: 'trace-table',
  title: 'How long each try waits',
  point: 'The wait doubles until the third try ends it.',
  columns: [
    { label: 'try', fact: 'tries' },
    { label: 'wait', fact: 'delay' },
  ],
  rows: [
    { stop: 3, label: 'first failure', gaps: ['delay'] },
    { stop: 5 },
    { stop: 8, label: 'gives up' },
  ],
}

/** Draws one record from the given stops, as an opened replay does. */
const drawnFrom = (
  record: SavedRecord,
  stops: readonly RecordedStopEntry[] = POLL_STOPS,
  version = 1,
): SavedFigure => figureFrom(record, stops, version)
/** Gives the refusal of a save with the given records, or 'saved'. */
const answerOf = (
  records: readonly SavedRecord[],
  stops: readonly RecordedStopEntry[] = POLL_STOPS,
  kept = NO_FIGURES,
): string => refusalOf(records, stops, kept)
/** Lists the shown texts of a Trace Table, row by row, with `·` for a gap and `*` behind a changed value. */
const textsOf = (figure: SavedFigure): string[][] =>
  figure.kind === 'trace-table'
    ? figure.rows.map(({ cells }) =>
        cells.map((cell) =>
          'isGap' in cell ? '·' : `${cell.text}${cell.isChanged ? '*' : ''}`,
        ),
      )
    : []

// Value: protects=the learner who reads how values change over the stops of a replay; fails_when=a value comes from another place than its stop's record, a gap shows a value, or a change is marked where the texts are equal; why_new=Cycle 0199; seam=none
test('a Trace Table shows each stop’s own recorded values, its gaps and what changed since the row above', () => {
  // Act
  const figure = drawnFrom(RETRIES)

  // Assert
  assert.deepEqual(textsOf(figure), [
    ['1', '·'],
    ['2*', '200'],
    ['3*', '400*'],
  ])
  assert.equal(figure.kind, 'trace-table')
  assert.deepEqual(
    figure.kind === 'trace-table' &&
      figure.rows.map(({ moment, time, wholePlace, label }) => ({
        moment,
        time,
        wholePlace,
        label,
      })),
    [
      {
        moment: 3,
        time: '0.03 s',
        wholePlace: 'poll · src/poll.ts:9',
        label: 'first failure',
      },
      {
        moment: 5,
        time: '0.05 s',
        wholePlace: 'poll · src/poll.ts:12',
        label: undefined,
      },
      {
        moment: 8,
        time: '0.08 s',
        wholePlace: 'poll · src/poll.ts:12',
        label: 'gives up',
      },
    ],
  )
})

// Value: protects=the learner who follows one value through the code; fails_when=a step shows another fact than its own, or loses the recorded type and scope that say which value it is; why_new=Cycle 0199; seam=none
test('a carry figure shows the value of each step with its recorded type and the scope it stands in', () => {
  // Act
  const figure = drawnFrom({
    id: 'address',
    kind: 'carry',
    title: 'Where the address comes from',
    point: 'The third try still asks for the feed.',
    steps: [
      { stop: 5, fact: 'delay', label: 'Wait', note: 'In milliseconds.' },
      { stop: 8, fact: 'url', label: 'Address' },
    ],
  })

  // Assert
  assert.equal(figure.kind, 'carry')
  assert.deepEqual(figure.kind === 'carry' && figure.steps, [
    {
      stop: 5,
      moment: 5,
      time: '0.05 s',
      place: 'poll.ts:12',
      wholePlace: 'poll · src/poll.ts:12',
      label: 'Wait',
      fact: 'delay',
      note: 'In milliseconds.',
      cell: { text: '200', scope: 'inspected' },
    },
    {
      stop: 8,
      moment: 8,
      time: '0.08 s',
      place: 'poll.ts:12',
      wholePlace: 'poll · src/poll.ts:12',
      label: 'Address',
      fact: 'url',
      cell: { text: "'/feed'", type: 'string', scope: 'Local: poll' },
    },
  ])
})

// Value: protects=the learner from a number the chat made up; fails_when=a record can carry a value of its own, in a row, a column or a step; why_new=Cycle 0199, goal version 20 "Shown value … never from chat's text"; seam=none
test('a record that brings a value of its own is refused, naming the fields it may have', () => {
  // Act
  const answer = answerOf([
    {
      ...RETRIES,
      columns: [{ label: 'try', fact: 'tries', value: '7' }],
      rows: [
        { stop: 3, values: ['1'] },
        { stop: 5, value: '2' },
      ],
    },
  ])

  // Assert
  assert.equal(
    answer,
    [
      '3 places in the figures (explainers) must be corrected:',
      '- “retries” columns[0]: has no field “value”; its fields are label, fact.',
      '- “retries” rows[0]: has no field “values”; its fields are stop, label, gaps.',
      '- “retries” rows[1]: has no field “value”; its fields are stop, label, gaps.',
    ].join('\n'),
  )
})

// Value: protects=a small model that corrects its record at the second try; fails_when=a refusal stops at the first mistake, names no place, or leaves out what the stop holds; why_new=Cycle 0199; seam=none
test('one refusal names every wrong place of every record and what each stop holds, once', () => {
  // Act
  const answer = answerOf([
    {
      ...RETRIES,
      columns: [
        { label: 'try', fact: 'attempts' },
        { label: 'wait', fact: 'delay' },
      ],
      rows: [{ stop: 3 }, { stop: 5, gaps: ['delay'] }, { stop: 6 }],
    },
    { id: 'retries', kind: 'carry', title: '', steps: [] },
    { kind: 'quiz' },
  ])

  // Assert
  assert.equal(
    answer,
    [
      '10 places in the figures (explainers) must be corrected:',
      '- “retries” rows[2].stop: 6 is no stop of this recording. Its stops are 3 (src/poll.ts:9), 5 (src/poll.ts:12), 8 (src/poll.ts:12).',
      '- “retries” rows[0]: stop 3 does not hold “attempts”. Stop 3 holds tries.',
      '- “retries” rows[0]: stop 3 does not hold “delay”.',
      '- “retries” rows[1]: stop 5 does not hold “attempts”. Stop 5 holds tries, delay.',
      '- “retries” rows[1]: “delay” is recorded at stop 5, so it is no gap. Take the gap out.',
      '- “retries” title: is empty.',
      '- “retries” point: is missing.',
      '- “retries” steps: has 0 items; at least 2 are needed.',
      '- explainers[2] kind: “quiz” is no figure of a saved replay; it draws trace-table, carry, state-machine-replay, place-your-bets, scenario-switch, operation-state-chain, flow-dots.',
      '- explainers[1].id: “retries” is the id of two figures.',
    ].join('\n'),
  )
})

// Value: protects=a small model that counts stops, or writes one as a text; fails_when=the refusal reads as a count, “has 0; at least 1 are needed”, or does not say where the numbers come from; why_new=0.2.196 review; seam=none
test('what can be no stop is refused by saying what a stop number is', () => {
  // Act
  const answer = answerOf([
    {
      ...RETRIES,
      rows: [{ stop: 0 }, { stop: '5' }, { stop: 7.5 }, { stop: 1e12 }, {}],
    },
  ])

  // Assert
  const sentence =
    "is no stop number; write the sequence of a recorded stop, as the history's citableEvents list it, or in a browser run the number of the pause."
  assert.equal(
    answer,
    [
      '5 places in the figures (explainers) must be corrected:',
      `- “retries” rows[0].stop: ${sentence}`,
      `- “retries” rows[1].stop: ${sentence}`,
      `- “retries” rows[2].stop: ${sentence}`,
      `- “retries” rows[3].stop: ${sentence}`,
      '- “retries” rows[4].stop: is missing.',
    ].join('\n'),
  )
})

// Value: protects=the learner from a figure that hides what is missing, or says that something is missing which was recorded; fails_when=a gap names no column, a whole column is a gap, or a carry figure has nothing that changes; why_new=Cycle 0199; seam=none
test('a gap that belongs to no column, a column of gaps and a carry figure with one recorded value are refused', () => {
  // Act
  const table = answerOf([
    {
      ...RETRIES,
      columns: [
        { label: 'try', fact: 'tries' },
        { label: 'cause', fact: 'cause' },
      ],
      rows: [
        { stop: 3, gaps: ['cause', 'wait'] },
        { stop: 5, gaps: ['cause'] },
      ],
    },
  ])
  const carry = answerOf([
    {
      id: 'wait',
      kind: 'carry',
      title: 'The wait',
      point: 'It grows.',
      steps: [
        { stop: 3, fact: 'delay', label: 'Before', gap: true },
        { stop: 5, fact: 'delay', label: 'After' },
      ],
    },
  ])

  // Assert
  assert.equal(
    table,
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “retries” rows[0].gaps[1]: “wait” is the fact of no column; the columns have tries, cause.',
      '- “retries” columns[1].fact: “cause” is a gap in every row. Take the column out.',
    ].join('\n'),
  )
  assert.equal(
    carry,
    '1 place in the figures (explainers) must be corrected:\n- “wait” steps: at least two steps need a recorded value, so that the reader sees it change.',
  )
})

// Value: protects=the learner who takes the order of rows for the order of execution; fails_when=a record can put a later stop above an earlier one, or one stop into two rows; why_new=Cycle 0199, conditions of the outside review; seam=none
test('rows and steps in another order than the recording are refused, and so is a stop with two rows', () => {
  // Act
  const table = answerOf([
    { ...RETRIES, rows: [{ stop: 8 }, { stop: 5 }, { stop: 5 }] },
  ])
  const carry = answerOf([
    {
      id: 'wait',
      kind: 'carry',
      title: 'The wait',
      point: 'It grows.',
      steps: [
        { stop: 8, fact: 'delay', label: 'After' },
        { stop: 5, fact: 'delay', label: 'Before' },
      ],
    },
  ])

  // Assert
  assert.equal(
    table,
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “retries” rows[1].stop: stop 5 comes before stop 8 in the recording. Write the rows in the order of the recording.',
      '- “retries” rows[2].stop: stop 5 has rows[1] already; a stop has one row.',
    ].join('\n'),
  )
  assert.equal(
    carry,
    '1 place in the figures (explainers) must be corrected:\n- “wait” steps[1].stop: stop 5 comes before stop 8 in the recording. Write the steps in the order of the recording.',
  )
})

// Value: protects=the learner from the value of another variable with the same name; fails_when=a name that stands in two scopes, or twice in a Swift or Rust function, is read as one of them without a word; why_new=Cycle 0199, conditions of the outside review; seam=none
test('a name that stands for several values is refused with the names that tell them apart, and those names are read', () => {
  // Arrange
  const stops = [
    recordedStopEntry(3, {
      scopes: [
        ['Block: poll', { i: '7' }],
        ['Local: poll', { i: '1', tries: '0' }],
      ],
    }),
    recordedStopEntry(5, {
      scopes: [
        [
          'Locals',
          {
            'next @ Rules.swift:151': { value: '4', members: { x: '40' } },
            'next @ Rules.swift:154': { value: '5', members: { x: '50' } },
          },
        ],
      ],
    }),
  ]
  const record = (block: string, next: string): SavedRecord => ({
    id: 'names',
    kind: 'carry',
    title: 'Which value',
    point: 'The inner one.',
    steps: [
      { stop: 3, fact: block, label: 'JavaScript' },
      { stop: 5, fact: next, label: 'Swift' },
    ],
  })

  // Act
  const refusal = answerOf([record('i', 'next.x')], stops)
  const figure = drawnFrom(
    record('i @ Block: poll', 'next @ Rules.swift:154.x'),
    stops,
  )

  // Assert
  assert.equal(
    refusal,
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “names” steps[0]: “i” is the name of 2 values at stop 3. Name one of them: i @ Block: poll, i @ Local: poll.',
      '- “names” steps[1]: “next.x” is the name of 2 values at stop 5. Name one of them: next @ Rules.swift:151, next @ Rules.swift:154.',
    ].join('\n'),
  )
  assert.deepEqual(
    figure.kind === 'carry' &&
      figure.steps.map(({ cell }) => ('text' in cell ? cell.text : 'gap')),
    ['7', '50'],
  )
})

// Value: protects=the learner from the value of an outer variable under the name of the inner one: in the source `item.id` means the block's item; fails_when=the outer object's id is drawn because the recording holds none of the inner one, or a gap for the inner one is called recorded; or an inner variable that holds the value is no longer read; why_new=final check of 0.2.197: a carry figure showed 900 of the function's item; seam=none
test('a path whose name an inner variable hides is asked for by the name of the variable that is meant', () => {
  // Arrange
  const stops = [
    recordedStopEntry(3, {
      scopes: [
        ['Block: poll', { item: { value: '{…}', unavailable: 'Too deep.' } }],
        [
          'Local: poll',
          { item: { value: '{id: 900}', members: { id: '900' } } },
        ],
      ],
    }),
    recordedStopEntry(5, {
      scopes: [
        ['Block: poll', { item: { value: '{id: 7}', members: { id: '7' } } }],
        ['Local: poll', { item: { value: '{…}', unavailable: 'Too deep.' } }],
      ],
    }),
  ]
  const record = (fact: string, gap: boolean): SavedRecord => ({
    id: 'item',
    kind: 'carry',
    title: 'Which item',
    point: 'The inner one.',
    steps: [
      { stop: 3, fact, label: 'first', ...(gap ? { gap } : {}) },
      { stop: 5, fact: 'item.id', label: 'second' },
      { stop: 5, fact: 'item @ Block: poll.id', label: 'third' },
    ],
  })
  const askedFor =
    '1 place in the figures (explainers) must be corrected:\n- “item” steps[0]: “item.id” is the name of 2 values at stop 3. Name one of them: item @ Block: poll, item @ Local: poll.'

  // Act and assert
  assert.equal(answerOf([record('item.id', false)], stops), askedFor)
  assert.equal(answerOf([record('item.id', true)], stops), askedFor)
  const figure = drawnFrom(
    {
      ...record('item @ Local: poll.id', false),
      steps: [
        { stop: 3, fact: 'item @ Block: poll.id', label: 'inner', gap: true },
        { stop: 3, fact: 'item @ Local: poll.id', label: 'outer' },
        { stop: 5, fact: 'item.id', label: 'second' },
      ],
    },
    stops,
  )
  assert.deepEqual(
    figure.kind === 'carry' &&
      figure.steps.map(({ cell }) => ('text' in cell ? cell.text : 'gap')),
    ['gap', '900', '7'],
  )
})

// Value: protects=the learner of an object whose value is computed: js-debug writes a getter as (...) and keeps what it gave below it; fails_when=the figure shows the dots as the value, a change of the computed value is not marked, or a getter that gave nothing reads as recorded; why_new=final check of 0.2.197; seam=the snapshot has the form captureReplayDebugSnapshotInternals.test.ts records
test('a getter shows the value it gave, and one that gave none is a gap', () => {
  // Arrange
  const orderOf = (total: string) => ({
    value: '{lines: Array(2)}',
    members: {
      total: { value: '(...)', type: 'function', members: { total } },
      tax: {
        value: '(...)',
        type: 'function',
        unavailable: 'Historical variable count limit reached.',
      },
    },
  })
  const stops = [
    recordedStopEntry(3, {
      scopes: [['Local: poll', { order: orderOf('42') }]],
    }),
    recordedStopEntry(5, {
      scopes: [['Local: poll', { order: orderOf('50') }]],
    }),
  ]
  const table = (fact: string) => ({
    ...RETRIES,
    columns: [{ label: 'value', fact }],
    rows: [{ stop: 3 }, { stop: 5 }],
  })

  // Act
  const figure = drawnFrom(table('order.total'), stops)
  const refusal = answerOf([table('order.tax')], stops)
  const names = answerOf([table('order.sum')], stops)

  // Assert
  assert.deepEqual(textsOf(figure).flat(), ['42', '50*'])
  assert.match(
    refusal,
    /the value of “order\.tax” was not recorded at stop 3\. Mark it as a gap\./,
  )
  assert.match(names, /“order” holds total\./)
})

// Value: protects=a chat that mistyped one part of a path; fails_when=the refusal lists the frame's names instead of what stands inside the object, or says a limit of the recording was a mistake of the path, as of an array of which only the first elements were recorded; why_new=Cycle 0199, 0.2.196 review; seam=none
test('a path that ends nowhere is answered with the names inside the last object it reaches', () => {
  // Arrange
  const stops = [
    recordedStopEntry(3, {
      scopes: [
        [
          'Locals',
          {
            card: {
              value: '{…}',
              members: { origin: '(900, 400)', size: '(480, 220)' },
            },
            bytes: {
              value: 'size=13',
              unavailable: 'Not opened during the run.',
            },
            times: { value: '[…]', members: { '[0]': '1.5', '[1]': '2.5' } },
            files: {
              value: '(40)',
              members: { '[0]': '"a"', '[1]': '"b"' },
              unavailable: '2 of 40 elements were recorded.',
            },
          },
        ],
      ],
    }),
  ]
  const record = (...facts: string[]): SavedRecord => ({
    id: 'paths',
    kind: 'carry',
    title: 'Paths',
    point: 'Paths.',
    steps: facts.map((fact) => ({ stop: 3, fact, label: 'here' })),
  })

  // Act
  const refusal = answerOf(
    [record('card.orign.x', 'bytes[0]', 'files[7]')],
    stops,
  )
  const figure = drawnFrom(record('times[1]', 'times.[0]'), stops)

  // Assert
  assert.equal(
    refusal,
    [
      '3 places in the figures (explainers) must be corrected:',
      '- “paths” steps[0]: stop 3 does not hold “card.orign.x”. “card” holds origin, size.',
      '- “paths” steps[1]: stop 3 does not hold “bytes[0]”. What is inside “bytes” is not recorded at stop 3 (Not opened during the run).',
      '- “paths” steps[2]: stop 3 does not hold “files[7]”. “files” holds [0], [1] (2 of 40 elements were recorded).',
    ].join('\n'),
  )
  assert.deepEqual(
    figure.kind === 'carry' &&
      figure.steps.map(({ cell }) => ('text' in cell ? cell.text : 'gap')),
    ['2.5', '1.5'],
  )
})

// Value: protects=the learner's credentials in a history saved before the shape rules, in every place a figure reads and in the refusals a chat gets; fails_when=an inspected value or a variable reaches a figure or a refusal unmasked, an inspected value is shown that the variables hide by its name, or a control character hides it from the mask; why_new=Cycle 0199; seam=none
test('a recorded credential is masked in a figure, wherever it stands, and no refusal repeats a value', () => {
  // Arrange
  const stops = [
    recordedStopEntry(3, {
      values: {
        cookie: "'sid=abc123def; theme=dark'",
        token: "'tok-1234567890'",
      },
      scopes: [
        [
          'Local',
          {
            password: "'hunter2hunter2'",
            token: "'tok-1234567890'",
            next: "'https://shop.test/cb?co\u001b[0mde=abc123def&page=2'",
          },
        ],
      ],
    }),
  ]
  const record: SavedRecord = {
    id: 'secrets',
    kind: 'carry',
    title: 'What the request carries',
    point: 'A cookie and a password.',
    steps: [
      { stop: 3, fact: 'cookie', label: 'Cookie' },
      { stop: 3, fact: 'password', label: 'Password' },
      { stop: 3, fact: 'token', label: 'Token' },
      { stop: 3, fact: 'next', label: 'Address' },
    ],
  }

  // Act
  const figure = drawnFrom(record, stops)
  const refusal = answerOf(
    [
      {
        ...record,
        steps: [
          { stop: 3, fact: 'cookie', label: 'Cookie', gap: true },
          { stop: 3, fact: 'password.length', label: 'Password' },
        ],
      },
    ],
    stops,
  )

  // Assert
  assert.deepEqual(
    figure.kind === 'carry' &&
      figure.steps.map(({ cell }) => ('text' in cell ? cell.text : 'gap')),
    [
      '[masked]',
      '[masked]',
      '[masked]',
      "'https://shop.test/cb?code=[masked]&page=2'",
    ],
  )
  assert.doesNotMatch(refusal, /abc123def|hunter2|theme=dark|tok-/)
})

// Value: protects=the learner from a change that never happened, and from one that is not told: the bold value is what the eye looks for; fails_when=two spellings of one value, a preview or two variables of one name in different functions are marked, or a change between an inspected value and a variable is not; why_new=Cycle 0199; seam=none
test('a change is told where the records of two stops of one function prove it, whichever of them holds the value', () => {
  // Arrange: some stops inspected `x`, others hold it as a variable; the last two stand in another function.
  const stops = [
    recordedStopEntry(2, { scopes: [['Local', { x: "'ada'" }]] }),
    recordedStopEntry(3, { values: { x: '"ada"' } }),
    recordedStopEntry(4, { scopes: [['Local', { x: '900' }]] }),
    recordedStopEntry(5, {
      values: { x: '412' },
      scopes: [['Local', { x: '412' }]],
    }),
    recordedStopEntry(6, { scopes: [['Local', { x: '{a: 1, …}' }]] }),
    recordedStopEntry(7, { values: { x: '{"a":1}' } }),
    recordedStopEntry(8, { functionName: 'log', values: { x: '1' } }),
    recordedStopEntry(9, { functionName: 'log', values: { x: '2' } }),
  ]

  // Act
  const figure = drawnFrom(
    {
      ...RETRIES,
      columns: [{ label: 'x', fact: 'x' }],
      rows: stops.map(({ sequence }) => ({ stop: sequence })),
    },
    stops,
  )

  // Assert
  assert.deepEqual(textsOf(figure).flat(), [
    "'ada'",
    '"ada"',
    '900*',
    '412*',
    '{a: 1, …}*',
    '{"a":1}',
    '1',
    '2*',
  ])
})

// Value: protects=the learner of a sorting Bash script: the row in which the array changes is the one the figure is there for; fails_when=a variable that reads only the array's size, `(3)`, outweighs the inspected elements, so the change is not in bold; why_new=0.2.196 review, a Bash array that keeps its size; seam=none
test('an array that changes its elements and keeps its size is marked as changed, and one that stays the same is not', () => {
  // Arrange
  const stopWith = (sequence: number, elements: string) =>
    recordedStopEntry(sequence, {
      values: { list: elements },
      scopes: [['Script variables', { list: { value: '(3)', type: 'array' } }]],
    })
  const stops = [
    stopWith(3, '([0]="3" [1]="1" [2]="2")'),
    stopWith(5, '([0]="1" [1]="3" [2]="2")'),
    stopWith(8, '([0]="1" [1]="3" [2]="2")'),
  ]

  // Act
  const figure = drawnFrom(
    {
      ...RETRIES,
      columns: [{ label: 'list', fact: 'list' }],
      rows: [{ stop: 3 }, { stop: 5 }, { stop: 8 }],
    },
    stops,
  )

  // Assert
  assert.deepEqual(textsOf(figure).flat(), [
    '([0]="3" [1]="1" [2]="2")',
    '([0]="1" [1]="3" [2]="2")*',
    '([0]="1" [1]="3" [2]="2")',
  ])
})

// Value: protects=the learner who follows an object from stop to stop; fails_when=a row whose object reads `{…}` as the one above is not in bold although an amount inside it changed, or is in bold where nothing proves a change; why_new=review of 0.2.198, one rule for what two recorded values prove; seam=none
test('a row is marked as changed for a change inside an object that reads alike', () => {
  // Arrange
  const orderOf = (amount: string) => ({
    value: '{item: {…}}',
    members: { item: { value: '{…}', members: { amount } } },
  })
  const stops = ['1', '1', '2'].map((amount, index) =>
    recordedStopEntry(index + 3, {
      scopes: [['Local', { order: orderOf(amount) }]],
    }),
  )

  // Act
  const figure = drawnFrom(
    {
      ...RETRIES,
      columns: [{ label: 'order', fact: 'order' }],
      rows: [{ stop: 3 }, { stop: 4 }, { stop: 5 }],
    },
    stops,
  )

  // Assert
  assert.deepEqual(textsOf(figure).flat(), [
    '{item: {…}}',
    '{item: {…}}',
    '{item: {…}}*',
  ])
})

// Value: protects=the learner of a replay whose value found no room, was too long or could not be read, in any language; fails_when=what a snapshot writes in place of such a value is drawn as the program's, in bold as a change, or its gap is refused; why_new=0.2.196 review, Codebook's own stand-ins; seam=the Bash state is built by the recorder, the other languages' texts are the ones their recorders write
test('a value that was not recorded reads Not recorded at this moment in every language, and is no change', () => {
  // Arrange: the second stop's other values take every character a Bash stop records together.
  const bashStop = (sequence: number, others: string[]) => {
    const message = { name: 'message', value: '"seven"', type: 'text' as const }
    const debuggerSnapshot = buildBashStopSnapshot({
      frames: [{ id: 1, name: 'poll', line: 9, column: 1 }],
      moreFrames: false,
      scopes: [
        {
          name: 'Script variables',
          variables: [
            ...others.map((value, index) => ({
              name: `blob_${index}`,
              value,
              type: 'text' as const,
              children: [],
            })),
            { ...message, children: [] },
          ],
        },
      ],
      declared: [],
      source: { path: 'run', hash: 'a'.repeat(64), text: 'echo\n' },
      missing: [],
      workspaceRoot: '/repo',
      hideRoots: (text) => text,
      hidePathRoots: (text) => text,
    })
    assert.ok(debuggerSnapshot)
    return { ...recordedStopEntry(sequence, {}), debuggerSnapshot }
  }
  const unrecorded: Record<string, WrittenVariable> = {
    bash: { value: '[not shown: 9,000 characters]', type: 'text' },
    rust: '[value not shown: longer than 4,096 characters]',
    swift: '<error: variable not available>',
    javaScript: { value: 'string', type: 'string' },
  }
  const recorded: Record<string, WrittenVariable> = {
    bash: { value: '"[not shown: 9,000 characters]"', type: 'text' },
    rust: '"[value not shown: longer than 4,096 characters]"',
    swift: '"<error: variable not available>"',
    javaScript: { value: "'string'", type: 'string' },
  }
  const stops = [
    bashStop(2, []),
    bashStop(
      3,
      Array.from({ length: 32 }, () => 'x'.repeat(4_096)),
    ),
    recordedStopEntry(5, { scopes: [['Locals', recorded]] }),
    recordedStopEntry(8, { scopes: [['Locals', unrecorded]] }),
    recordedStopEntry(9, {
      values: { bash: '[not shown: 9,000 characters]' },
      scopes: [['Locals', recorded]],
    }),
  ]
  const languages = Object.keys(recorded)
  const tableOver = (
    facts: readonly string[],
    [first, second]: readonly [number, number],
    gaps?: readonly string[],
  ): SavedRecord => ({
    ...RETRIES,
    columns: facts.map((fact) => ({ label: fact, fact })),
    rows: [{ stop: first }, { stop: second, ...(gaps ? { gaps } : {}) }],
  })

  // Act
  const bashFigure = drawnFrom(
    tableOver(['message'], [2, 3], ['message']),
    stops,
  )
  const bashRefusal = answerOf([tableOver(['message'], [2, 3])], stops)
  const marked = drawnFrom(tableOver(languages, [5, 8], languages), stops)
  const unmarked = answerOf([tableOver(languages, [5, 8])], stops)
  const asVariable = drawnFrom(tableOver(['bash'], [5, 9]), stops)

  // Assert
  assert.deepEqual(textsOf(bashFigure), [['"seven"'], ['·']])
  assert.equal(
    bashRefusal,
    '1 place in the figures (explainers) must be corrected:\n- “retries” rows[1]: the value of “message” was not recorded at stop 3. Mark it as a gap.',
  )
  assert.deepEqual(textsOf(marked), [
    [
      '"[not shown: 9,000 characters]"',
      '"[value not shown: longer than 4,096 characters]"',
      '"<error: variable not available>"',
      "'string'",
    ],
    ['·', '·', '·', '·'],
  ])
  assert.equal(
    unmarked,
    [
      '4 places in the figures (explainers) must be corrected:',
      ...languages.map(
        (name) =>
          `- “retries” rows[1]: the value of “${name}” was not recorded at stop 8. Mark it as a gap.`,
      ),
    ].join('\n'),
  )
  assert.deepEqual(textsOf(asVariable), [
    ['"[not shown: 9,000 characters]"'],
    ['"[not shown: 9,000 characters]"'],
  ])
})

// Value: protects=a chat that looks for a variable of a long Bash script: it is offered names that lead to a value; fails_when=the row that counts the unlisted variables, or a variable without a recorded value, stands among the names a refusal gives, or can be cited; why_new=0.2.196 review, the placeholder “not listed”; seam=none
test('a refusal offers no name that stands for a missing value', () => {
  // Arrange
  const stops = [
    recordedStopEntry(3, {
      scopes: [
        [
          'Script variables',
          {
            tries: { value: '"2"', type: 'text' },
            body: { value: '[not shown: 9,000 characters]', type: 'text' },
            'not listed': {
              value:
                '37 more variables. The article can ask for one by its name.',
              type: 'text',
            },
          },
        ],
      ],
    }),
  ]
  const citing = (...facts: string[]): SavedRecord => ({
    id: 'names',
    kind: 'carry',
    title: 'Names',
    point: 'Names.',
    steps: facts.map((fact) => ({ stop: 3, fact, label: 'here' })),
  })

  // Act
  const answer = answerOf([citing('retry', 'not listed')], stops)

  // Assert
  assert.equal(
    answer,
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “names” steps[0]: stop 3 does not hold “retry”. Stop 3 holds tries.',
      '- “names” steps[1]: the value of “not listed” was not recorded at stop 3. Mark it as a gap.',
    ].join('\n'),
  )
})

// Value: protects=the learner from a change between two variables that only share a name: two callbacks, or two files' functions; fails_when=functions without a name count as one wherever they stand, or a name counts without its file; why_new=0.2.196 review; seam=none
test('no change is marked between two functions without a name, nor between two files, and one is at the same line', () => {
  // Arrange
  const at = (
    sequence: number,
    functionName: string,
    path: string,
    line: number,
  ) =>
    recordedStopEntry(sequence, {
      ...{ functionName, path, line },
      sourceText: textOfFunction('main'),
      values: { x: String(sequence) },
    })
  const stops = [
    at(2, '<anonymous>', 'src/a.ts', 3),
    at(3, '<anonymous>', 'src/a.ts', 9),
    at(4, '<anonymous>', 'src/a.ts', 9),
    at(5, 'shop::total::{{closure}}', 'src/a.rs', 9),
    at(6, 'shop::total::{{closure}}', 'src/a.rs', 12),
    at(7, 'main', 'src/a.ts', 3),
    at(8, 'main', 'src/b.ts', 3),
    at(9, 'main', 'src/b.ts', 5),
  ]

  // Act
  const figure = drawnFrom(
    {
      ...RETRIES,
      columns: [{ label: 'x', fact: 'x' }],
      rows: stops.map(({ sequence }) => ({ stop: sequence })),
    },
    stops,
  )

  // Assert
  assert.deepEqual(textsOf(figure).flat(), [
    '2',
    '3',
    '4*',
    '5',
    '6',
    '7',
    '8',
    '9*',
  ])
})

// Value: protects=the pane and the learner from a value of thousands of characters, and a chat whose client reads strict JSON; fails_when=a long value is shown whole, its cut is not told, or the cut leaves half an emoji, which makes such a client refuse an answer whose save succeeded; why_new=Cycle 0199, 0.2.196 review; seam=none
test('a long value is shown to the page and the chat by its first 80 characters in a table and 200 in a carry figure, never by half an emoji', () => {
  // Arrange: the cut falls after 79 and 199 characters, between the two halves of an emoji.
  const table = `${'x'.repeat(78)}😀${'x'.repeat(900)}`
  const inCarry = `${'x'.repeat(198)}😀${'x'.repeat(900)}`
  const stops = [
    recordedStopEntry(3, { values: { table, inCarry } }),
    recordedStopEntry(5, { values: { table: 'y', inCarry: 'y' } }),
  ]
  const figures = [
    drawnFrom(
      {
        ...RETRIES,
        columns: [{ label: 'body', fact: 'table' }],
        rows: [{ stop: 3 }, { stop: 5 }],
      },
      stops,
    ),
    drawnFrom(
      {
        id: 'body',
        kind: 'carry',
        title: 'The body',
        point: 'It shrinks.',
        steps: [
          { stop: 3, fact: 'inCarry', label: 'Sent' },
          { stop: 5, fact: 'inCarry', label: 'Kept' },
        ],
      },
      stops,
    ),
  ]

  // Act
  const [onPage, carryOnPage] =
    projectReplayFigures(figures, {
      events: [],
      selected: undefined,
      shownStop: undefined,
      isPending: false,
    }).replayFigures?.figures ?? []
  const [toChat, carryToChat] = figures.map((figure) =>
    drawnFigureOf(figure, (text) => text),
  )

  // Assert
  assert.deepEqual(onPage?.kind === 'trace-table' && onPage.rows[0]?.cells, [
    {
      text: `${'x'.repeat(78)}…`,
      hint: 'inspected · cut here; the debugger holds more at this moment',
    },
  ])
  assert.deepEqual(
    carryOnPage?.kind === 'carry' && carryOnPage.steps[0]?.cell,
    {
      text: `${'x'.repeat(198)}…`,
      hint: 'inspected · cut here; the debugger holds more at this moment',
    },
  )
  assert.equal(toChat?.shows[0], `stop 3: body = ${'x'.repeat(78)}…`)
  assert.equal(
    carryToChat?.shows[0],
    `stop 3 (Sent): inCarry = ${'x'.repeat(198)}…`,
  )
})

// Value: protects=the learner's typed secret, of which the chat may read no part; fails_when=a long value is cut before the secret in it is masked, so the part before the cut passes every later mask; why_new=0.2.196 review; seam=the mask stands in for the service's
test('a typed secret that lies across the cut of a long value reaches the chat masked, not in part', () => {
  // Arrange: characters 70 to 91 of the value.
  const body = `${'x'.repeat(69)}dummy-typed-by-learner${'x'.repeat(40)}`
  const figure = drawnFrom(
    {
      ...RETRIES,
      columns: [{ label: 'body', fact: 'body' }],
      rows: [{ stop: 3 }, { stop: 5 }],
    },
    [
      recordedStopEntry(3, { values: { body } }),
      recordedStopEntry(5, { values: { body: 'y' } }),
    ],
  )

  // Act
  const answer = drawnFigureOf(figure, (text) =>
    text.replaceAll('dummy-typed-by-learner', '[masked]'),
  )

  // Assert
  assert.deepEqual(answer.shows, [
    `stop 3: body = ${'x'.repeat(69)}[masked]xx…`,
    'stop 5: body = y',
  ])
})

// Value: protects=a learner whose replay was saved by a newer Codebook: the other figures and the explanation stay; fails_when=a kind or a field of a newer version is dropped, drawn in part, or takes a known figure with it; why_new=Cycle 0199; seam=none
test('a record only a newer Codebook draws says so in its place, and a known one beside it is drawn', () => {
  // Act
  const kind = drawnFrom(
    { id: 'hot', kind: 'flame-graph', title: 'Hot code', point: 7 },
    POLL_STOPS,
    3,
  )
  const field = drawnFrom({ ...RETRIES, unit: 'ms' }, POLL_STOPS, 3)
  const known = drawnFrom(RETRIES, POLL_STOPS, 3)

  // Assert
  assert.deepEqual(kind, {
    kind: 'notice',
    id: 'hot',
    title: 'Hot code',
    notice: 'Flame Graph: this figure needs a newer Codebook.',
  })
  assert.deepEqual(field, {
    kind: 'notice',
    id: 'retries',
    title: 'How long each try waits',
    point: 'The wait doubles until the third try ends it.',
    notice: 'Trace Table: this figure needs a newer Codebook.',
  })
  assert.equal(known.kind, 'trace-table')
})

// Value: protects=the learner from a figure of a stop the run took back after the save, or of a file changed by hand; fails_when=such a record still shows values, or its failure hides the other figures; why_new=Cycle 0199; seam=none
test('a saved record that no longer fits its recording shows a notice and no value', () => {
  // Arrange
  const citable = citableEventsOf(POLL_STOPS)
  const withdrawn = new Map(
    [...citable].map(([sequence, event]) => [
      sequence,
      event.type === 'stop'
        ? { ...event, unattributed: 'Bun entered a second test.' }
        : event,
    ]),
  )

  // Act
  const figure = figureOfSavedRecord(
    RETRIES,
    1,
    recordedStopsOf(POLL_STOPS, withdrawn),
  )
  const changedByHand = drawnFrom({ ...RETRIES, rows: 'none' })

  // Assert
  assert.equal(
    figure.kind === 'notice' && figure.notice,
    'This figure does not fit the recording, so no value of it is shown.',
  )
  assert.equal(changedByHand.kind, 'notice')
  assert.throws(
    () =>
      checkedExplainers(
        [RETRIES],
        recordedStopsOf(POLL_STOPS, withdrawn),
        NO_FIGURES,
      ),
    /“retries” rows\[0\]\.stop: stop 3 is attributed to no test \(Bun entered a second test\), so no figure may cite it\./,
  )
})

// Value: protects=a figure a newer Codebook wrote, when this one saves the explanation again; fails_when=the record sent back unchanged is refused or loses its version, or a changed one passes unchecked; why_new=Cycle 0199; seam=none
test('a newer Codebook’s record may come back unchanged and keeps its version, and nothing else unknown passes', () => {
  // Arrange
  const newer = { id: 'hot', kind: 'flame-graph', title: 'Hot code' }
  const kept: SavedExplainers = { version: 3, records: [newer, RETRIES] }

  // Act
  const saved = checkedExplainers(
    [structuredClone(newer), RETRIES],
    stopsOf(POLL_STOPS),
    kept,
  )
  const changed = answerOf(
    [{ ...newer, title: 'Hotter code' }],
    POLL_STOPS,
    kept,
  )
  const withoutIt = checkedExplainers([RETRIES], stopsOf(POLL_STOPS), kept)

  // Assert
  assert.deepEqual(saved, { version: 3, records: [newer, RETRIES] })
  assert.match(changed, /“hot” kind: “flame-graph” is no figure of a saved/)
  assert.equal(withoutIt.version, 2)
})

// Value: protects=the editor's window from a replay with thousands of drawn values; fails_when=the bounds of one record are the only ones; why_new=Cycle 0199, conditions of the outside review; seam=none
test('the figures of a replay draw at most 600 values together', () => {
  // Arrange
  const stops = Array.from({ length: 32 }, (_, index) =>
    recordedStopEntry(index + 1, { values: { a: '1' } }),
  )
  const wide = (id: string): SavedRecord => ({
    ...RETRIES,
    id,
    columns: Array.from({ length: 8 }, () => ({ label: 'a', fact: 'a' })),
    rows: stops.map(({ sequence }) => ({ stop: sequence })),
  })

  // Act
  const two = answerOf([wide('one'), wide('two')], stops)
  const three = answerOf([wide('one'), wide('two'), wide('three')], stops)

  // Assert
  assert.equal(two, 'saved')
  assert.equal(
    three,
    '1 place in the figures (explainers) must be corrected:\n- explainers: the figures draw 768 values; at most 600 fit a replay.',
  )
})

// Value: protects=the learner of a Chrome extension replay, whose captures can come in another order than the pauses its playhead moves over; fails_when=a row's press selects the capture, which is no moment, rows are ordered by the capture, or the worker's value reads as a change of the page's; why_new=Cycle 0199, 0.2.196 hosted review; seam=none
test('the stops of a Chrome extension stand at their pauses and in the order of those', () => {
  // Arrange: the worker paused second and was captured first.
  const capture = (sequence: number, pauseId: string, page: string) => ({
    type: 'capture',
    sequence,
    elapsedMs: sequence * 10,
    pauseId,
    facts: { 'value:page': page },
    debuggerSnapshot: debuggerStateOf('load', []),
  })
  const entries = [
    {
      type: 'pause-open',
      sequence: 1,
      elapsedMs: 10,
      pauseId: 'page',
      context: 'page',
      targetUrl: 'chrome-extension://notes/popup.html',
      workerGeneration: 0,
    },
    {
      type: 'pause-open',
      sequence: 2,
      elapsedMs: 20,
      pauseId: 'worker',
      context: 'service-worker',
      targetUrl: 'chrome-extension://notes/worker.js',
      workerGeneration: 1,
    },
    capture(3, 'worker', "'feed'"),
    capture(4, 'page', "'home'"),
  ]
  const citable = new Map(
    [3, 4].map((sequence) => [
      sequence,
      {
        type: 'stop' as const,
        sourceHash: 'a'.repeat(64),
        path: 'popup.js',
        line: 2,
      },
    ]),
  )

  // Act
  const figure = figureOfSavedRecord(
    {
      ...RETRIES,
      columns: [{ label: 'page', fact: 'page' }],
      rows: [{ stop: 4 }, { stop: 3 }],
    },
    1,
    recordedStopsOf(entries, citable),
  )

  // Assert
  assert.deepEqual(
    figure.kind === 'trace-table' &&
      figure.rows.map(({ stop, moment }) => ({ stop, moment })),
    [
      { stop: 4, moment: 1 },
      { stop: 3, moment: 2 },
    ],
  )
  // `page` of the worker is a variable of another program than the page's: the recording holds no change from “home” to “feed”, so none is marked.
  assert.deepEqual(textsOf(figure), [["'home'"], ["'feed'"]])
})

// Value: protects=the chat that has to see whether its sentence fits the recorded values; fails_when=the answer leaves out a row, a gap or the value it shows; why_new=Cycle 0199; seam=none
test('the answer to a save tells in words what each figure shows', () => {
  // Act
  const answer = drawnFigureOf(drawnFrom(RETRIES), (text) => text)

  // Assert
  assert.deepEqual(answer, {
    id: 'retries',
    shows: [
      'stop 3 (first failure): try = 1; wait = Not recorded at this moment',
      'stop 5: try = 2; wait = 200',
      'stop 8 (gives up): try = 3; wait = 400',
    ],
  })
})
