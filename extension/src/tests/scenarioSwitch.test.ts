import assert from 'node:assert/strict'
import { test } from 'node:test'

import { drawnFigureOf } from '../replayFigures/drawnFigureOf'

import { recordedStopEntry } from './utils/recordedStopEntry'
import { figureFrom, refusalOf, shownAt } from './utils/replayFigureOf'

/** A stop of the sign-in at a line, with what it holds. */
const at = (sequence: number, line: number, values: Record<string, string>) =>
  recordedStopEntry(sequence, { line, values })
/** Two sign-ins of one run: the first user exists and gets a session (stops 2, 3 and 5), the second does not (stops 7 and 8). Stop 9 is a third one, which no figure cites. */
const STOPS = [
  at(2, 10, { user: 'ada', tries: '1' }),
  at(3, 14, { found: 'true' }),
  at(5, 20, { status: '200' }),
  at(7, 10, { user: 'bob', tries: '1' }),
  at(8, 14, { found: 'false' }),
  at(9, 10, { user: 'eve', tries: '1' }),
  at(11, 20, { status: '200' }),
]
const SIGN_IN = {
  id: 'sign-in',
  kind: 'scenario-switch',
  title: 'Signing in',
  point: 'Only a user who exists gets a session.',
  scenarios: [
    { label: 'user exists', given: { stop: 2, fact: 'user' } },
    { label: 'nobody has this name', given: { stop: 7, fact: 'user' } },
  ],
  lines: [
    { label: 'asks for the user', stops: [2, 7], fact: 'tries' },
    { label: 'looks them up', stops: [3, 8], fact: 'found' },
    { label: 'creates a session', stops: [5, null] },
  ],
}

// Value: protects=the learner who asks what a failure does otherwise than the good way: each scenario shows its own recorded stops over the same lines; fails_when=a scenario shows the value of the other, a line without a stop is left out or called not run, or an equal value is marked as other; why_new=Cycle 0209; seam=none
test('a Scenario Switch shows the same lines for each scenario, with its own values and the lines it has no stop at', () => {
  // Act
  const { figure } = shownAt(SIGN_IN, STOPS, 7)

  // Assert
  assert.equal(figure.kind, 'scenario-switch')
  if (figure.kind !== 'scenario-switch') return
  assert.deepEqual(figure.lines, [
    { label: 'asks for the user', fact: 'tries', place: 'poll.ts:10' },
    { label: 'looks them up', fact: 'found', place: 'poll.ts:14' },
    { label: 'creates a session', place: 'poll.ts:20' },
  ])
  assert.deepEqual(
    figure.scenarios.map(({ label, given, passes }) => ({
      label,
      given,
      passes: passes.map(({ line, sequence, cell }) => [
        line,
        sequence,
        cell?.text,
        cell?.isChanged,
      ]),
    })),
    [
      {
        label: 'user exists',
        given: 'user = ada',
        passes: [
          [0, 2, '1', undefined],
          [1, 3, 'true', true],
          [2, 5, undefined, undefined],
        ],
      },
      {
        label: 'nobody has this name',
        given: 'user = bob',
        passes: [
          [0, 7, '1', undefined],
          [1, 8, 'false', true],
        ],
      },
    ],
  )
  assert.equal(figure.noStop, 'No stop was recorded here')
})

// Value: protects=the learner who plays through both scenarios with one playhead; fails_when=the line above the figure counts the lines of both scenarios as one list, or Next does not lead from the end of one to the start of the other; why_new=Cycle 0209, "No second clock"; seam=none
test('the playhead is told by the line and the scenario it stands in, and Next leads into the next scenario', () => {
  // Act
  const states = [5, 6, 8, 1].map(
    (sequence) => shownAt(SIGN_IN, STOPS, sequence).state,
  )

  // Assert
  assert.deepEqual(
    states.map(({ now, current, next }) => ({ now, current, next })),
    [
      { now: 'At line 3 of “user exists”', current: [2], next: 7 },
      {
        now: 'Not recorded at this moment · after line 3 of “user exists”',
        current: [],
        next: 7,
      },
      {
        now: 'At line 2 of “nobody has this name”',
        current: [4],
        next: undefined,
      },
      {
        now: 'Not recorded at this moment · before line 1 of “user exists”',
        current: [],
        next: 2,
      },
    ],
  )
})

