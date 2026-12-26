import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import {
  PAGE_NUMBERS_MODEL,
  PAGE_NUMBERS_SOURCES,
} from './utils/chatModelRecord'
import {
  outcomeOf,
  placesOf,
  slotsOf,
  withValueAt,
} from './utils/explainerOutcomeOf'
import type { ExplainerRecord } from './utils/explainerRecords'
import { loadExplainerFamily } from './utils/loadExplainerFamily'
import {
  BELL_MODEL,
  HALL_MODEL,
  MODEL_RECORDS,
  MODEL_SOURCES,
  PRICE_MODEL,
  RULES_MODEL,
  WAITS_MODEL,
} from './utils/modelRecords'

/** Draws records of small models into a page of the invented project, or answers the refusal. */
const drawn = (...records: ExplainerRecord[]): Promise<string> =>
  outcomeOf(records, { version: 2, sources: MODEL_SOURCES })

/** The sentences of a refusal, each without its bullet, or the start of a page that was drawn after all. */
const refusalsOf = (outcome: string): string[] =>
  outcome.startsWith('<')
    ? ['drawn']
    : outcome
        .split('\n- ')
        .slice(1)
        .map((sentence) => sentence.trim())

/** The words a browser gives as `textContent` of a piece of markup. */
const wordsOf = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&amp;', '&')

/** The words of the first element with a class. */
const wordsIn = (html: string, className: string): string =>
  wordsOf(
    new RegExp(`<(p|div) class="${className}[^>]*>(.*?)</\\1>`, 's').exec(
      html,
    )?.[2] ?? '',
  )

/** A model that calculates one formula and says it. `n` is an input that stands at 3 and is tried at 1 and at 5. */
const calculating = (formula: string): ExplainerRecord => ({
  id: 'formula',
  kind: 'live-figure',
  title: 'One formula',
  point: 'It is calculated.',
  sources: BELL_MODEL.sources,
  simplifies: 'Everything.',
  inputs: [
    { type: 'number', id: 'n', label: 'N', min: 1, max: 5, step: 1, start: 3 },
  ],
  lists: { list: [3, 1, 2], word: 'abc', offset: 1 },
  tables: {
    rows: {
      rows: [
        { name: 'b', at: 20 },
        { name: 'a', at: '=n * 10' },
      ],
    },
  },
  values: { used: 'n', result: formula },
  show: [{ type: 'prose', text: 'It is {result}.' }],
  say: '{result}',
  expect: [1, 5].map((n) => ({ with: { n }, is: 'used > 0' })),
})

/** What a formula gives where `n` is 3, as the figure says it, or the first refusal. */
async function resultOf(formula: string): Promise<string> {
  const outcome = await drawn(calculating(formula))
  return outcome.startsWith('<')
    ? wordsIn(outcome, 'xp-say')
    : (refusalsOf(outcome)[0] ?? outcome)
}

// Value: protects=the reader who trusts that a formula does what the line of source it repeats does; fails_when=signs bind in another order than in TypeScript, numbers and texts are compared or joined otherwise, or a list is read from another place than 0; why_new=Cycle 0208; seam=an invented model of one formula
test('a formula calculates as the same line of TypeScript does', async () => {
  // Arrange
  const cases: [string, string][] = [
    ['1 + 2 * 3', '7'],
    ['(1 + 2) * 3', '9'],
    ['10 - 4 - 3', '3'],
    ['12 / 2 / 3', '2'],
    ['-2 * -n', '6'],
    ['2 - -1', '3'],
    ['--2', '2'],
    ['-7 % 3', '-1'],
    ['0.1 + 0.2', '0.3'],
    ['0.1 + 0.2 == 0.3', 'no'],
    ['true or false and false', 'yes'],
    ['true || false && false', 'yes'],
    ['1 < 2 == true', 'yes'],
    ['n > 1 && n <= 3', 'yes'],
    ['!false === true', 'yes'],
    ['not 1 == 2', 'yes'],
    ['n > 3 ? 1 : n > 2 ? 2 : 3', '2'],
    ["'a' + 1 + 2", 'a12'],
    ["1 + 2 + 'a'", '3a'],
    ['10 < 9', 'no'],
    ["'10' < '9'", 'yes'],
    ["'1' == 1", 'no'],
    ["'it is\\' ' + \"<b>\"", "it is' <b>"],
    ['list[0] + list[len(list) - 1]', '5'],
    ['word[1] + slice(word, 1)', 'bbc'],
    ["len('日本')", '2'],
    ['list', '3, 1, 2'],
    // A text is joined with the whole number and with true or false, as TypeScript joins it.
    ["'k-' + 0.123456789", 'k-0.123456789'],
    ["'on: ' + (n > 5)", 'on: false'],
    ["'all: ' + list", 'all: 3,1,2'],
    ["'k-' + 0.12345 == 'k-0.12345'", 'yes'],
  ]

  // Act
  const results = []
  for (const [formula] of cases)
    results.push([formula, await resultOf(formula)])

  // Assert
  assert.deepEqual(results, cases)
})

// Value: protects=the author who writes a rule with the listed functions; fails_when=a function gives another result than the reference file says, or a row and its place are read otherwise in a list that was picked or sorted; why_new=Cycle 0208; seam=an invented model of one formula
test('the functions of a formula give what the reference file says', async () => {
  // Arrange
  const cases: [string, string][] = [
    ['min(list) + max(4, n)', '5'],
    ['sum(list)', '6'],
    ['count(each(list, it > 1))', '2'],
    ['abs(-n) + floor(1.9) + ceil(1.1)', '6'],
    ['round(1234.5678, 2)', '1234.57'],
    ["fixed(2, 2) + ' ' + text(12)", '2.00 12'],
    ['pow(2, 10)', '1024'],
    ['range(2, 4)', '2, 3, 4'],
    ['len(range(3, 1))', '0'],
    ["join(slice(list, 0, 2), '-')", '3-1'],
    ["join(each(list, it > 1), '-')", 'true-false-true'],
    ['text(1 / 8 / 1000)', '0.000125'],
    // A sign outside the first plane is one sign for len, a place and slice, and two for TypeScript's length, as the reference file says.
    ["len('👍👍')", '2'],
    ['sortBy(list, -it)', '3, 2, 1'],
    ['pick(list, it > 1)', '3, 2'],
    ['all(list, it > 0)', 'yes'],
    // The name of the model is read inside a function of each item, and an item's own field before it.
    ['each(list, it * offset)', '3, 1, 2'],
    ['rows.at', '20, 30'],
    ['sortBy(rows, name)[0].at', '30'],
    // `row` and `last` are the places in the list at hand, not in the table the rows came from.
    ["each(pick(rows, name == 'a'), row + last)", '0'],
  ]

  // Act
  const results = []
  for (const [formula] of cases)
    results.push([formula, await resultOf(formula)])

  // Assert
  assert.deepEqual(results, cases)
})

