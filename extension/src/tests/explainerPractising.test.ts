import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { outcomeOf, withValueAt } from './utils/explainerOutcomeOf'
import type { ExplainerRecord } from './utils/explainerRecords'
import { loadExplainerFamily } from './utils/loadExplainerFamily'
import {
  ALARM_SOURCES,
  ARM_PROBLEM,
  ARM_STORY,
  RING_QUIZ,
  RING_SCENES,
} from './utils/practiseRecords'

/** Draws a record into a page of the invented project, or answers the refusal. */
const drawn = (
  record: ExplainerRecord,
  sources: Record<string, string[]> = ALARM_SOURCES,
): Promise<string> => outcomeOf([record], { version: 3, sources })

/** The sentences of a refusal, each without its bullet, or `drawn` for a figure Codebook took. */
const refusalsOf = (outcome: string): string[] =>
  outcome.startsWith('<')
    ? ['drawn']
    : outcome
        .split('\n- ')
        .slice(1)
        .map((sentence) => sentence.trim())

/** The text a reader sees in a piece of markup, its white space as single spaces. */
const textOf = (html: string): string =>
  html
    .replaceAll('<wbr>', '')
    .replace(/<[^>]*>/g, ' ')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replace(/\s+/g, ' ')
    .trim()

/** What stands before and in the closed part of a figure. */
const partsOf = (html: string): { before: string; behind: string } => {
  const [before = '', behind = ''] = html.split('<details')
  return { before: textOf(before), behind: textOf(`<details${behind}`) }
}

/** The lines of a Parsons Problem as they are printed: the place each has in the source, and its words with their indentation. */
const printedPieces = (html: string): { place: number; words: string }[] =>
  [
    ...html.matchAll(
      /<li data-piece="(\d+)" data-set="\d+">.*?<code>(.*?)<\/code>/gs,
    ),
  ].map(([, place, words]) => ({ place: Number(place), words: words ?? '' }))

// Value: protects=the learner who answers for themselves; fails_when=the reason, the right answer or its line can be read before the choice, or the order of the answers gives the right one away; why_new=Cycle 0211 (goal version 20: the answer comes after the learner's own); seam=the invented project's lines; surviving=what a press shows (Reader DOM check)
test('a Quiz stands on the page with its code, its question and its answers by size, and keeps the reason, the right answer and its line in a closed part', async () => {
  // Act
  const html = await drawn(RING_QUIZ)
  const { before, behind } = partsOf(html)

  // Assert
  assert.equal(
    before,
    'When nobody picks up src/alarm.ts:11–17 export function ring(times) { for (let call = 0; call < 3; call += 1) { if (phone.answers(call)) return call siren.sound(call) } return -1 } How often does the siren sound when nobody answers the phone? A 2 times B 3 times C 10 times',
  )
  assert.ok(
    behind.startsWith(
      'Show the answer B is right. The count begins with 0 and stops before 3. Reasoning phone.answers never says yes src/alarm.ts:12 A is not right. It would with a count that begins with 1. Reasoning many counts do C is not right. Nothing here counts to ten.',
    ),
    behind,
  )
  assert.ok(html.includes('<details class="xp-behind">'))
  assert.doesNotMatch(html, /xp-lit/)
})

// Value: protects=the learner who opens a Wiki that a newer Codebook wrote; fails_when=the notice for a Quiz or a Parsons Problem that this version cannot draw shows its answer, or a figure of another kind loses its sentence; why_new=review of Cycle 0211: `point` stood under the title; seam=a field no version has
test('the notice of a Quiz or a Parsons Problem that only a newer Codebook draws keeps the answer to itself, and that of another kind shows its sentence', async () => {
  // Arrange
  const newer = (record: ExplainerRecord): Promise<string> =>
    outcomeOf([{ ...record, hint: 'new' }], {
      version: 99,
      sources: ALARM_SOURCES,
    })

  // Act
  const notices = [
    await newer(RING_QUIZ),
    await newer(ARM_PROBLEM),
    await newer(RING_SCENES),
  ].map(textOf)

  // Assert
  assert.deepEqual(notices, [
    'When nobody picks up Quiz: this figure needs a newer Codebook.',
    'Arming the alarm Parsons Problem: this figure needs a newer Codebook.',
    'How the alarm calls The siren gets louder until somebody answers. Scene Player: this figure needs a newer Codebook.',
  ])
})