// Value: protects=the learner from a comparison that is none; fails_when=stops of two places count as one line, a stop the scenario does have is left out as null, scenarios that overlap or a condition that is equal are accepted, or the refusal does not say what to write; why_new=Cycle 0209; seam=none
test('lines at two places, a stop left out, a wrong order and a condition that does not differ are refused', () => {
  // Arrange
  const answerFor = (change: object) =>
    refusalOf([{ ...SIGN_IN, ...change }], STOPS)
  const [asks, looks, creates] = SIGN_IN.lines
  const [exists, nobody] = SIGN_IN.scenarios

  // Act and assert
  assert.equal(answerFor({}), 'saved')
  assert.match(
    answerFor({ lines: [asks, { ...looks, stops: [3, 7] }, creates] }),
    /lines\[1\]\.stops: stop 3 stands at src\/poll\.ts:14 and stop 7 at src\/poll\.ts:10\. A line is one place in the code; give each place its own\./,
  )
  assert.match(
    answerFor({ lines: [asks, looks, { ...creates, stops: [null, 11] }] }),
    /lines\[2\]\.stops\[0\]: stop 5 was recorded at this line in this scenario\. Write it instead of null\./,
  )
  assert.match(
    answerFor({ lines: [looks, asks, creates] }),
    /lines\[1\]\.stops\[0\]: stop 2 does not come after stop 3 in the recording\. Write the lines in the order the run passed them, and scenarios that ran one after the other\./,
  )
  assert.match(
    answerFor({
      scenarios: [
        { ...exists, given: { stop: 2, fact: 'tries' } },
        { ...nobody, given: { stop: 7, fact: 'tries' } },
      ],
    }),
    /scenarios\[1\]\.given: “tries” is not shown to differ from scenarios\[0\]\. Take a value that makes the difference, from stops that read one variable, as at one line of one function\./,
  )
  assert.match(
    answerFor({
      scenarios: [exists, { ...nobody, given: { stop: 9, fact: 'user' } }],
    }),
    /scenarios\[1\]\.given\.stop: stop 9 is no stop of this scenario\. Take one its lines have\./,
  )
  assert.match(
    answerFor({ lines: [asks, { ...looks, stops: [3] }] }),
    /lines\[1\]\.stops: has 1 items; at least 2 are needed\./,
  )
  assert.match(
    answerFor({
      lines: [{ ...asks, gaps: [5] }, looks, { ...creates, gaps: [5] }],
    }),
    /lines\[0\]\.gaps\[0\]: stop 5 is no stop of this line\. Take it out\.\n.*lines\[2\]\.gaps\[0\]: belongs to no value: the line has no fact\. Take it out\./,
  )
  // One mistake gets one sentence, and none about a difference nobody could read.
  assert.equal(
    answerFor({
      lines: [asks, { ...looks, fact: 'fond' }],
    }),
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “sign-in” lines[1].stops[0]: stop 3 does not hold “fond”. Stop 3 holds found.',
      '- “sign-in” lines[1].stops[1]: stop 8 does not hold “fond”. Stop 8 holds found.',
    ].join('\n'),
  )
  assert.match(
    answerFor({ scenarios: [exists, nobody, nobody] }),
    /lines\[0\]\.stops: has 2 items, and there are 3 scenarios\. Write one stop or null for each, in their order\./,
  )
})

// Value: protects=the learner from “No stop was recorded here” over a stop the recording holds; fails_when=a null in front of a scenario's first cited stop is accepted although the scenario passed that line right before, or the line of an earlier pass that nobody cites refuses a true record; why_new=review of 0.2.198; seam=none
test('a null in front of a scenario’s first stop is refused where the recording holds a stop, and not for an earlier pass', () => {
  // Arrange: stops 2 and 3 are one sign-in, 5 and 6 the second, 8 a third that enters at the later line.
  const stops = [
    at(2, 10, { user: 'ada' }),
    at(3, 14, { user: 'ada' }),
    at(5, 10, { user: 'bob' }),
    at(6, 14, { user: 'bob' }),
    at(8, 14, { user: 'eve' }),
  ]
  const answerFor = (asks: (number | null)[], looks: number[]) =>
    refusalOf(
      [
        {
          ...SIGN_IN,
          scenarios: [
            { label: 'first', given: { stop: looks[0], fact: 'user' } },
            { label: 'later', given: { stop: looks[1], fact: 'user' } },
          ],
          lines: [
            { label: 'asks', stops: asks },
            { label: 'looks', stops: looks },
          ],
        },
      ],
      stops,
    )

  // Act and assert
  assert.equal(
    answerFor([2, null], [3, 6]),
    '1 place in the figures (explainers) must be corrected:\n- “sign-in” lines[0].stops[1]: stop 5 was recorded at this line right before stop 6 of this scenario. Write it instead of null.',
  )
  assert.match(
    answerFor([null, 5], [3, 6]),
    /lines\[0\]\.stops\[0\]: stop 2 was recorded at this line right before stop 3 of this scenario\./,
  )
  // The sign-in between them is a pass of its own: it reached the later line too.
  assert.equal(answerFor([2, null], [3, 8]), 'saved')
})