// Value: protects=the reader who takes the number in a sentence for the result: beside a slider at 0.0004 stood “At a rate of 0”; fails_when=a result is shown as another number without a sign that says so, or a whole one, or one with the dust of a sum of decimals, gets that sign; why_new=review of 0.2.198: every number was cut to three decimals; seam=an invented model of one formula; no_claim=how many digits an author should show
test('a result is shown whole up to three decimals or six digits, and a longer one is rounded behind a sign that says so', async () => {
  // Arrange
  const cases: [string, string][] = [
    ['0.0004', '0.0004'],
    ['0.0000025 * n', '0.0000075'],
    ['0.12345', '0.12345'],
    ['1234.5', '1234.5'],
    ['1234567.125', '1234567.125'],
    ['123456789012345', '123456789012345'],
    ['12345678901234.5', '≈12345678901235'],
    ['1234567890123.5', '1234567890123.5'],
    ['-0.0015', '-0.0015'],
    ['0.1 * 3 - 0.3', '≈0.0000000000000000555'],
    ['0.7 + 0.1 + 0.2', '1'],
    ['1 / n', '≈0.333'],
    ['2 / 3000', '≈0.000667'],
    ['1 - 1 / 30000', '≈1'],
    ['1000 + 1 / n', '≈1000.333'],
    ['[0.5, 1 / n, n > 1]', '0.5, ≈0.333, yes'],
  ]

  // Act
  const results = []
  for (const [formula] of cases)
    results.push([formula, await resultOf(formula)])

  // Assert
  assert.deepEqual(results, cases)
})

// Value: protects=the reader of a model with small numbers, whose axis said 0, 0.001, 0.001, 0.002, 0.002; fails_when=two marks of an axis have one label, or a mark, an input or its range is shown as another number; why_new=review of 0.2.198; seam=an invented model of a sampling rate
test('the axis, the sentence and the control of a model with small numbers show the same number', async () => {
  // Arrange
  const rate = {
    ...calculating('1000000 * n'),
    inputs: [
      {
        type: 'number',
        id: 'n',
        label: 'Rate',
        min: 0.0001,
        max: 0.001,
        step: 0.0001,
        start: 0.0004,
      },
    ],
    show: [
      {
        type: 'timeline',
        from: 0,
        to: 'n * 5',
        lanes: [{ label: 'Rate', marks: { rows: '[n]', at: 'it' } }],
      },
    ],
    say: 'At a rate of {n}, {result} of a million are sent.',
    expect: [0.0001, 0.001].map((n) => ({ with: { n }, is: 'used > 0' })),
  }

  // Act
  const html = await drawn(rate)
  const marks = [...html.matchAll(/<text class="xp-scale"[^>]*>([^<]*)</g)]

  // Assert
  assert.equal(
    wordsIn(html, 'xp-say'),
    'At a rate of 0.0004, 400 of a million are sent.',
  )
  assert.equal(wordsIn(html, 'xp-given'), 'Rate: 0.0004')
  assert.deepEqual(
    marks.map(([, label]) => label),
    ['0', '0.0005', '0.001', '0.0015', '0.002'],
  )
  assert.match(html, /: at 0\.0004\. </)
})

// Value: protects=the learner who moves a control by its smallest step; fails_when=two values the control takes read alike, on the screen or for a screen reader, or its range names one number for both ends; why_new=review of 0.2.198; seam=an invented model with a fine step
test('two neighbouring values of an input never read alike', async () => {
  // Arrange
  const fine = {
    ...calculating('n'),
    inputs: [
      {
        type: 'number',
        id: 'n',
        label: 'Rate',
        min: 1000.0001,
        max: 1000.0003,
        step: 0.0001,
        start: 1000.0002,
      },
    ],
    expect: [1000.0001, 1000.0003].map((n) => ({
      with: { n },
      is: 'used > 0',
    })),
  }

  // Act
  const html = await drawn(fine)

  // Assert
  assert.equal(wordsIn(html, 'xp-given'), 'Rate: 1000.0002')
  assert.match(html, /Rate, 1000\.0001 to 1000\.0003 in steps of 0\.0001/)
})

// Value: protects=the learner of a model about identifiers or money in the smallest unit; fails_when=neighbouring whole numbers of an input read alike; why_new=review of 0.2.198; seam=an invented model with large whole numbers
test('two neighbouring large whole numbers of an input never read alike', async () => {
  // Arrange
  const large = {
    ...calculating('n'),
    inputs: [
      {
        type: 'number',
        id: 'n',
        label: 'Id',
        min: 1_000_000_000_000_000,
        max: 1_000_000_000_000_002,
        step: 1,
        start: 1_000_000_000_000_001,
      },
    ],
    expect: [1_000_000_000_000_000, 1_000_000_000_000_002].map((n) => ({
      with: { n },
      is: 'used > 0',
    })),
  }

  // Act
  const html = await drawn(large)

  // Assert
  assert.equal(wordsIn(html, 'xp-given'), 'Id: 1000000000000001')
  assert.match(html, /Id, 1000000000000000 to 1000000000000002/)
})

// Value: protects=the reader who would read a number that means nothing, and the browser of a page with an endless formula; fails_when=a division by zero, an overflow, a text taken for a number, a place outside a list or too much work gives a result instead of a refusal; why_new=Cycle 0208; seam=an invented model of one formula
test('a formula that gives no honest number, or needs too much work, is refused with the input that shows it', async () => {
  // Arrange
  const cases: [string, string][] = [
    ['1 / 0', 'A formula divides by zero.'],
    ['n % 0', 'A formula divides by zero.'],
    ['pow(10, 400)', 'A result is too large, or no number.'],
    ['pow(-1, 0.5)', 'A result is too large, or no number.'],
    ["'a' * 2", '* needs a number, not “a”.'],
    ['-list', '- needs a number, not a list of 3.'],
    ['n and true', 'A condition must be yes or no, not 3.'],
    ['!n == 1', 'A condition must be yes or no, not 3.'],
    ["n < 'a'", 'Cannot put 3 and “a” in order.'],
    [
      'list == list',
      'A whole list or row cannot be compared; compare its items.',
    ],
    ["rows[0] + ''", 'A whole row cannot be shown; name one of its columns.'],
    ['list[3]', 'There is no item 3 in a list of 3; the first one is 0.'],
    ['n.name', 'There is no “name” in 3.'],
    ['round(n, 9)', 'Digits are a whole number from 0 to 6, not 9.'],
    ['range(1, 600)', 'A list holds at most 512 items.'],
    [
      "join(each(range(1, 512), 'abcdef'), '')",
      'A text holds at most 2,000 characters.',
    ],
    [
      'sum(each(range(1, 512), sum(each(range(1, 512), it))))',
      'This model does too much work for one figure. Make its lists shorter.',
    ],
  ]

  // Act
  const results = []
  for (const [formula] of cases)
    results.push([formula, await resultOf(formula)])

  // Assert
  assert.deepEqual(
    results,
    cases.map(([formula, sentence]) => [
      formula,
      `“formula” values.result: with the start values and 2 more: ${sentence}`,
    ]),
  )
})