// Value: protects=the learner whose question shows no code; fails_when=the line that proves the answer is only named and not shown behind it, or it stands before the choice; why_new=Cycle 0211; seam=none
test('a Quiz without a piece of code, or about another piece, shows the proving line behind the answers', async () => {
  // Arrange
  const { code: _code, ...withoutCode } = RING_QUIZ

  // Act
  const alone = partsOf(await drawn(withoutCode))
  const elsewhere = partsOf(
    await drawn({
      ...RING_QUIZ,
      code: { path: 'src/siren.ts', line: 1, endLine: 3 },
    }),
  )

  // Assert
  for (const { before, behind } of [alone, elsewhere]) {
    assert.equal(before.includes('call < 3'), false)
    assert.ok(behind.includes('src/alarm.ts:12 for (let call = 0; call < 3;'))
  }
})

// Value: protects=the learner of a quiz with two right answers or with the answer in its title, and the chat whose true question only looks like that; fails_when=an answer stands twice, or the whole right answer can be read above the choice, or a question that names all its answers is refused; why_new=Cycle 0211; seam=none
test('a Quiz that repeats an answer or says the right one before the choice is refused, and a question that names all its answers is drawn', async () => {
  // Arrange
  const long = {
    ...RING_QUIZ,
    right: { ...RING_QUIZ.right, text: 'It sounds three times.' },
  }

  // Act
  const twice = await drawn(withValueAt(RING_QUIZ, 'wrong.1.text', '10 TIMES.'))
  const right = await drawn(withValueAt(RING_QUIZ, 'wrong.0.text', '3  times'))
  const told = await drawn({ ...long, title: 'Why it sounds three times' })
  const asked = await drawn({
    ...long,
    question: 'Is it true that it sounds three times, or 2 times, or 10 times?',
  })
  const short = await drawn({ ...RING_QUIZ, title: 'Not always 3 times' })

  // Assert
  assert.deepEqual(refusalsOf(twice), [
    '“ring-count” wrong[1].text: repeats wrong[0].text.',
  ])
  assert.deepEqual(refusalsOf(right), [
    '“ring-count” wrong[0].text: is the right answer. Write only answers that are wrong.',
  ])
  assert.deepEqual(refusalsOf(told), [
    '“ring-count” title: holds the right answer, which the reader would read before the choice. Say only what is asked.',
  ])
  assert.deepEqual(refusalsOf(asked), ['drawn'])
  assert.deepEqual(refusalsOf(short), ['drawn'])
})

// Value: protects=the learner who puts the lines right; fails_when=the lines are printed in the order of the source or of the record, lose their indentation, carry the number of their line, or the reason of a line stands before the answer; why_new=Cycle 0211; seam=the invented project's lines
test('a Parsons Problem prints real lines in a mixed order without their numbers, and keeps their order and reasons in a closed part', async () => {
  // Arrange: a line inside a loop shows its indentation.
  const { anyOrder: _anyOrder, ...problem } = ARM_PROBLEM
  const loop = {
    ...problem,
    code: { path: 'src/alarm.ts', line: 11, endLine: 17 },
    pieces: [12, 13, 14, 16].map((line) => ({
      line,
      has: ALARM_SOURCES['src/alarm.ts']![line - 1]!.trim(),
      why: `Reason ${line}.`,
    })),
  }

  // Act
  const html = await drawn(ARM_PROBLEM)
  const again = await drawn(ARM_PROBLEM)
  const { before, behind } = partsOf(html)
  const nested = printedPieces(await drawn(loop)).toSorted(
    (one, other) => one.place - other.place,
  )

  // Assert
  assert.equal(again, html)
  assert.deepEqual(
    printedPieces(html).map(({ place }) => place),
    [4, 2, 1, 3, 0],
  )
  assert.doesNotMatch(before, /line \d|armed only|needs only the house/)
  assert.equal(
    behind.split(' Checked against')[0],
    'Show the right order The house is armed only after everything that can stop it. 1 const doors = await house.doors() It needs only the house. line 2 2 const windows = await house.windows() It needs the house and nothing else. line 3 3 const open = [...doors, ...windows].filter(isOpen) It joins doors and windows, so both are there. line 4 Reasoning the spread needs two lists 4 if (open.length > 0) return open It reads the list of open things. line 5 5 house.isArmed = true Nothing may be open now. line 7 Lines 2 and 3 may stand in any order among themselves. Reasoning the house only answers what is open',
  )
  assert.deepEqual(
    nested.map(({ words }) => words),
    [
      'for (let call = 0; call &lt; 3; call += 1) {',
      '  if (phone.answers(call)) return call',
      '  siren.sound(call)',
      'return -1',
    ],
  )
})

