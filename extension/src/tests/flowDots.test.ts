import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawnFigureOf } from '../replayFigures/drawnFigureOf'

import { recordedStopEntry } from './utils/recordedStopEntry'
import { figureFrom, refusalOf, shownAt } from './utils/replayFigureOf'

/** The counters of a cache before and after its requests. */
const STOPS = [
  recordedStopEntry(2, { values: { asked: '0', missed: '0', archived: '0' } }),
  recordedStopEntry(9, {
    values: {
      asked: '80',
      missed: '19',
      archived: '1',
      share: '0.24',
      name: '"lru"',
    },
  }),
]
const CACHE = {
  id: 'cache',
  kind: 'flow-dots',
  title: 'What reaches the database',
  point: 'One request in four goes past the cache.',
  stop: 9,
  unit: 'requests',
  ways: [
    { from: 'app', to: 'cache', fact: 'asked' },
    { from: 'cache', to: 'database', label: 'not stored yet', fact: 'missed' },
    { from: 'database', to: 'archive', fact: 'archived' },
  ],
}

// Value: protects=the learner who compares two ways by their dots: the numbers are the recorded counts of one stop, and the dots keep their proportion; fails_when=a chat's number is drawn, a dot stands for another amount on another line, a line gets more dots than fit, or a small count looks like none; why_new=Cycle 0209; seam=none
test('a Flow Dots figure draws the recorded counts of one stop with one measure for all its lines', () => {
  // Act
  const { figure, state } = shownAt(CACHE, STOPS, 9)

  // Assert
  assert.equal(figure.kind, 'flow-dots')
  if (figure.kind !== 'flow-dots') return
  assert.equal(figure.perDot, 4)
  assert.deepEqual(
    figure.ways.map(({ from, to, label, count, dots, sequence }) => ({
      from,
      to,
      label,
      count,
      dots,
      sequence,
    })),
    [
      {
        from: 'app',
        to: 'cache',
        label: undefined,
        count: '80',
        dots: 20,
        sequence: 9,
      },
      {
        from: 'cache',
        to: 'database',
        label: 'not stored yet',
        count: '19',
        dots: 5,
        sequence: 9,
      },
      {
        from: 'database',
        to: 'archive',
        label: undefined,
        count: '1',
        dots: 0,
        sequence: 9,
      },
    ],
  )
  assert.equal(state.now, 'At ways 1, 2 and 3 of 3')
})

// Value: protects=the learner from dots that count nothing recorded; fails_when=a share, a text, counts that are all 0 or one count for two ways is accepted; why_new=Cycle 0209; seam=none
test('a value that is no count, counts of nothing and one count for two ways are refused', () => {
  // Arrange
  const answerFor = (change: object) =>
    refusalOf([{ ...CACHE, ...change }], STOPS)
  const [asked, missed] = CACHE.ways

  // Act and assert
  assert.equal(answerFor({}), 'saved')
  assert.equal(
    answerFor({
      ways: [
        { ...asked, fact: 'share' },
        { ...missed, fact: 'name' },
      ],
    }),
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “cache” ways[0].fact: “share” is no count at stop 9. Take a whole number of 0 or more that the code counted.',
      '- “cache” ways[1].fact: “name” is no count at stop 9. Take a whole number of 0 or more that the code counted.',
    ].join('\n'),
  )
  assert.match(
    answerFor({ stop: 2 }),
    /“cache” ways: are all 0 at this stop, so nothing flows\. Take a later stop\./,
  )
  assert.match(
    answerFor({ ways: [asked, { ...missed, fact: 'asked' }] }),
    /“cache” ways\[1\]\.fact: is the count of ways\[0\] already; each way has its own\./,
  )
  assert.match(
    answerFor({ ways: [asked, { ...missed, fact: 'evicted' }] }),
    /“cache” ways\[1\]\.fact: stop 9 does not hold “evicted”\. Stop 9 holds asked, missed, archived, share, name\./,
  )
})

// Value: protects=the learner who compares two lines from one count drawn twice, from a text that looks like a count and from a hidden one; fails_when=another spelling of a path counts as another variable, an inspected text without its quotation marks is taken for a number, or a count in a place the debugger masks is drawn; why_new=the rules of 0.2.196: nothing the debugger masks, and a comparison only between readings that prove what they are; seam=none
test('one variable under two spellings, a text of digits and a count in a masked place are no counts of two ways', () => {
  // Arrange
  const stops = [
    recordedStopEntry(9, {
      values: { sent: '7', 'entry.value.used': '12' },
      scopes: [
        [
          'Local',
          {
            stats: { value: '{…}', members: { hits: '80', misses: '19' } },
            sent: "'7'",
            entry: {
              value: '{…}',
              members: {
                key: "'session'",
                value: { value: '{…}', members: { used: '12' } },
              },
            },
          },
        ],
      ],
    }),
  ]
  const answerFor = (...facts: string[]) =>
    refusalOf(
      [
        {
          ...CACHE,
          ways: facts.map((fact) => ({ from: 'app', to: 'cache', fact })),
        },
      ],
      stops,
    )

  // Act
  const hidden = answerFor('stats.hits', 'entry.value.used')

  // Assert
  assert.equal(answerFor('stats.hits', 'stats.misses'), 'saved')
  for (const spelling of ['stats["hits"]', 'stats[hits]'])
    assert.match(
      answerFor('stats.hits', spelling),
      /ways\[1\]\.fact: is the count of ways\[0\] already; each way has its own\./,
    )
  assert.match(
    answerFor('stats.hits', 'sent'),
    /ways\[1\]\.fact: “sent” is no count at stop 9\./,
  )
  assert.match(
    hidden,
    /ways\[1\]\.fact: “entry\.value\.used” is hidden at stop 9\./,
  )
  assert.doesNotMatch(hidden, /12/)
})

// Value: protects=the chat that has to see whether its sentence fits the counts; fails_when=the answer to the save leaves out a way or its count; why_new=Cycle 0209; seam=none
test('the answer to a save tells each way with its recorded count and its dots', () => {
  // Act
  const { shows } = drawnFigureOf(figureFrom(CACHE, STOPS), (text) => text)

  // Assert
  assert.deepEqual(shows, [
    'stop 9: app → cache: asked = 80 (requests), 20 dots',
    'stop 9: cache → database (not stored yet): missed = 19 (requests), 5 dots',
    'stop 9: database → archive: archived = 1 (requests), 0 dots',
  ])
})