// Value: protects=the learner's page from code of a chat, and the chat that mistyped a formula; fails_when=a name of the language or of the page is reached from a formula, a formula without an end is taken, or the refusal does not say what is wrong; why_new=Cycle 0208; seam=an invented model of one formula
test('a formula that cannot be read, or calls what is not listed, is refused before anything is calculated', async () => {
  // Arrange
  const unknown = (name: string) =>
    `nothing is named “${name}”; there are n, list, word, offset, rows, used, result, name, at and, for each row, it, row, last, prev, next. A text stands in quotes: '${name}'.`
  const cases: [string, string][] = [
    ['1 +', 'ends too early: “1 +”.'],
    ['(1', 'misses “)” in “(1”.'],
    ['1 2', 'has “2” where it should end: “1 2”.'],
    ['n = 1', 'cannot read “= 1” in “n = 1”.'],
    ['n ? 1', 'misses “:” in “n ? 1”.'],
    ['n == not true', 'has “not” where a value belongs: “n == not true”.'],
    ['() + 1', 'has “)” where a value belongs: “() + 1”.'],
    ['`${n}`', 'cannot read “`${n}`” in “`${n}`”.'],
    ['('.repeat(30), `nests too deep: “${'('.repeat(30)}…”.`],
    [
      `${'n + '.repeat(60)}n`,
      'has 241 characters; at most 240 fit. Put a part of it into “values” or a column.',
    ],
    ['n\u0000', 'holds a control character; write plain text.'],
    ['globalThis', unknown('globalThis')],
    ['constructor', unknown('constructor')],
    ['__proto__', unknown('__proto__')],
    [
      'n.constructor',
      'no table has a column “constructor”; there are it, name, at.',
    ],
    ['min()', 'min takes 1 to 8 values, not 0.'],
    [
      'each(list)',
      'each takes a list and a formula for each item, as in each(list, it > 3).',
    ],
    [
      'fetch(1)',
      'there is no function “fetch”; there are min, max, sum, count, len, abs, floor, ceil, round, fixed, pow, range, slice, join, text, each, pick, sortBy, all.',
    ],
    [
      'toString()',
      'there is no function “toString”; there are min, max, sum, count, len, abs, floor, ceil, round, fixed, pow, range, slice, join, text, each, pick, sortBy, all.',
    ],
  ]

  // Act
  const results = []
  for (const [formula] of cases)
    results.push([formula, await resultOf(formula)])

  // Assert
  assert.deepEqual(
    results,
    cases.map(([formula, sentence]) => [
      formula,
      `“formula” values.result: ${sentence}`,
    ]),
  )
})

// Value: protects=the author who names a column as the language names something of its own; fails_when=such a name reads the object's own machinery instead of the author's value, or a name that no object can hold passes; why_new=Cycle 0208; seam=an invented model
test('names such as constructor hold the author’s own value, and names a formula cannot read are refused', async () => {
  // Arrange
  const named = {
    ...calculating('constructor + valueOf[0].toString'),
    lists: { constructor: 40 },
    tables: { valueOf: { from: '[n]', columns: { toString: 'it - 1' } } },
  }
  const withInputId = (id: string) => withValueAt(BELL_MODEL, 'inputs.0.id', id)
  const withColumn = (column: string) =>
    withValueAt(
      BELL_MODEL,
      'tables.presses.columns',
      JSON.parse(`{ "rings": "it", "isHeard": "true", "${column}": "1" }`),
    )

  // Act
  const calculated = wordsIn(await drawn(named), 'xp-say')
  const refused = []
  for (const record of [
    withInputId('wait-ms'),
    withInputId('or'),
    withColumn('__proto__'),
    withColumn('it'),
  ])
    refused.push(refusalsOf(await drawn(record))[0])

  // Assert
  assert.equal(calculated, '42')
  assert.deepEqual(refused, [
    '“bell-wait” inputs[0].id: “wait-ms” is no name a formula can read; use letters, digits and “_”, a letter first, at most 32.',
    '“bell-wait” inputs[0].id: “or” is a word of the formulas; take another name.',
    '“bell-wait” tables.presses.columns: “__proto__” is no name a formula can read; use letters, digits and “_”, a letter first, at most 32.',
    '“bell-wait” tables.presses.columns: “it” is a word of the formulas; take another name.',
  ])
})

/** Every combination of values for some inputs. */
const settingsOf = (
  values: Record<string, number[]>,
): Record<string, number>[] =>
  Object.entries(values).reduce<Record<string, number>[]>(
    (settings, [id, list]) =>
      settings.flatMap((setting) =>
        list.map((value) => ({ ...setting, [id]: value })),
      ),
    [{}],
  )