// Value: protects=the learner who would be told that a solved problem is the task; fails_when=for some lines the mixed order is already right, also when two of them may change places; why_new=Cycle 0211; seam=invented functions of three to six lines
test('no Parsons Problem begins in an order that is right, whatever its lines are', async () => {
  // Arrange: sixty functions with other words, some with two lines that may change places.
  const problems = Array.from({ length: 60 }, (_nothing, index) => {
    const names = ['ask', 'open', 'read', 'close', 'tell', 'end']
      .slice(0, 3 + (index % 4))
      .map((name) => `${name}${index}()`)
    return {
      record: {
        ...ARM_PROBLEM,
        code: { path: 'src/f.ts', line: 1, endLine: names.length + 2 },
        pieces: names.map((has, at) => ({
          id: `call${at}`,
          line: at + 2,
          has,
          why: 'Because.',
        })),
        anyOrder: [
          { pieces: ['call0', 'call1'], inferred: 'neither knows the other' },
        ],
      },
      sources: {
        'src/f.ts': ['function f() {', ...names.map((n) => `  ${n}`), '}'],
      },
    }
  })

  // Act
  const solved: number[][] = []
  for (const { record, sources } of problems) {
    const order = printedPieces(await drawn(record, sources)).map(
      ({ place }) => place,
    )
    // Right is 0 and 1 in either order, then every place counted up.
    const [first = 0, second = 0, ...rest] = order
    if (first + second === 1 && rest.every((place, at) => place === at + 2))
      solved.push(order)
  }

  // Assert
  assert.deepEqual(solved, [])
})

/** A Parsons Problem over a function whose lines are given, each a piece named by its number, with sets of free lines. */
const problemOver = (
  lines: string[],
  anyOrder: { pieces: string[]; inferred?: string }[],
  path = 'src/f.ts',
) => {
  const picked = lines.flatMap((text, index) =>
    index > 0 && /\w/.test(text)
      ? [{ text: text.trim(), line: index + 1 }]
      : [],
  )
  return {
    record: {
      ...ARM_PROBLEM,
      code: { path, line: 1, endLine: lines.length },
      pieces: picked.map(({ text, line }) => ({
        id: `line${line}`,
        line,
        has: text,
        why: 'Because.',
      })),
      anyOrder,
    },
    sources: { [path]: lines },
  }
}
/** The sentences about a set of the lines 2 and 3 of such a function, with or without the record's reason. */
const refusalsOfSet = async (
  lines: string[],
  { inferred, path }: { inferred?: string; path?: string } = {},
): Promise<string[]> => {
  const { record, sources } = problemOver(
    lines,
    [{ pieces: ['line2', 'line3'], ...(inferred ? { inferred } : {}) }],
    path,
  )
  return refusalsOf(await drawn(record, sources))
}

// Value: protects=the learner who is told “Every line stands right” with the write before its guard; fails_when=a set of free lines holds a line that can end the function, one that uses what the other sets, in either direction or through a line between them, or one inside the other, also when the record gives a reason; why_new=review of Cycle 0211: a set was compared by its words alone; seam=invented lines
test('two lines that have one order are never free, whatever reason the record gives, and the refusal says why', async () => {
  // Arrange
  const inferred = 'they do not need each other'
  const functions = {
    guard: ['if (!user) return', 'await charge(user)', 'log()'],
    uses: ['const rows = await load()', 'paint(rows)', 'log()'],
    setsLater: ['const previous = current', 'current = next()', 'log()'],
    property: ['house.isArmed = true', 'save(house)', 'log()'],
    changes: ['total += price', 'log(total)', 'done()'],
    inside: ['for (const row of rows) {', 'paint(row)', '}', 'log()'],
  }
  const chain = problemOver(
    [
      'function f() {',
      'const rows = load()',
      'const first = rows[0]',
      'paint(first)',
      'log()',
      'done()',
      '}',
    ],
    [{ pieces: ['line2', 'line4'], inferred }],
  )

  // Act
  const refusals: Record<string, string[]> = {}
  for (const [name, body] of Object.entries(functions))
    refusals[name] = await refusalsOfSet(
      ['function f(user, rows) {', ...body, '}'],
      {
        inferred,
      },
    )
  const through = refusalsOf(
    await drawn(
      {
        ...chain.record,
        // The line between them is no piece, so only the source tells of it.
        pieces: chain.record.pieces.filter(({ line }) => line !== 3),
      },
      chain.sources,
    ),
  )

  // Assert
  assert.deepEqual(refusals, {
    guard: [
      '“arm-order” anyOrder[0]: line 2 can end the function or a turn of its loop, so these two have one order. Leave one of them out of the set.',
    ],
    uses: [
      '“arm-order” anyOrder[0]: line 3 uses “rows”, which line 2 sets, so these two have one order. Leave one of them out of the set.',
    ],
    setsLater: [
      '“arm-order” anyOrder[0]: line 2 uses “current”, which line 3 sets, so these two have one order. Leave one of them out of the set.',
    ],
    property: [
      '“arm-order” anyOrder[0]: line 3 uses “house”, which line 2 sets, so these two have one order. Leave one of them out of the set.',
    ],
    changes: [
      '“arm-order” anyOrder[0]: line 3 uses “total”, which line 2 sets, so these two have one order. Leave one of them out of the set.',
    ],
    inside: [
      '“arm-order” anyOrder[0]: line 3 stands inside what line 2 begins, so these two have one order. Leave one of them out of the set.',
    ],
  })
  assert.deepEqual(through, [
    '“arm-order” anyOrder[0]: line 4 needs line 3, which needs line 2, so these two have one order. Leave one of them out of the set.',
  ])
})