// Value: protects=the learner who compares two ways by an object; fails_when=a difference inside it is not seen because both read `{…}`, or two objects nobody opened are told to differ; why_new=review of 0.2.198, one rule for what two recorded values prove; seam=none
test('a condition can differ inside an object that reads alike', () => {
  // Arrange
  const signIn = (sequence: number, line: number, id?: string) =>
    recordedStopEntry(sequence, {
      line,
      scopes: [
        [
          'Local',
          {
            visitor:
              id === undefined
                ? {
                    value: '{…}',
                    unavailable: 'Historical variable depth limit reached.',
                  }
                : { value: '{…}', members: { id } },
          },
        ],
      ],
    })
  const answerFor = (first?: string, second?: string) =>
    refusalOf(
      [
        {
          ...SIGN_IN,
          scenarios: [
            { label: 'one', given: { stop: 2, fact: 'visitor' } },
            { label: 'two', given: { stop: 4, fact: 'visitor' } },
          ],
          lines: [
            { label: 'asks', stops: [2, 4] },
            { label: 'looks', stops: [3, null] },
          ],
        },
      ],
      [signIn(2, 10, first), signIn(3, 14, first), signIn(4, 10, second)],
    )

  // Act and assert
  assert.equal(answerFor('1', '2'), 'saved')
  assert.match(answerFor('1', '1'), /“visitor” is not shown to differ from/)
  assert.match(answerFor(), /“visitor” is not shown to differ from/)
})

// Value: protects=the learner from a switch that shows twice the same; fails_when=scenarios without any difference, without a shared line or with an empty line are drawn; why_new=Cycle 0209; seam=none
test('scenarios that part nowhere, or share no line, are refused', () => {
  // Arrange
  const answerFor = (lines: object[]) =>
    refusalOf([{ ...SIGN_IN, lines }], STOPS)
  const stops = [2, 7]

  // Act and assert
  assert.match(
    answerFor([
      { label: 'asks', stops, fact: 'tries' },
      { label: 'looks', stops: [3, 8] },
    ]),
    /lines: no line and no value is shown to differ between the scenarios\. Add the line or the value where they part, or write a sentence\./,
  )
  assert.match(
    answerFor([
      { label: 'asks', stops: [2, null] },
      { label: 'looks', stops: [null, 8] },
      { label: 'none', stops: [null, null] },
    ]),
    /lines\[2\]\.stops: has no stop\. Take the line out\.\n[\s\S]*lines: have none that every scenario passes\. Start with a line they share\./,
  )
})