// Value: protects=the reader who changes an input and reads the result: the page calculates what the publisher checked; fails_when=the page script lacks a function or a constant, or gives other words than the publisher for the same inputs, in any of the five kinds; why_new=Cycle 0208; seam=the page script runs without a document, up to its last line; surviving=its work in a page (Reader DOM check)
test('the page script gives for every input the words the publisher prints for it', async () => {
  // Arrange: the script's own functions in a context that holds nothing else of this process.
  const { script } = await loadExplainerFamily('explainer-models.mjs')
  const lastLine = 'startModels(document);\n})();'
  assert.ok(script().endsWith(lastLine))
  const wordsInPage = runInNewContext(
    script().replace(
      lastLine,
      'return (record, inputs) => wordsOf(drawModel(JSON.parse(record), { ...startOf(JSON.parse(record)), inputs }));\n})();',
    ),
  ) as (record: string, inputs: Record<string, number>) => string
  const cases: [ExplainerRecord, Record<string, number[]>][] = [
    [BELL_MODEL, { wait: [0, 50, 200, 300, 500] }],
    [PRICE_MODEL, { visitors: [1, 9, 10, 20], fee: [0.5, 2, 9.5] }],
    [HALL_MODEL, { minute: [0, 1, 4, 10], come: [1, 2, 3] }],
    [WAITS_MODEL, { pause: [50, 150, 200, 300] }],
    [RULES_MODEL, { pause: [50, 150, 200, 300] }],
  ]

  // Act
  const different: string[] = []
  let compared = 0
  for (const [record, values] of cases)
    for (const inputs of settingsOf(values)) {
      const started = structuredClone(record)
      for (const input of started.inputs as { id: string; start: number }[])
        input.start = inputs[input.id] ?? input.start
      const html = await drawn(started)
      const printed = wordsOf(
        /<div class="xp-model"[^>]*>(.*)<\/div><p class="xp-basis">/s.exec(
          html,
        )?.[1] ?? html,
      )
      compared += 1
      if (printed !== wordsInPage(JSON.stringify(record), inputs))
        different.push(`${record.kind} ${JSON.stringify(inputs)}: ${printed}`)
    }

  // Assert
  assert.equal(compared, 37)
  assert.deepEqual(different, [])
})

// Value: protects=the reader who takes a small model for something that ran: it says what it is, where it comes from, what it leaves out and which inputs it takes, also without its script; fails_when=one of these is missing from the printed figure, or the figure prints a control that does nothing without the script; why_new=PRODUCT_GOAL.md, Explainer Patterns, Truth and Surfaces; seam=none
test('a small model is printed in its first state, says that it is not real execution and names its source, what it simplifies and its inputs', async () => {
  // Act
  const html = await drawn(...MODEL_RECORDS)
  const figures = html.split('</figure>').slice(0, 5)

  // Assert
  assert.deepEqual(
    figures.map((figure) => wordsIn(figure, 'xp-tag')),
    Array.from({ length: 5 }, () => 'Small model, not real execution'),
  )
  assert.deepEqual(
    figures.map((figure) => wordsIn(figure, 'xp-basis')),
    [
      'Built from src/bell.ts:4. Simplified: Four presses at fixed moments. Inputs: Wait, 0 to 500 ms in steps of 50.',
      'Built from src/price.ts:2. Simplified: Leaves out children. Inputs: Visitors, 1 to 20; Fee, 0.5 to 10 € in steps of 0.5.',
      'Built from src/hall.ts:3. Simplified: One visitor leaves each minute. Inputs: Time, 0 to 10 min; Visitors a minute, 1 to 3.',
      'Built from src/bell.ts:4. Simplified: Five presses with the same pause. Inputs: Pause, 50 to 300 ms in steps of 50.',
      'Built from src/bell.ts:4. Simplified: Ringing at once is not in the source and stands for comparison. Inputs: Pause, 50 to 300 ms in steps of 50.',
    ],
  )
  assert.deepEqual(
    figures.map((figure) => wordsIn(figure, 'xp-say')),
    [
      'The bell rings 2 times.',
      'They pay 18 €.',
      'After 0 minutes 2 are inside and 0 were sent away.',
      'The pause is 150 ms.',
      'The pause is 150 ms.',
    ],
  )
  assert.equal(wordsIn(figures[1]!, 'xp-prose'), '9 visitors pay 2 € each.')
  assert.equal(
    html.split(
      'To operate this figure, open this Wiki with the newest Codebook.',
    ).length - 1,
    5,
  )
  assert.doesNotMatch(html, /<(?:input|button|output|label)/)
  assert.doesNotMatch(html, /<[^>]*\s(?:style|on[a-z]+)=/)
})

// Value: protects=the reader who listens to the controls of a model whose input is called `title`; fails_when=the id of a control is one the figure has already, so its label belongs to the headline; why_new=review of 0.2.198; seam=the script in an invented page (its drawing alone); no_claim=ids of an article, which the publisher compares
test('the control of an input has an id that nothing else of its figure has', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-models.mjs')
  const record = {
    ...calculating('9 - title'),
    inputs: [
      {
        type: 'number',
        id: 'title',
        label: 'Title length',
        min: 1,
        max: 9,
        step: 1,
        start: 3,
      },
    ],
    show: [
      {
        type: 'bars',
        rows: '[result]',
        label: 'Left',
        size: 'it',
        text: '{it}',
      },
    ],
    tables: { rows: { rows: [{ name: 'a' }] } },
    values: { used: 'title', result: '9 - title' },
    expect: [1, 9].map((title) => ({ with: { title }, is: 'used > 0' })),
  }
  const html = await drawn(record)
  const ids = [...html.matchAll(/ id="([^"]*)"/g)].map(([, id]) => id)

  // Act: the slider as the page's script draws it, under the figure's id.
  const slider = runInNewContext(
    script().replace(
      'startModels(document);',
      'result = JSON.stringify(drawSlider({ id: "title", label: "Title length", min: 1, max: 9, step: 1, start: 3 }, { inputs: { title: 3 }, prefix: "codebook-explainer-7-formula", isRunning: false }));',
    ) + '\nresult',
    { result: '' },
  ) as string

  // Assert
  assert.ok(ids.includes('codebook-explainer-7-formula-title'))
  assert.match(slider, /"for":"codebook-explainer-7-formula-input-title"/)
  assert.match(slider, /"id":"codebook-explainer-7-formula-input-title"/)
})

// Value: protects=the reader who listens to a timeline instead of seeing it; fails_when=a mark or a span of a lane is drawn and not said, or said with another time; why_new=Cycle 0208; seam=an invented model
test('a timeline says for a screen reader what each of its lanes shows', async () => {
  // Act
  const html = await drawn(BELL_MODEL)
  const lanes = [
    ...html.matchAll(
      /<span class="xp-name">([^<]*)<\/span><span class="sr-only">([^<]*)<\/span>/g,
    ),
  ].map(([, name, said]) => `${name}${said}`)

  // Assert
  assert.deepEqual(lanes, [
    'Pressed: at 0 ms, at 100 ms, at 400 ms, at 450 ms. ',
    'Rings: ring 2 at 300 ms, ring 4 at 650 ms. ',
    'Waits: 200 ms 0 ms to 200 ms, 200 ms 100 ms to 300 ms, 200 ms 400 ms to 600 ms, 200 ms 450 ms to 650 ms. ',
  ])
})