// Value: protects=the learner of a project in Bash, Python, Rust or Swift, whose names stand in texts, behind `$` or several at once; fails_when=a line that uses what the other one sets is taken as free in one of these languages, or a set there is drawn without the record's reason; why_new=review of Cycle 0211: no name of Bash was ever read; seam=invented lines
test('in a language without a parser a set needs its reason, and a line that uses what the other one sets is refused all the same', async () => {
  // Arrange
  const inferred = 'they do not need each other'
  const bound = {
    'a.sh': ['work() {', 'rows=$(load)', 'echo "${rows} found"', 'close', '}'],
    'a.py': [
      'def work(n):',
      '    rows, rest = load(n)',
      '    print(f"{rows}")',
      '    close()',
    ],
    'a.rs': [
      'fn work() {',
      'let (rows, rest) = load();',
      'println!("{rows}");',
      'close();',
      '}',
    ],
    'a.swift': [
      'func work() {',
      'guard let rows else { return }',
      'show("\\(rows)")',
      'close()',
      '}',
    ],
  }
  const open = [
    'def work():',
    '    limit = read()',
    '    rows = load(limit=5)',
    '    close(rows)',
  ]

  // Act
  const refusals: Record<string, string[]> = {}
  for (const [path, lines] of Object.entries(bound))
    refusals[path] = await refusalsOfSet(lines, { inferred, path })
  const unsaid = await refusalsOfSet(open, { path: 'a.py' })
  const said = await refusalsOfSet(open, { path: 'a.py', inferred })

  // Assert
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(refusals).map(([path, [first]]) => [
        path,
        first?.split(', so these')[0],
      ]),
    ),
    {
      'a.sh': '“arm-order” anyOrder[0]: line 3 uses “rows”, which line 2 sets',
      'a.py': '“arm-order” anyOrder[0]: line 3 uses “rows”, which line 2 sets',
      'a.rs': '“arm-order” anyOrder[0]: line 3 uses “rows”, which line 2 sets',
      'a.swift':
        '“arm-order” anyOrder[0]: line 2 can end the function or a turn of its loop',
    },
  )
  assert.deepEqual(unsaid, [
    '“arm-order” anyOrder[0]: the source does not show that lines 2 and 3 may change places. Say in “inferred” why their order does not matter, or leave the set out.',
  ])
  assert.deepEqual(said, ['drawn'])
})

// Value: protects=the learner whose other order is right too, and the reader who has to know which words are the author's; fails_when=two lines that only share a word are refused as one order, a set that the source proves needs a reason, or one it cannot prove is drawn as a fact; why_new=review of Cycle 0211: `users.map(user => …)` was said to read the constant `user`; seam=invented lines
test('lines that only share a word may be free, and the figure calls it reasoning where the source does not prove it', async () => {
  // Arrange
  const calls = [
    'async function f() {',
    '  const user = await fetchUser()',
    '  const names = (await fetchTeam()).map((user) => user.name)',
    '  paint(user, names)',
    '}',
  ]
  const values = [
    'function f(rows) {',
    "  const title = 'rows'",
    '  const label = <p title="title">title</p>',
    '  paint(title, label)',
    '}',
  ]
  const set = { pieces: ['line2', 'line3'] }
  const asked = problemOver(calls, [
    { ...set, inferred: 'two requests, neither needs the other' },
  ])
  const proved = problemOver(values, [set], 'src/f.tsx')

  // Act
  const unsaid = await refusalsOfSet(calls)
  const reasoned = partsOf(await drawn(asked.record, asked.sources)).behind
  const shown = partsOf(await drawn(proved.record, proved.sources)).behind

  // Assert
  assert.deepEqual(unsaid, [
    '“arm-order” anyOrder[0]: the source does not show that lines 2 and 3 may change places. Say in “inferred” why their order does not matter, or leave the set out.',
  ])
  assert.ok(
    reasoned.includes(
      'Lines 2 and 3 may stand in any order among themselves. Reasoning two requests, neither needs the other',
    ),
    reasoned,
  )
  assert.ok(
    shown.includes('Lines 2 and 3 may stand in any order among themselves.'),
  )
  assert.equal(shown.includes('Reasoning'), false)
})