// Value: protects=the learner from a difference between two variables that only share a name, told as one between two scenarios; fails_when=the values of two functions on one line, or of two blocks, are compared as those of one variable; why_new=the rule of 0.2.196 that a comparison stands only between two readings of one variable; seam=none
test('a value is told as another one than in another scenario only where both read one variable', () => {
  // Arrange: one line holds two functions, each with a `name`; the line after it belongs to neither.
  const greet = (sequence: number, functionName: string, name: string) =>
    recordedStopEntry(sequence, {
      functionName,
      line: 3,
      values: { name, tries: String(sequence) },
    })
  const record = {
    ...SIGN_IN,
    scenarios: [
      { label: 'first', given: { stop: 2, fact: 'name' } },
      { label: 'second', given: { stop: 7, fact: 'name' } },
    ],
    lines: [
      { label: 'greets', stops: [2, 7], fact: 'name' },
      { label: 'answers', stops: [3, null] },
    ],
  }
  const answer = at(3, 14, {})

  // Act
  const oneFunction = [
    greet(2, 'greet', 'ada'),
    answer,
    greet(7, 'greet', 'bob'),
  ]
  const twoFunctions = [
    greet(2, 'greet', 'ada'),
    answer,
    greet(7, 'leave', 'bob'),
  ]
  // The conditions name two variables, so nothing is compared but the line's values.
  const twoConditions = {
    ...record,
    scenarios: [
      record.scenarios[0],
      { label: 'second', given: { stop: 7, fact: 'tries' } },
    ],
  }
  const marksOf = (stops: Parameters<typeof shownAt>[1]) => {
    const { figure } = shownAt(twoConditions, stops, 7)
    return figure.kind === 'scenario-switch'
      ? figure.scenarios.map(
          ({ passes }) => passes[0]?.cell?.isChanged ?? false,
        )
      : figure
  }

  // Assert
  assert.equal(refusalOf([record], oneFunction), 'saved')
  assert.deepEqual(marksOf(oneFunction), [true, true])
  assert.deepEqual(marksOf(twoFunctions), [false, false])
  assert.match(
    refusalOf([record], twoFunctions),
    /scenarios\[1\]\.given: “name” is not shown to differ from scenarios\[0\]\./,
  )
})

// Value: protects=the learner's session in the comparison of two sign-ins; fails_when=a condition or a line shows what stands in a place the debugger masks, or two hidden values are told to differ; why_new=the rule of 0.2.196 that a figure shows nothing the debugger masks; seam=none
test('a scenario shows a value in a masked place as masked, and does not say that two of them differ', () => {
  // Arrange
  const signIn = (sequence: number, line: number, id: string) =>
    recordedStopEntry(sequence, {
      line,
      values: { 'entry.value.id': id, tries: String(sequence) },
      scopes: [
        [
          'Local',
          {
            entry: {
              value: '{…}',
              members: {
                key: "'session'",
                value: { value: '{…}', members: { id } },
              },
            },
          },
        ],
      ],
    })
  const stops = [
    signIn(2, 10, "'runtime-1'"),
    signIn(3, 14, "'runtime-1'"),
    signIn(7, 10, "'runtime-2'"),
  ]
  const recordWith = (fact: string) => ({
    ...SIGN_IN,
    scenarios: [
      { label: 'first', given: { stop: 2, fact } },
      { label: 'second', given: { stop: 7, fact } },
    ],
    lines: [
      { label: 'keeps the session', stops: [2, 7], fact: 'entry.value.id' },
      { label: 'answers', stops: [3, null] },
    ],
  })

  // Act
  const { shows } = drawnFigureOf(
    figureFrom(recordWith('tries'), stops),
    (text) => text,
  )
  const byHidden = refusalOf([recordWith('entry.value.id')], stops)
  const { figure } = shownAt(recordWith('tries'), stops, 2)

  // Assert
  assert.deepEqual(shows, [
    'scenario “first”: stop 2 has tries = 2',
    'stop 2 (keeps the session): entry.value.id = [masked]',
    'stop 3 (answers)',
    'scenario “second”: stop 7 has tries = 7',
    'stop 7 (keeps the session): entry.value.id = [masked]',
    'No stop was recorded here (answers)',
  ])
  assert.equal(JSON.stringify(figure).includes('isChanged'), false)
  assert.match(
    byHidden,
    /scenarios\[1\]\.given: “entry\.value\.id” is not shown to differ from scenarios\[0\]\./,
  )
  assert.doesNotMatch(byHidden, /runtime-/)
})

// Value: protects=the chat that has to see what each scenario shows; fails_when=the answer to the save leaves out a scenario, its condition, a value or a line without a stop; why_new=Cycle 0209; seam=none
test('the answer to a save tells each scenario with its condition and every line', () => {
  // Act
  const { shows } = drawnFigureOf(figureFrom(SIGN_IN, STOPS), (text) => text)

  // Assert
  assert.deepEqual(shows, [
    'scenario “user exists”: stop 2 has user = ada',
    'stop 2 (asks for the user): tries = 1',
    'stop 3 (looks them up): found = true',
    'stop 5 (creates a session)',
    'scenario “nobody has this name”: stop 7 has user = bob',
    'stop 7 (asks for the user): tries = 1',
    'stop 8 (looks them up): found = false',
    'No stop was recorded here (creates a session)',
  ])
})