// Value: protects=the reader who compares lengths between the figures of Small Multiples or of two mechanisms; fails_when=each case gets a scale of its own, so equal lengths mean different amounts; why_new=Cycle 0208; seam=invented models whose cases differ in their longest amount
test('all cases of a figure are drawn over one scale', async () => {
  // Act
  const html = await drawn(WAITS_MODEL, RULES_MODEL)
  const cases = html.split('<div class="xp-case">').slice(1)
  const names = cases.map((part) => wordsIn(part, 'xp-case-name'))
  const widths = cases.map(
    (part) => /<rect class="xp-shape" [^>]*?width="([^"]*)"/.exec(part)?.[1],
  )

  // Assert
  assert.deepEqual(names, [
    '100 ms: 5',
    '200 ms: 1',
    '300 ms: 1',
    'Waits: 1',
    'Rings at once: 5',
  ])
  assert.deepEqual(widths, ['16.667%', '33.333%', '50%', '20%', '100%'])
})

// Value: protects=the reader of a rule the author got wrong: what the author worked out from the source is compared with the model; fails_when=a result that does not come out is accepted, one that compares nothing counts, or two results for the same inputs count as two; why_new=Cycle 0208; seam=invented models
test('a model whose worked-out results do not come out, or compare nothing, is refused with what it gives', async () => {
  // Arrange
  const [first] = BELL_MODEL.expect
  const withExpected = (...expect: unknown[]) => ({ ...BELL_MODEL, expect })

  // Act
  const refusals = []
  for (const record of [
    withExpected(first, { with: { wait: 0 }, is: 'count == 3' }),
    withExpected(first, { with: { wait: 0 }, is: 'wait == 0' }),
    withExpected(first, { with: {}, is: 'count == 2' }),
    withExpected(first, { with: { pause: 0 }, is: 'count == 4' }),
    withExpected(first, { with: { wait: 25 }, is: 'count == 4' }),
    withExpected(first),
    {
      ...RULES_MODEL,
      expect: [
        { with: { rule: 'never' }, is: 'count == 1' },
        RULES_MODEL.expect[1],
      ],
    },
  ])
    refusals.push(refusalsOf(await drawn(record)))

  // Assert
  assert.deepEqual(refusals, [
    [
      '“bell-wait” expect[1].is: “count == 3” is not true with wait 0: count is 4. Correct the formulas so that they do what the source does, or this result if you worked it out wrongly.',
    ],
    [
      '“bell-wait” expect[1].is: “wait == 0” reads no table and no value of this model, so it compares nothing.',
    ],
    [
      '“bell-wait” expect: needs results for at least two different inputs; take one at an end of a range.',
    ],
    [
      '“bell-wait” expect[1].with: “pause” is no input.',
      '“bell-wait” expect: needs results for at least two different inputs; take one at an end of a range.',
    ],
    ['“bell-wait” expect[1].with.wait: must be 0 to 500 ms in steps of 50.'],
    ['“bell-wait” expect: has 1 items; write 2 to 12.'],
    ['“rules” expect[0].with.rule: must be one of quiet, once.'],
  ])
})

// Value: protects=the reader who moves an input to its end, or two of them; fails_when=a model that cannot be drawn there is published, or the refusal does not name the inputs that show it; why_new=Cycle 0208; seam=invented models that fail only at an end
test('each input is tried at both of its ends, alone and together with the others', async () => {
  // Arrange
  const failing = (formula: string) => ({
    ...PRICE_MODEL,
    values: { ...PRICE_MODEL.values, failing: formula },
  })

  // Act
  const refusals = []
  for (const record of [
    failing('1 / (visitors - 1)'),
    failing('1 / (visitors - 20)'),
    // 20 visitors and a fee of 10 meet only where both stand at their upper end.
    failing('1 / (visitors + fee - 30)'),
    withValueAt(BELL_MODEL, 'show.0.to', 900),
  ])
    refusals.push(refusalsOf(await drawn(record)))

  // Assert
  assert.deepEqual(refusals, [
    [
      '“group-price” values.failing: with visitors 1 and 2 more: A formula divides by zero.',
    ],
    [
      '“group-price” values.failing: with visitors 20 and 2 more: A formula divides by zero.',
    ],
    [
      '“group-price” values.failing: with visitors 20, fee 10: A formula divides by zero.',
    ],
    [
      '“bell-wait” show[0]: with wait 500: A time of 950 lies outside the timeline, 0 to 900.',
    ],
  ])
})

// Value: protects=the chat that corrects a record in one more try; fails_when=a field of a wrong form hides a wrong name, a wrong citation or another field; why_new=Cycle 0208; seam=an invented model with four mistakes
test('a refusal names the wrong forms, names and citations of a model at once', async () => {
  // Arrange
  const record = structuredClone(BELL_MODEL) as ExplainerRecord &
    typeof BELL_MODEL
  record.sources[0]!.line = 2
  record.values.count = 'count(presses.isHerd)'
  record.show[0]!.lanes[0]!.label = 'x'.repeat(41)
  Object.assign(record.inputs[0]!, { colour: 'red' })

  // Act
  const refusals = refusalsOf(await drawn(record))

  // Assert
  assert.deepEqual(refusals, [
    '“bell-wait” inputs[0].colour: is no field here; the fields are type, id, label, min, max, step, start, unit.',
    '“bell-wait” show[0].lanes[0].label: has 41 characters beside its formulas; at most 40 fit.',
    '“bell-wait” sources[0].line: src/bell.ts:2 does not hold the piece in “has”. It stands on line 1, 4.',
    '“bell-wait” values.count: no table has a column “isHerd”; there are it, rings, isHeard.',
  ])
})

/** A record with several places replaced, each given by its path. */
const changed = (
  record: ExplainerRecord,
  changes: Record<string, unknown>,
): ExplainerRecord =>
  Object.entries(changes).reduce(
    (copy, [path, value]) => withValueAt(copy, path, value),
    record,
  )