// Value: protects=the learner of a Wiki that was updated after its source moved; fails_when=a set of free lines speaks of other lines once the pieces have their new numbers; why_new=review of Cycle 0211: a set held numbers, and after one new line above it named the check of the right as free; seam=invented lines
test('after a line was added above the function, the free lines are still the same ones, and no refusal has to name them', async () => {
  // Arrange
  const lines = [
    'async function open(user) {',
    '  await requireRight(user)',
    '  await countVisit()',
    '  await warmCache()',
    '  await render()',
    '}',
  ]
  const { record } = problemOver(lines, [
    { pieces: ['line3', 'line4'], inferred: 'neither knows the other' },
  ])
  const moved = { 'src/f.ts': ["import { render } from './render'", ...lines] }
  const corrected = {
    ...record,
    code: { ...record.code, endLine: 7 },
    pieces: record.pieces.map((piece) => ({ ...piece, line: piece.line + 1 })),
  }

  // Act
  const refusals = refusalsOf(await drawn(record, moved))
  const { behind } = partsOf(await drawn(corrected, moved))

  // Assert
  assert.deepEqual(
    refusals.map((sentence) => sentence.split(':')[0]),
    [
      '“arm-order” pieces[0].line',
      '“arm-order” pieces[1].line',
      '“arm-order” pieces[2].line',
      '“arm-order” pieces[3].line',
    ],
  )
  assert.match(behind, /await countVisit\(\) Because\. line 4/)
  assert.ok(
    behind.includes('Lines 4 and 5 may stand in any order among themselves.'),
    behind,
  )
})

// Value: protects=the chat that names a set wrongly, which corrects it in one more try; fails_when=a set with an unknown name, a piece in two sets, a set around another line, or one of all lines is drawn, or the refusal does not name the place; why_new=Cycle 0211; seam=the invented project's lines
test('a set that names no piece, one piece twice, pieces with another one between them or every line is refused, naming the place', async () => {
  // Arrange
  const inferred = 'the house only answers what is open'
  const pieces = ARM_PROBLEM.pieces.map((piece) => ({
    ...piece,
    id: `line${piece.line}`,
  }))
  const withSets = (...sets: string[][]) =>
    drawn({
      ...ARM_PROBLEM,
      pieces,
      anyOrder: sets.map((names) => ({ pieces: names, inferred })),
    })

  // Act
  const outcomes = {
    unknown: await withSets(['line2', 'line9']),
    twice: await withSets(['line2', 'line3'], ['line3', 'line4']),
    apart: await withSets(['line2', 'line5']),
    all: await withSets(['line2', 'line3', 'line4', 'line5', 'line7']),
    sameName: await drawn(withValueAt(ARM_PROBLEM, 'pieces.2.id', 'doors')),
  }

  // Assert
  assert.deepEqual(refusalsOf(outcomes.unknown), [
    '“arm-order” anyOrder[0].pieces[1]: “line9” is no id of pieces.',
  ])
  assert.deepEqual(refusalsOf(outcomes.twice), [
    '“arm-order” anyOrder: names “line3” twice; a piece belongs to one set, once.',
  ])
  assert.deepEqual(refusalsOf(outcomes.apart), [
    '“arm-order” anyOrder[0].pieces: must name pieces that follow one another in the source, and pieces[2] stands between them.',
  ])
  assert.ok(
    refusalsOf(outcomes.all).includes(
      '“arm-order” anyOrder: holds every line, so every order would be right. Take a line that has its place, or leave the figure out.',
    ),
  )
  assert.deepEqual(refusalsOf(outcomes.sameName), [
    '“arm-order” pieces[2].id: “doors” stands twice.',
    '“arm-order” anyOrder[0].pieces[0]: “windows” is no id of pieces.',
  ])
})

// Value: protects=the learner who is asked for an order that nothing gives; fails_when=lines of two functions, one line in two pieces, two pieces with the same words or a line outside the function are mixed, or lines of callbacks that follow each other are refused; why_new=Cycle 0211; seam=invented lines
test('a Parsons Problem over two functions, or with lines nobody can tell apart, is refused, and one over callbacks in a chain is drawn', async () => {
  // Arrange
  const piece = (line: number, has: string, more = {}) => ({
    line,
    has,
    why: 'Because.',
    ...more,
  })
  const whole = { path: 'src/alarm.ts', line: 1, endLine: 17 }
  const chain = {
    'src/chain.ts': [
      'load()',
      '  .then((user) => {',
      '    greet(user)',
      '  })',
      '  .then(() => {',
      '    leave()',
      '  })',
      'log()',
    ],
  }
  const { anyOrder: _anyOrder, ...problem } = ARM_PROBLEM

  // Act
  const functions = await drawn({
    ...problem,
    code: whole,
    pieces: [
      piece(2, 'house.doors()'),
      piece(5, 'return open'),
      piece(14, 'siren.sound(call)'),
    ],
  })
  const overlap = await drawn({
    ...problem,
    pieces: [
      piece(2, 'house.doors()', { endLine: 4 }),
      piece(4, '.filter(isOpen)'),
      piece(7, 'house.isArmed'),
    ],
  })
  const outside = await drawn({
    ...problem,
    pieces: [...problem.pieces, piece(13, 'return call')],
  })
  const same = await drawn(
    {
      ...problem,
      code: { path: 'src/f.ts', line: 1, endLine: 5 },
      pieces: [piece(2, 'wait()'), piece(3, 'ask()'), piece(4, 'wait()')],
    },
    {
      'src/f.ts': ['function f() {', '  wait()', '  ask()', '  wait()', '}'],
    },
  )
  const callbacks = await drawn(
    {
      ...problem,
      code: { path: 'src/chain.ts', line: 1, endLine: 8 },
      pieces: [piece(3, 'greet(user)'), piece(6, 'leave()'), piece(8, 'log()')],
    },
    chain,
  )

  // Assert
  assert.deepEqual(refusalsOf(functions), [
    '“arm-order” pieces[2].line: stands in the function that begins on line 11, and pieces[0] in that of line 1. Two functions have no order between them; take the lines of one.',
  ])
  assert.deepEqual(refusalsOf(overlap), [
    '“arm-order” pieces[1].line: belongs to pieces[0] already.',
  ])
  assert.deepEqual(refusalsOf(outside), [
    '“arm-order” pieces[5].line: lies outside the lines 1 to 9 of code.',
  ])
  assert.deepEqual(refusalsOf(same), [
    '“arm-order” pieces[2]: reads the same as pieces[0], so nobody can tell them apart. Leave one out, or take a neighbouring line into it.',
  ])
  assert.deepEqual(refusalsOf(callbacks), ['drawn'])
})

// Value: protects=the learner who is asked for an order that nothing gives; fails_when=lines of two handlers without a name, two methods of an object, imports or comments are mixed; why_new=review of Cycle 0211: only functions with a name were told apart; seam=invented lines
test('a Parsons Problem over two handlers without a name, over imports or over a comment is refused, naming the line', async () => {
  // Arrange
  const { anyOrder: _anyOrder, ...problem } = ARM_PROBLEM
  const over = async (lines: string[], picked: number[]): Promise<string[]> =>
    refusalsOf(
      await drawn(
        {
          ...problem,
          code: { path: 'src/f.ts', line: 1, endLine: lines.length },
          pieces: picked.map((line) => ({
            line,
            has: lines[line - 1]!.trim(),
            why: 'Because.',
          })),
        },
        { 'src/f.ts': lines },
      ),
    )

  // Act
  const handlers = await over(
    [
      "app.get('/a', (request, answer) => {",
      '  answer.send(1)',
      '})',
      "app.get('/b', (request, answer) => {",
      '  count(request)',
      '  answer.send(2)',
      '})',
    ],
    [2, 5, 6],
  )
  const imports = await over(
    ["import a from 'a'", "import b from 'b'", 'a()', 'b()'],
    [1, 3, 4],
  )
  const comment = await over(
    ['function f() {', '  // first', '  open()', '  close()', '}'],
    [2, 3, 4],
  )

  // Assert
  assert.deepEqual(handlers, [
    '“arm-order” pieces[1].line: stands in the function that begins on line 4, and pieces[0] in that of line 1. Two functions have no order between them; take the lines of one.',
  ])
  assert.deepEqual(imports, [
    '“arm-order” pieces[0].line: holds only an import, which could stand anywhere. Take a line that does something.',
  ])
  assert.deepEqual(comment, [
    '“arm-order” pieces[0].line: holds only a comment, which could stand anywhere. Take a line that does something.',
  ])
})