// Value: protects=the reader who sees beside each bar what it stands for, not `it == -1 ? '…' : text(it)`; fails_when=a formula in a text that only braces calculate is published as words; why_new=Cycle 0211 (an ordinary chat wrote it so, and the page showed it); seam=the chat's own record over its cited lines
test('the text a chat wrote as a formula without braces is refused with the text that works, and that text shows the page numbers', async () => {
  // Arrange
  const publish = (record: ExplainerRecord): Promise<string> =>
    outcomeOf([record], { version: 2, sources: PAGE_NUMBERS_SOURCES })

  // Act
  const refusal = await publish(PAGE_NUMBERS_MODEL)
  const corrected = await publish(
    changed(PAGE_NUMBERS_MODEL, {
      'show.1.text': "{it == -1 ? '…' : text(it)}",
      'inputs.1.start': 6,
    }),
  )

  // Assert
  assert.equal(
    refusal,
    '1 place in the figures (explainers) must be corrected:\n- “invoice-pages” show[1].text: is a formula, but here it stays the text it is; write it in braces: "{it == -1 ? \'…\' : text(it)}".',
  )
  assert.deepEqual(
    [...corrected.matchAll(/class="xp-amount">([^<]*)</g)].map(
      ([, words]) => words,
    ),
    ['1', '…', '5', '6', '7', '…', '12'],
  )
})

// Value: protects=the reader of a sentence, a name or a mark of a small model; fails_when=a formula by its form is published as words in one of the fields a chat can take for a formula, or the refusal does not say how to write it there; why_new=Cycle 0211; seam=an invented model, one field changed at a time
test('a formula that would be shown as words is refused in every text of a small model, with how to write it there', async () => {
  // Arrange
  const texts: [record: ExplainerRecord, place: string, text: string][] = [
    [BELL_MODEL, 'say', "count == 1 ? 'It rings once.' : 'It rings.'"],
    [BELL_MODEL, 'show.0.lanes.1.marks.text', 'it'],
    [BELL_MODEL, 'show.0.lanes.1.marks.text', 'fixed(rings, 1)'],
    [BELL_MODEL, 'show.0.lanes.1.marks.text', 'presses[row].rings'],
    [BELL_MODEL, 'show.0.lanes.1.marks.text', '=text(it + wait)'],
    [BELL_MODEL, 'show.0.lanes.0.label', "wait == 0 ? 'At once' : 'Later'"],
    [WAITS_MODEL, 'cases.values.0.label', "count > 1 ? 'Often' : 'Once'"],
    [BELL_MODEL, 'inputs.0.unit', "wait?'a':'b'"],
    [
      BELL_MODEL,
      'simplifies',
      'Four presses, {len(times) - count} of them unheard.',
    ],
    [BELL_MODEL, 'point', 'It rings {count * 2} times.'],
    [BELL_MODEL, 'lists.note', "wait == 0 ? 'at once' : 'later'"],
    [calculating('n'), 'tables.rows.rows.0.at', 'n > 2 ? 20 : 0'],
  ]

  // Act
  const refusals: string[] = []
  for (const [record, place, text] of texts)
    refusals.push(
      ...refusalsOf(await drawn(changed(record, { [place]: text }))),
    )

  // Assert
  assert.deepEqual(refusals, [
    "“bell-wait” say: is a formula, but here it stays the text it is; write it in braces: \"{count == 1 ? 'It rings once.' : 'It rings.'}\".",
    '“bell-wait” show[0].lanes[1].marks.text: is a formula, but here it stays the text it is; write it in braces: "{it}".',
    '“bell-wait” show[0].lanes[1].marks.text: is a formula, but here it stays the text it is; write it in braces: "{fixed(rings, 1)}".',
    '“bell-wait” show[0].lanes[1].marks.text: is a formula, but here it stays the text it is; write it in braces: "{presses[row].rings}".',
    '“bell-wait” show[0].lanes[1].marks.text: is a formula, but here it stays the text it is; write it in braces: "{text(it + wait)}".',
    "“bell-wait” show[0].lanes[0].label: is a formula, but here it stays the text it is; write it in braces: \"{wait == 0 ? 'At once' : 'Later'}\".",
    "“waits” cases.values[0].label: is a formula, but here it stays the text it is; write it in braces: \"{count > 1 ? 'Often' : 'Once'}\".",
    '“bell-wait” inputs[0].unit: is a formula, but here it stays the text it is; write plain words, because only the texts of “show”, “say” and “cases” calculate.',
    '“bell-wait” simplifies: holds the formula {len(times) - count}, but here it stays the text it is; write plain words, because only the texts of “show”, “say” and “cases” calculate.',
    '“bell-wait” point: holds the formula {count * 2}, but here it stays the text it is; write plain words, because only the texts of “show”, “say” and “cases” calculate.',
    '“bell-wait” lists.note: is a formula, but here it stays the text it is; write it under “values”, whose formulas are calculated.',
    '“formula” tables.rows.rows[0].at: is a formula, but here it stays the text it is; begin it with “=”: "=n > 2 ? 20 : 0".',
  ])
})

// Value: protects=the chat whose label is a word, a condition or a piece of code that happens to use the model's own names; fails_when=such a text is taken for a forgotten formula and refused; why_new=Cycle 0211; seam=an invented model whose names are ordinary words
test('an ordinary text with signs or with names of the model is shown as it is written', async () => {
  // Arrange: “wait”, “count”, “times”, “presses”, “rings” and the words of a row are names a formula could read.
  const labels = [
    'wait',
    'last',
    'wait + times',
    'count / 2',
    'wait >= 200',
    'times and rings',
    'not times',
    'row.rings',
    'len(times)',
    'Really? wait : count',
    'fetchTimes(wait)',
    'Rings: 1 - 4',
  ]
  const marks = ['ring', 'wait', 'last', '= count', 'wait - 100', '+1', '?']
  const others: Record<string, string> = {
    point: 'const {count} = presses, or /bells/{count}: a pause lets it ring.',
    title: 'wait >= 200',
    simplifies: 'it + wait is the moment of a ring, in {count} at most.',
    'inputs.0.label': 'wait - 100',
    'lists.note': 'wait + 100',
  }
  const place = 'show.0.lanes.0'

  // Act
  const outcomes: string[] = []
  for (const label of labels)
    outcomes.push(
      wordsOf(await drawn(changed(BELL_MODEL, { [`${place}.label`]: label }))),
    )
  for (const text of marks)
    outcomes.push(
      wordsOf(
        await drawn(changed(BELL_MODEL, { [`${place}.marks.text`]: text })),
      ),
    )
  const withOthers = wordsOf(await drawn(changed(BELL_MODEL, others)))

  // Assert
  assert.deepEqual(
    [...labels, ...marks].filter(
      (text, index) =>
        !outcomes[index]?.includes('Small model, not real execution') ||
        !outcomes[index].includes(text),
    ),
    [],
  )
  assert.match(withOthers, /Small model, not real execution/)
})