// Value: protects=the learner who goes through a mechanism scene by scene; fails_when=a thing forgets what an earlier scene gave it, an arrow names other parts than the record, a scene loses its sentence, its reason or its line, or a page without the script misses a scene; why_new=Cycle 0211; seam=the invented project's lines
test('a Scene Player prints every scene with what each thing holds since an earlier one, what passes between them, its sentence and its line', async () => {
  // Act
  const html = await drawn(RING_SCENES)
  const scenes = html
    .split('<div class="xp-panel xp-scene"')
    .slice(1)
    .map((scene) => textOf(`<div${scene}`))

  // Assert
  assert.equal(scenes.length, 4)
  assert.deepEqual(scenes.slice(0, 3), [
    'ring call 0 phone siren silent 1 The count begins. src/alarm.ts:12 for (let call = 0; call < 3; call += 1) {',
    'ring call 0 phone siren silent answers(0)? , ring to phone. 2 The phone is asked first. src/alarm.ts:13 if (phone.answers(call)) return call',
    'ring call 0 phone siren level 0 sound(0) , ring to siren. plays the horn , in siren. 3 Nobody answers, so the siren sounds. Reasoning the horn takes a level src/alarm.ts:14 siren.sound(call)',
  ])
  assert.ok(scenes[3]?.startsWith('ring call 1 phone siren level 0 4 The next'))
  assert.doesNotMatch(html, /data-panel="\d" hidden/)
})

// Value: protects=the learner who presses Next and sees nothing change, or looks for a part that never acts; fails_when=a scene without a change, a thing no scene is about, or a name that is no thing is drawn; why_new=Cycle 0211; seam=none
test('a Scene Player is refused for a scene that changes nothing, a thing that never acts and a name that is no thing', async () => {
  // Arrange: the last scene says again what the siren holds already.
  const still = withValueAt(RING_SCENES, 'scenes.3.holds', { siren: 'level 0' })
  const idle = {
    ...RING_SCENES,
    things: [
      ...RING_SCENES.things,
      { ...RING_SCENES.things[2], id: 'horn', label: 'horn' },
    ],
  }
  const strange = withValueAt(
    withValueAt(RING_SCENES, 'scenes.1.arrows.0.to', 'door'),
    'scenes.0.holds',
    { ring: 'call 0', bell: 'silent' },
  )

  // Act
  const outcomes = [await drawn(still), await drawn(idle), await drawn(strange)]

  // Assert
  assert.deepEqual(refusalsOf(outcomes[0]!), [
    '“ring-scenes” scenes[3]: changes nothing in the picture. Give it an arrow or what a thing now holds, or say its sentence in the scene before.',
  ])
  assert.deepEqual(refusalsOf(outcomes[1]!), [
    '“ring-scenes” things[3].id: no scene has an arrow at “horn” or says what it holds; take the thing out.',
  ])
  assert.deepEqual(refusalsOf(outcomes[2]!), [
    '“ring-scenes” scenes[0].holds.bell: is no id of things.',
    '“ring-scenes” scenes[1].arrows[0].to: “door” is no id of things.',
    '“ring-scenes” things[1].id: no scene has an arrow at “phone” or says what it holds; take the thing out.',
  ])
})

/** The lines each part of a Scrollytelling shows beside its text, its own marked with `>`. */
const linesOfParts = (html: string): string[] =>
  html
    .split('<li data-part=')
    .slice(1)
    .map((part) =>
      [
        ...part.matchAll(
          /<span data-line="(\d+)" class="xp-line(?: xp-(lit|near))?">/g,
        ),
      ]
        .map(([, line, mark]) => `${mark === 'lit' ? '>' : ''}${line}`)
        .join(' '),
    )

// Value: protects=the reader whose code should stay while the light moves, and the one without the script who reads each part with its own lines; fails_when=parts of one short piece show different lines, a part far away shows none around it, a part's own lines are not lit, or a part loses its heading, text or reason; why_new=Cycle 0211; seam=the invented project's lines
test('a Scrollytelling gives every part its text and its lit lines: in one piece where the parts lie close together, else each with the lines around it', async () => {
  // Arrange
  const apart = withValueAt(
    withValueAt(ARM_STORY, 'parts.2.path', 'src/siren.ts'),
    'parts.2.line',
    2,
  )

  // Act
  const html = await drawn(ARM_STORY)
  const far = await drawn(withValueAt(apart, 'parts.2.has', 'horn.play'))

  // Assert
  assert.deepEqual(linesOfParts(html), [
    '>2 >3 4 5 6',
    '2 3 4 >5 6',
    '2 3 4 5 >6',
  ])
  assert.deepEqual(linesOfParts(far), ['1 >2 >3 4 5', '3 4 >5 6 7', '1 >2 3'])
  assert.ok(
    textOf(html).includes(
      '3 The siren is tried It can fail, so the house is not armed yet. Reasoning a broken siren throws src/alarm.ts:6',
    ),
  )
})