// Value: protects=the reader who meets an input with an end that cannot be reached, a slider that changes nothing, or a figure of another kind than its name; fails_when=a record that breaks a rule of the reference file is drawn, or the refusal does not name its place; why_new=Cycle 0208; seam=invented models, each with one change
test('a model that breaks a rule of its kind is refused, naming the place', async () => {
  // Arrange
  const { cases: _cases, ...withoutCases } = WAITS_MODEL
  const records: ExplainerRecord[] = [
    changed(BELL_MODEL, { 'inputs.0.min': 500 }),
    changed(BELL_MODEL, { 'inputs.0.max': 520 }),
    changed(BELL_MODEL, { 'inputs.0.start': 210 }),
    changed(BELL_MODEL, { 'inputs.0.step': 0.1 }),
    changed(BELL_MODEL, { 'inputs.0.max': JSON.parse('1e999') }),
    changed(BELL_MODEL, { 'inputs.0.type': 'date' }),
    changed(BELL_MODEL, { 'inputs.0.type': 'clock' }),
    changed(BELL_MODEL, {
      'inputs.1': { ...BELL_MODEL.inputs[0], id: 'idle' },
    }),
    changed(BELL_MODEL, { 'lists.times.1': JSON.parse('1e999') }),
    changed(BELL_MODEL, { 'values.times': '1' }),
    changed(BELL_MODEL, { 'values.count': 'count' }),
    changed(BELL_MODEL, { 'tables.presses.rows': [{ at: 1 }] }),
    changed(BELL_MODEL, {
      'show.0.lanes.0.spans': BELL_MODEL.show[0]!.lanes[2]!.spans,
    }),
    changed(BELL_MODEL, { 'show.0.lanes.1.marks.tone': "'red'" }),
    changed(BELL_MODEL, { say: 'It rings {count' }),
    changed(BELL_MODEL, { cases: WAITS_MODEL.cases }),
    changed(PRICE_MODEL, { 'show.0.text': '{visitors} visitors come.' }),
    changed(PRICE_MODEL, { 'say.1.when': 'saved == 0' }),
    changed(PRICE_MODEL, { 'show.1.to': 100 }),
    changed(HALL_MODEL, { 'inputs.0.type': 'number' }),
    changed(HALL_MODEL, { 'inputs.0.step': 0.01 }),
    changed(HALL_MODEL, {
      'show.1': { type: 'prose', text: 'It is {minute}.' },
    }),
    withoutCases,
    changed(WAITS_MODEL, { 'cases.values.1.is': 100 }),
    changed(WAITS_MODEL, { 'cases.values': WAITS_MODEL.cases.values.slice(1) }),
    changed(RULES_MODEL, { 'values.count': 'pause' }),
  ]

  // Act
  const refusals = []
  for (const record of records)
    refusals.push(refusalsOf(await drawn(record))[0])

  // Assert
  assert.deepEqual(refusals, [
    '“bell-wait” inputs[0]: needs min below max and a step above 0.',
    '“bell-wait” inputs[0].max: is not reached from 0 in steps of 50.',
    '“bell-wait” inputs[0].start: must be 0 to 500 ms in steps of 50.',
    '“bell-wait” inputs[0].step: makes more than 2000 steps; take a larger one.',
    '“bell-wait” inputs[0].max: must be a number.',
    '“bell-wait” inputs[0]: needs a “type”, one of number, clock.',
    '“bell-wait” inputs[0].type: only a “simulation” has a clock; write “number”.',
    '“bell-wait” inputs[1]: no formula reads “idle”, so it changes nothing.',
    '“bell-wait” lists.times: must be a number, a text, true, false or a list of these.',
    '“bell-wait” times: is the name of two things; every input, list, table and value needs its own.',
    '“bell-wait” values.count: with the start values and 2 more: “count” needs itself (count → count).',
    '“bell-wait” tables.presses: needs either “from” (a formula that gives a list) or “rows” (a written list).',
    '“bell-wait” show[0].lanes[0]: needs either “marks” or “spans”.',
    '“bell-wait” show[0]: with the start values and 2 more: A tone is one of good, bad, hot, dim or an empty text, not “red”.',
    '“bell-wait” say: has a brace without its other one; a formula stands in {…}, and {{ shows a brace.',
    '“bell-wait” cases: is no field here; the fields are id, kind, title, point, sources, simplifies, inputs, lists, tables, values, show, say, expect.',
    '“group-price” inputs[1]: stands nowhere in the sentence; write {fee} where its number belongs.',
    '“group-price” say[1].when: must be left out: the last line stands when no other fits.',
    '“group-price” show[1]: with visitors 20, fee 10: A bar of 200 is longer than “to”, 100.',
    '“hall-fills” inputs: needs exactly one of the type “clock”: the time the reader lets run.',
    '“hall-fills” inputs[0].step: makes more than 240 steps; take a larger one.',
    '“hall-fills” show: needs the clock outside of the sentences: its control holds the Run button. Say its time in “say” instead of {minute}.',
    '“waits” cases: is missing.',
    '“waits” cases.values: gives two cases the same “is”; each needs its own.',
    '“waits” cases.values: has 2 items; write 3 to 12.',
    '“rules” cases.id: no formula reads “rule”, so every case is the same.',
  ])
})

// Value: protects=the reader of a page whose record was written to become markup or script; fails_when=an object that looks like a drawn element is taken in any field of any small model, nested ones included; why_new=Cycle 0208; seam=none
test('an object that imitates a drawn element is refused in every field of every small model', async () => {
  // Arrange
  const forged = { tag: 'button', attributes: { id: 'x' }, children: ['Run'] }
  const cases = MODEL_RECORDS.flatMap((record) =>
    // The id is checked first, before a record is read at all.
    placesOf(record)
      .filter((path) => path !== 'id')
      .map((path) => ({ record, path })),
  )

  // Act
  const taken: string[] = []
  for (const { record, path } of cases) {
    const outcome = await outcomeOf([withValueAt(record, path, forged)], {
      contentHtml: slotsOf([record]),
      version: 2,
      sources: MODEL_SOURCES,
    })
    if (refusalsOf(outcome)[0]?.startsWith(`“${record.id}” `) !== true)
      taken.push(`${record.kind} ${path}: ${outcome.slice(0, 80)}`)
  }

  // Assert
  assert.equal(cases.length, 205)
  assert.deepEqual(taken, [])
})

// Value: protects=the learner on whose reader's origin a page runs: no word of a record becomes an element, an attribute or a script; fails_when=a text, a constant, a name of a case or a result of a formula reaches the page unescaped, also inside the record the page carries; why_new=Cycle 0208; seam=none
test('markup in a text, a constant or a result of a small model is shown as text', async () => {
  // Arrange
  const attack = '</script><img src=x onerror="alert(1)">\'&amp;'
  const model = changed(WAITS_MODEL, {
    title: attack,
    point: attack,
    simplifies: attack,
    'inputs.0.label': attack.slice(0, 40),
    'inputs.0.unit': '<b>"',
    lists: { attack },
    'cases.values.0.label': '{attack}',
    'show.0.lanes.0.label': '{slice(attack, 0, 30)}',
    'show.0.unit': "<i>'",
    say: "{attack + '<svg onload=alert(2)>'}{{<b>}}",
  })

  // Act
  const html = await drawn(model)
  const record = /data-model="([^"]*)"/.exec(html)?.[1]

  // Assert
  assert.equal(wordsIn(html, 'xp-say'), `${attack}<svg onload=alert(2)>{<b>}`)
  assert.equal(wordsIn(html, 'xp-case-name'), attack)
  assert.doesNotMatch(html, /<(?:img|script|\/script)|<svg onload|<i>/)
  assert.equal(html.replace(/="[^"]*"/g, '').match(/<[a-z]+[^>]*\son/g), null)
  assert.equal(JSON.parse(wordsOf(record ?? '')).lists.attack, attack)
})

// Value: protects=a possible secret of the learner's source: a formula puts no hidden value together; fails_when=harmless pieces of a record are joined to a hidden value of a file any figure of the page names, in the first state, at an end of an input or in one case, and published; why_new=Cycle 0208; seam=the real search for secrets; no_claim=a value put together only between the ends of an input
test('a formula that puts a hidden value together is refused with the place alone, in every state that is tried and also when only another figure of the page names the file', async () => {
  // Arrange: a value of one word, and one with the signs that separate values.
  const sources = {
    'src/bell.ts': [
      "const bellToken = 'guest-list-7'",
      ...MODEL_SOURCES['src/bell.ts']!.slice(1, 4),
      "const password = 'p4ss;w0rd=9'",
    ],
    'src/price.ts': MODEL_SOURCES['src/price.ts']!,
  }
  const drawnWith = (...records: ExplainerRecord[]) =>
    outcomeOf(records, { version: 2, sources })
  const model = {
    ...BELL_MODEL,
    sources: [{ ...BELL_MODEL.sources[0], line: 4 }],
  }
  const guest = "{'guest-' + 'list-7'}"

  // Act
  const refusals = []
  for (const records of [
    [{ ...model, say: `It is ${guest}.` }],
    [{ ...model, say: "It is {join(['p4ss;w0', 'rd=9'], '')}." }],
    [{ ...model, say: "It is {join(['p4ss', 'w0rd=9'], ';')}." }],
    [
      {
        ...model,
        say: [
          { when: 'wait == 500', text: `It is ${guest}.` },
          { text: 'It is {count}.' },
        ],
      },
    ],
    [{ ...PRICE_MODEL, say: `It is ${guest}.` }, model],
    [changed(WAITS_MODEL, { 'cases.values.2.label': guest })],
    [{ ...model, say: 'It is guest-list-7.' }],
  ])
    refusals.push(refusalsOf(await drawnWith(...records))[0])

  // Assert
  const hides = (place: string, line: number) =>
    `${place} repeats a text that Codebook hides on line ${line} of src/bell.ts, because it can be a secret. Say or cite something else.`
  assert.deepEqual(refusals, [
    hides('“bell-wait” what the figure shows', 1),
    hides('“bell-wait” what the figure shows', 5),
    // A part from a sign to a sign counts as a value itself.
    hides('records[0].say', 5),
    hides('“bell-wait” what the figure shows', 1),
    hides('“group-price” what the figure shows', 1),
    hides('“waits” what the figure shows', 1),
    hides('records[0].say', 1),
  ])
})

// Value: protects=the author of a small model beside a file that hides an ordinary word: Codebook's own words are nothing the author could change; fails_when=the label of every model, or the word for an empty lane, is compared with what the file hides; why_new=Cycle 0208; seam=the real search for secrets
test('the words Codebook itself writes into a model are not compared with what a file hides', async () => {
  // Arrange: at a wait of 500 no press is heard in the lane that shows one.
  const sources = {
    'src/bell.ts': [
      ...MODEL_SOURCES['src/bell.ts']!,
      '<Input data-token={id} type="execution" name="nothing" value="Simplified" />',
    ],
  }
  const model = withValueAt(BELL_MODEL, 'show.0.lanes.1.marks.when', 'wait < 0')

  // Act
  const outcome = await outcomeOf([model], { version: 2, sources })
  const repeated = await outcomeOf([{ ...model, say: 'It is an execution.' }], {
    version: 2,
    sources,
  })

  // Assert
  assert.match(outcome, /^<figure class="codebook-explainer"/)
  assert.deepEqual(refusalsOf(repeated), [
    'records[0].say repeats a text that Codebook hides on line 6 of src/bell.ts, because it can be a secret. Say or cite something else.',
  ])
})

// Value: protects=the Wiki of a team whose other member has an older Codebook: it knows version 1 alone and keeps a figure of version 2 with a notice; fails_when=a small model is published under version 1, where an older Codebook refuses the whole page; why_new=Cycle 0208; seam=none; surviving=an older publisher's own reading (compared by hand in Cycle 0208)
test('a small model needs version 2 of the page’s field, and the figures of version 1 stay as they are', async () => {
  // Act
  const underFirst = await outcomeOf([BELL_MODEL], {
    version: 1,
    sources: MODEL_SOURCES,
  })

  // Assert
  assert.deepEqual(refusalsOf(underFirst), [
    '“bell-wait” kind: “live-figure” needs "version": 2 in explainers.',
  ])
})

// Value: protects=the learner who did not press anything; fails_when=the script of the small models builds an element another way than from its closed lists, or starts a second timer; why_new=Cycle 0208; seam=the script's text; surviving=what it does in a page (Reader DOM check)
test('the script of the small models builds elements only from closed lists and has one timer, the clock a reader starts', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-models.mjs')

  // Act
  const text = script()

  // Assert
  assert.deepEqual(
    text.match(/create(?:Element|ElementNS|TextNode)\([^)]*\)/g),
    [
      'createTextNode(node)',
      "createElementNS('http://www.w3.org/2000/svg', node.tag)",
      'createElement(node.tag)',
    ],
  )
  assert.equal(text.match(/setInterval\(/g)?.length, 1)
})