// Value: protects=the chat that names a wrong line or too many, which corrects it in one more try; fails_when=a line that does not hold the piece, a range past its bound or a file outside the index is drawn, or the refusal does not name the place; why_new=Cycle 0211; seam=none
test('a wrong line, a range that is too long and a file outside the index are refused in every kind of the family, naming the place', async () => {
  // Act
  const outcomes = [
    await drawn(withValueAt(RING_QUIZ, 'right.line', 13)),
    await drawn(withValueAt(RING_QUIZ, 'code.endLine', 40)),
    await drawn(withValueAt(ARM_PROBLEM, 'code.path', 'src/none.ts')),
    await drawn(withValueAt(ARM_PROBLEM, 'pieces.3.endLine', 12)),
    await drawn(withValueAt(RING_SCENES, 'things.2.line', 2)),
    await drawn(withValueAt(RING_SCENES, 'scenes.1.line', 14)),
    await drawn(withValueAt(ARM_STORY, 'parts.0.endLine', 12)),
  ]

  // Assert
  assert.deepEqual(
    outcomes.map((outcome) => refusalsOf(outcome)[0]),
    [
      '“ring-count” right.line: src/alarm.ts:13 does not hold the piece in “has”. It stands on line 12.',
      '“ring-count” code.endLine: must be a line from 11 to 17.',
      '“arm-order” code.path: “src/none.ts” is no file of the source index (includedSources).',
      '“arm-order” pieces[3].endLine: must be a line from 4 to 9.',
      '“ring-scenes” things[2].line: src/siren.ts:2 does not hold the piece in “has”. It stands on line 1.',
      '“ring-scenes” scenes[1].line: src/alarm.ts:14 does not hold the piece in “has”. It stands on line 13.',
      '“arm-story” parts[0].endLine: must be a line from 2 to 9.',
    ],
  )
})

// Value: protects=a possible secret of the learner's source; fails_when=a line shown by one of the four kinds shows a hidden value, a word of a record may repeat one, or a refusal says it; why_new=Cycle 0211; seam=none (the real search)
test('a hidden value of the source is shown by none of the four kinds, and an answer, a reason, a thing’s text or a heading that repeats it is refused without saying it', async () => {
  // Arrange: line 6 gives the siren a token.
  const sources = {
    ...ALARM_SOURCES,
    'src/alarm.ts': ALARM_SOURCES['src/alarm.ts']!.map((line, index) =>
      index === 5 ? "  await siren.test(token, 'horn-key-77')" : line,
    ),
  }
  const problem = withValueAt(ARM_PROBLEM, 'pieces.4', {
    line: 6,
    has: 'await siren.test(token',
    why: 'Nothing may be open now.',
  })
  const story = withValueAt(ARM_STORY, 'parts.2.has', 'siren.test(token')
  const quiz = withValueAt(RING_QUIZ, 'code', {
    path: 'src/alarm.ts',
    line: 5,
    endLine: 8,
  })
  const scenes = withValueAt(
    withValueAt(RING_SCENES, 'scenes.3.line', 6),
    'scenes.3.has',
    'siren.test(token',
  )

  // Act
  const figures = [problem, story, quiz, scenes]
  const shown = await Promise.all(figures.map((one) => drawn(one, sources)))
  const repeated = await Promise.all(
    [
      withValueAt(quiz, 'wrong.0.text', 'horn-key-77'),
      withValueAt(problem, 'pieces.0.why', 'It needs horn-key-77.'),
      withValueAt(scenes, 'scenes.0.holds.siren', 'horn-key-77'),
      withValueAt(story, 'parts.0.heading', 'The key is horn-key-77'),
    ].map((one) => drawn(one, sources)),
  )

  // Assert
  for (const html of shown) {
    assert.ok(html.includes('siren.test(token, [masked]'), html.slice(0, 200))
    assert.equal(html.includes('horn-key-77'), false)
  }
  assert.deepEqual(
    repeated.map((outcome) => refusalsOf(outcome)[0]?.split(' repeats')[0]),
    [
      'records[0].wrong[0].text',
      'records[0].pieces[0].why',
      'records[0].scenes[0].holds.siren',
      'records[0].parts[0].heading',
    ],
  )
  assert.equal(repeated.join().includes('horn-key-77'), false)
})

// Value: protects=the reader of a language without spaces, who needs more time for a scene, and the one of a short sentence; fails_when=a playing scene goes on before its words can be read; why_new=Cycle 0211; seam=the function of the page script by itself; surviving=that Play uses it (Reader DOM check)
test('a playing scene stays long enough to read its words: at least 2.5 seconds, and twice as long for a sign of Japanese as for a letter', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-practising.mjs')
  const source = /^function readingTimeOf[\s\S]*?^\}$/m.exec(script())?.[0]
  const readingTimeOf = runInNewContext(`(${source})`) as (
    words: string,
  ) => number

  // Act
  const times = ['Short.', 'a'.repeat(100), '場'.repeat(100)].map(readingTimeOf)

  // Assert
  assert.deepEqual(times, [2_500, 6_000, 12_000])
})
