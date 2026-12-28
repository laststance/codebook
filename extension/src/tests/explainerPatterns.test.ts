import assert from 'node:assert/strict'
import { test } from 'node:test'

import { WIKI_FIGURE_FORMS } from '../explainerFamilies'
import { isKnownFigure } from '../utils/isKnownFigure'

import {
  outcomeOf,
  placesOf,
  slotsOf,
  withValueAt,
} from './utils/explainerOutcomeOf'
import {
  DOOR_CALLOUTS,
  DOOR_SOURCES,
  DOOR_TABLE,
  DOOR_TOUR,
  type ExplainerRecord,
} from './utils/explainerRecords'
import { EXPLAINER_SAMPLES } from './utils/explainerSamples'
import {
  loadExplainerFamilies,
  loadExplainerFamily,
  newestExplainerVersion,
} from './utils/loadExplainerFamily'
import { BELL_MODEL, PRICE_MODEL, WAITS_MODEL } from './utils/modelRecords'

/** The text a reader sees in a piece of markup, its white space as single spaces. */
const textOf = (html: string): string =>
  html
    .replaceAll('<wbr>', '')
    .replace(/<[^>]*>/g, ' ')
    .replaceAll('&quot;', '"')
    .replace(/\s+/g, ' ')
    .trim()

/** The cells of every row of the printed table's body. */
const rowsOf = (html: string): string[][] =>
  [...html.matchAll(/<tr data-when="[^"]*">(.*?)<\/tr>/gs)].map(([, row]) =>
    [...(row ?? '').matchAll(/<td>(.*?)<\/td>/gs)].map(([, cell]) =>
      textOf(cell ?? ''),
    ),
  )

// Value: protects=the reader who asks what happens in each case; fails_when=a row is missing, "any" is not told apart from yes, the result has no reason, or the code beside a result is not the line of the file; why_new=Cycle 0198; seam=the invented project's lines; surviving=how the table looks (Reader DOM check)
test('a Decision Table shows every case with its result, the line of source that gives it and what is only reasoning', async () => {
  // Act
  const html = await outcomeOf([DOOR_TABLE])

  // Assert
  assert.deepEqual(rowsOf(html), [
    [
      'yes',
      'yes',
      'The door opens.',
      'if (isGuest) return visitor.isInvited src/door.ts:3',
    ],
    [
      'yes',
      'no',
      'The door stays shut. Reasoning openDoor stops at a false answer',
      'if (isGuest) return visitor.isInvited src/door.ts:3',
    ],
    [
      'no',
      'either',
      'The door opens for a resident.',
      'return true src/door.ts:4',
    ],
  ])
  assert.ok(html.includes('<a href="vscode://sample/src/door.ts:4">'))
})

// Value: protects=the reader who follows one action through the files; fails_when=the files lose their order, a step loses its line, the code of a step is not the file's, or a step's reasoning is not named in the list and beside its code; why_new=Cycle 0198; seam=the invented project's lines
test('a Code Step Tour lists the files with their steps in order and holds the code of every step with its running line', async () => {
  // Act
  const html = await outcomeOf([DOOR_TOUR])
  const files = [...html.matchAll(/xp-file"[^>]*><span>(.*?)<\/span>/g)].map(
    ([, file]) => textOf(file ?? ''),
  )
  const steps = [...html.matchAll(/data-step="\d+">(.*?)<\/li>/g)].map(
    ([, step]) => textOf(step ?? ''),
  )
  const running = [
    ...html.matchAll(/<span data-line="(\d+)" class="xp-line xp-lit">(.*?)\n/g),
  ].map(([, line, text]) => `${line} ${text?.trim()}`)

  // Assert
  assert.deepEqual(files, ['src/bell.ts', 'src/door.ts'])
  assert.deepEqual(steps, [
    '1 asks for the door :4 ring to openDoor',
    '2 asks whether it may :8 openDoor to mayOpen',
    '3 turns the motor reasoning :10 in openDoor',
    '4 gives the name back :11 openDoor to ring',
  ])
  assert.deepEqual(running, [
    '4 const name = await openDoor(visitor)',
    '8 const answer = mayOpen(visitor)',
    '10 await motor.turn(90)',
    '11 return visitor.name',
  ])
  assert.ok(html.includes('<b>Reasoning</b> the motor counts in degrees'))
})

// Value: protects=the reader who looks from a reason to its line; fails_when=the numbers do not run from top to bottom, or a line and its reason carry different numbers; why_new=Cycle 0198; seam=the invented project's lines
test('Numbered Callouts number the lines from top to bottom and give each reason the number of its line', async () => {
  // Act
  const html = await outcomeOf([DOOR_CALLOUTS])
  const lines = [
    ...html.matchAll(/data-line="(\d+)"[^>]*><b class="xp-mark">(\d)<\/b>/g),
  ].map(([, line, number]) => `${number}: line ${line}`)
  const reasons = [
    ...html.matchAll(/<li><span class="xp-press"(.*?)<\/li>/g),
  ].map(([, reason]) => textOf(`<${reason}`))

  // Assert
  assert.deepEqual(lines, ['1: line 8', '2: line 9', '3: line 10'])
  assert.deepEqual(reasons, [
    '1 Asks the rule first. line 8',
    '2 Nobody is greeted when the door stays shut. line 9 Reasoning ring greets the name it gets',
    '3 Opens the door. line 10',
  ])
})

// Value: protects=the chat that cited a wrong line, which corrects it in one more try; fails_when=the refusal does not name the right line, or names only the first of several mistakes; why_new=Cycle 0198; seam=the invented project's lines
test('a refusal names every wrong place of every figure at once, with the line where the cited piece stands', async () => {
  // Arrange
  const table = structuredClone(DOOR_TABLE)
  table.rows[2]!.line = 2
  const callouts = structuredClone(DOOR_CALLOUTS)
  callouts.callouts[0]!.has = 'motor.stop('

  // Act
  const outcome = await outcomeOf([table, callouts])

  // Assert
  assert.equal(
    outcome,
    [
      '2 places in the figures (explainers) must be corrected:',
      '- “may-open” rows[2].line: src/door.ts:2 does not hold the piece in “has”. It stands on line 4.',
      '- “open-lines” callouts[0].line: src/door.ts:10 does not hold the piece in “has”, and no other line does. Line 10 is “await motor.turn(90)”.',
    ].join('\n'),
  )
})

/** The door's files with a value on line 2 and one on line 10 that the search for secrets hides. */
const DOOR_WITH_SECRETS = {
  'src/door.ts': DOOR_SOURCES['src/door.ts']!.map((line, index) => {
    if (index === 1) return "  const isGuest = visitor.token !== 'guest-list-7'"
    return index === 9 ? "  await motor.unlock(token ?? 'turn-90-now')" : line
  }),
  'src/bell.ts': DOOR_SOURCES['src/bell.ts']!,
}

// Value: protects=a possible secret of the learner's source in the chat, the terminal and the page; fails_when=a refusal repeats a piece that touches a hidden part or quotes the line as the file has it, or one of the three patterns shows it; why_new=Cycle 0198; seam=none (the real search)
test('a hidden part of a line is shown by no figure and repeated by no refusal, and no piece that touches it is accepted', async () => {
  // Arrange
  const sources = DOOR_WITH_SECRETS
  const cited = (has: string) =>
    withValueAt(DOOR_TABLE, 'conditions.0.has', has)
  const callouts = withValueAt(
    withValueAt(DOOR_CALLOUTS, 'callouts.0.has', 'motor.unlock(token'),
    'code.line',
    1,
  )
  const tour = withValueAt(DOOR_TOUR, 'steps.2.has', 'motor.unlock(token')
  const table = withValueAt(
    withValueAt(cited('const isGuest'), 'rows.2.line', 10),
    'rows.2.has',
    'motor.unlock(token',
  )

  // Act
  const whole = await outcomeOf([cited("visitor.token !== 'guest-list-7'")], {
    sources,
  })
  const part = await outcomeOf([cited("n !== 'guest-l")], { sources })
  const elsewhere = await outcomeOf([cited('no such words')], { sources })
  const figures = await outcomeOf([callouts, tour, table], { sources })

  // Assert
  assert.equal(
    whole.split('\n')[1],
    '- records[0].conditions[0].has repeats a text that Codebook hides on line 2 of src/door.ts, because it can be a secret. Say or cite something else.',
  )
  assert.equal(
    part.split('\n')[1],
    '- “may-open” conditions[0].line: the piece in “has” touches a part that Codebook hides because it can be a secret. Cite another piece of the line, or another line.',
  )
  assert.ok(
    elsewhere.endsWith(
      'Line 2 is “const isGuest = visitor.token !== [masked]”.',
    ),
    elsewhere,
  )
  assert.ok(figures.split('motor.unlock(token ?? [masked])').length > 3)
  assert.equal(/guest-list-7|turn-90-now/.test(figures), false)
})

// Value: protects=the reader who relies on a table being complete; fails_when=a table with a forgotten case or with two answers for one case is drawn; why_new=Cycle 0198 (acceptance criterion 2)
test('a Decision Table that forgets a case or answers one twice is refused, naming the case', async () => {
  // Arrange
  const forgetful = { ...DOOR_TABLE, rows: DOOR_TABLE.rows.slice(0, 2) }
  const doubled = structuredClone(DOOR_TABLE)
  doubled.rows[2]!.when.guest = 'any' as unknown as boolean

  // Act
  const forgotten = await outcomeOf([forgetful])
  const twice = await outcomeOf([doubled])

  // Assert
  assert.equal(
    forgotten,
    '2 places in the figures (explainers) must be corrected:\n- “may-open” rows: no row answers guest false, invited true.\n- “may-open” rows: no row answers guest false, invited false.',
  )
  assert.equal(
    twice,
    '2 places in the figures (explainers) must be corrected:\n- “may-open” rows: rows 0 and 2 both answer guest true, invited true; each combination needs exactly one row.\n- “may-open” rows: rows 1 and 2 both answer guest true, invited false; each combination needs exactly one row.',
  )
})

// Value: protects=the reader of a page whose record was written to become markup or script; fails_when=an object that looks like a drawn element is taken in any field of any pattern, nested ones included; why_new=outside review of Cycle 0198's plan (a record could pass an element); seam=none
test('an object that imitates a drawn element is refused in every field of every pattern', async () => {
  // Arrange
  const forged = { tag: 'button', attributes: { id: 'x' }, children: ['Run'] }
  const cases = [DOOR_TABLE, DOOR_TOUR, DOOR_CALLOUTS].flatMap((record) =>
    // The id is checked first, before a record is read at all.
    placesOf(record)
      .filter((path) => path !== 'id')
      .map((path) => ({ record, path })),
  )

  // Act
  const drawn: string[] = []
  for (const { record, path } of cases) {
    const outcome = await outcomeOf([withValueAt(record, path, forged)], {
      contentHtml: slotsOf([record]),
    })
    if (outcome.startsWith('<')) drawn.push(`${record.kind} ${path}`)
  }

  // Assert
  assert.equal(cases.length, 93)
  assert.deepEqual(drawn, [])
})

// Value: protects=the reader of a page whose record holds markup in a text; fails_when=a text of a record or a line of source reaches the page as an element or an attribute; why_new=Cycle 0198 (acceptance criterion 4); seam=none
test('markup in a text or in a line of source is shown as text', async () => {
  // Arrange
  const attack = '<img src=x onerror="alert(1)">'
  const record = structuredClone(DOOR_CALLOUTS)
  record.title = attack
  record.point = attack
  record.callouts[0]!.text = attack
  const lines = [...DOOR_SOURCES['src/door.ts']!]
  lines[11] = `} // </code></pre><script>alert(1)</script>`

  // Act
  const html = await outcomeOf([record], {
    sources: { ...DOOR_SOURCES, 'src/door.ts': lines },
  })

  // Assert
  assert.equal(/<(?:img|script)/.test(html), false)
  assert.equal(
    html.split('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;').length - 1,
    3,
  )
  assert.ok(html.includes('} // &lt;/code&gt;&lt;/pre&gt;&lt;script&gt;'))
})

// Value: protects=the reader with an older Codebook, or with a browser that blocks the script: no control that does nothing, and the same page under the Study's stricter policy later; fails_when=a printed figure shows a button outside its hidden controls, or carries a style or an event attribute; why_new=outside review of Cycle 0198's plan; seam=none
test('a printed figure has no visible button, no style attribute and no event attribute, and says how to operate it', async () => {
  // Act
  const html = await outcomeOf([DOOR_TABLE, DOOR_TOUR, DOOR_CALLOUTS])
  const withoutControls = html
    .replace(/<tr class="xp-try" data-control hidden>.*?<\/tr>/g, '')
    .replace(/<p class="xp-bar" data-control hidden>.*?<\/p>/g, '')

  // Assert
  assert.equal((html.match(/<button/g) ?? []).length, 4)
  assert.equal((withoutControls.match(/<button/g) ?? []).length, 0)
  assert.equal(/<[^>]*\s(?:style|on[a-z]+)=/.test(html), false)
  assert.equal(
    html.split(
      'To operate this figure, open this Wiki with the newest Codebook.',
    ).length - 1,
    3,
  )
})

// Value: protects=the chat that mistyped a field or a kind; fails_when=a wrong field is dropped in silence, or a wrong kind reads as one from a newer Codebook; why_new=Cycle 0198; seam=none
test('an unknown field and an unknown kind of the current version are refused, naming what fits', async () => {
  // Act
  const field = await outcomeOf([{ ...DOOR_CALLOUTS, colour: 'red' }])
  const kinds = (await loadExplainerFamilies()).flatMap((family) => [
    ...family.kinds.keys(),
  ])
  const kind = await outcomeOf([{ ...DOOR_CALLOUTS, kind: 'a-newer-kind' }])
  const recorded = await outcomeOf([{ ...DOOR_CALLOUTS, kind: 'trace-table' }])

  // Assert
  assert.equal(
    field,
    '1 place in the figures (explainers) must be corrected:\n- “open-lines” colour: is no field here; the fields are id, kind, title, point, code, callouts.',
  )
  assert.equal(
    kind,
    `1 place in the figures (explainers) must be corrected:\n- “open-lines” kind: “a-newer-kind” is no kind this Codebook draws; it draws ${kinds.join(', ')}.`,
  )
  assert.equal(
    recorded,
    `1 place in the figures (explainers) must be corrected:\n- “open-lines” kind: “trace-table” is drawn from a recording and stands only in a saved replay; a Wiki page draws ${kinds.join(', ')}.`,
  )
})

// Value: protects=the Wiki of a team whose other member has a newer Codebook: an update with the older one keeps the page; fails_when=the older one refuses the page, drops the figure without a word, or lets a wrong line of a kind it knows pass; why_new=outside review of Cycle 0198's plan (versions); seam=none
test('a figure that only a newer Codebook knows keeps its place and says so, while a known one is still checked', async () => {
  // Arrange
  const newer = {
    id: 'values',
    kind: 'trace-table',
    title: 'How the angle changes',
    point: 'It ends at ninety.',
    columns: [{ label: 'angle' }],
  }
  const wrongLine = structuredClone(DOOR_CALLOUTS)
  wrongLine.callouts[0]!.line = 11

  // Act
  const kept = await outcomeOf([newer, DOOR_CALLOUTS], { version: 99 })
  const refused = await outcomeOf([newer, wrongLine], { version: 99 })

  // Assert
  assert.equal(
    textOf(kept.slice(0, kept.indexOf('</figure>'))),
    'How the angle changes It ends at ninety. Trace Table: this figure needs a newer Codebook.',
  )
  assert.ok(kept.includes('data-explainer="numbered-callouts"'))
  assert.match(refused, /callouts\[0\]\.line: .* It stands on line 10\.$/)
})

// Value: protects=the learner whose Wiki a newer Codebook wrote: what this version cannot know of the page's field holds no secret and stays small, and a field of this version holds nothing it does not know; fails_when=what stands beside the records is neither checked nor measured; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:500 and render-wiki.mjs:532); seam=the door's file with hidden values
test('what a newer version writes beside the records repeats no hidden value and stays small, and this version writes nothing there', async () => {
  // Arrange
  const beside = (legend: string, version: number) =>
    outcomeOf([DOOR_CALLOUTS], {
      more: { legend },
      version,
      sources: {
        'src/door.ts': DOOR_SOURCES['src/door.ts']!.with(
          1,
          DOOR_WITH_SECRETS['src/door.ts'][1]!,
        ),
      },
    })

  // Act
  const outcomes = [
    await beside('The door opens.', 99),
    await beside('It is guest-list-7.', 99),
    await beside('x'.repeat(16_000), 99),
    await beside('The door opens.', 2),
  ]

  // Assert
  assert.match(outcomes[0]!, /^<figure class="codebook-explainer"/)
  assert.deepEqual(outcomes.slice(1), [
    '1 place in the figures (explainers) must be corrected:\n- explainers.legend repeats a text that Codebook hides on line 2 of src/door.ts, because it can be a secret. Say or cite something else.',
    '1 place in the figures (explainers) must be corrected:\n- what only a newer Codebook knows of this page’s figures holds 16013 characters; this version keeps at most 16000. Update Codebook before you update this Wiki.',
    'explainers holds only version and records.',
  ])
})

// Value: protects=the reader who would never see a figure, or see it twice; fails_when=a record without a slot, a slot without a record, a slot used twice, a slot in a comment, a slot that is no empty figure, two records with one id or an article id of the figure's passes; why_new=outside review of Cycle 0198's plan (depth rule and slots); seam=none
test('every record needs one empty slot of its own and every slot its record', async () => {
  // Arrange
  const slot = slotsOf([DOOR_CALLOUTS])

  // Act
  const outcomes = [
    await outcomeOf([DOOR_CALLOUTS], { contentHtml: '<p>No slot.</p>' }),
    await outcomeOf([], { contentHtml: slot }),
    await outcomeOf([DOOR_CALLOUTS], { contentHtml: slot + slot }),
    await outcomeOf([DOOR_CALLOUTS], { contentHtml: `<!-- ${slot} -->` }),
    await outcomeOf([DOOR_CALLOUTS], {
      contentHtml: `${slot}<figure data-codebook-explainer="open-lines">Old</figure>`,
    }),
    await outcomeOf([DOOR_CALLOUTS, DOOR_CALLOUTS], { contentHtml: slot }),
    await outcomeOf([DOOR_CALLOUTS], {
      contentHtml: `<h2 id="codebook-explainer-10-open-lines">Taken</h2>${slot}`,
    }),
  ].map((outcome) => outcome.split('\n').slice(1))

  // Assert
  assert.deepEqual(outcomes, [
    [
      '- “open-lines” has no place in contentHtml; write one empty <figure data-codebook-explainer="open-lines"></figure> where it belongs.',
    ],
    ['- the slot “open-lines” has no record in explainers.records.'],
    ['- “open-lines” stands 2 times in contentHtml; a record has one place.'],
    [
      '- a slot stands inside an HTML comment, where no reader sees its figure.',
      '- “open-lines” has no place in contentHtml; write one empty <figure data-codebook-explainer="open-lines"></figure> where it belongs.',
    ],
    [
      '- an element with data-codebook-explainer is no empty <figure data-codebook-explainer="ID"></figure>.',
    ],
    ['- “open-lines” is the id of two records of this page.'],
    [
      '- “open-lines” needs the id codebook-explainer-10-open-lines, which an element of contentHtml carries.',
    ],
  ])
})

/** The tour with a step at each given line, in `src/door.ts` unless it names another file, after the bell's own. */
const tourThrough = (
  ...steps: {
    line: number
    has: string
    path?: string
    otherPath?: string
  }[]
): ExplainerRecord => ({
  ...DOOR_TOUR,
  parts: DOOR_TOUR.parts.slice(0, 2),
  steps: [
    DOOR_TOUR.steps[0],
    ...steps.map((step) => ({
      from: 'door',
      to: 'door',
      label: 'goes on',
      path: 'src/door.ts',
      ...step,
    })),
  ],
})

// Value: protects=the reader who takes a tour for something that can happen; fails_when=a tour goes on in a function after its return (as a model's first tour did: "no such user: returns null", then the password check), or a true path is refused: a guard that does not return on this path, a function that a cited line calls again, another path with its own name, or a return in another function; why_new=outside review of Cycle 0198; seam=none (the real tokens)
test('a tour that goes on in a function after its return is refused, unless the function is called again or another path begins', async () => {
  // Arrange
  const guard = { line: 9, has: 'return null' }
  const motor = { line: 10, has: 'motor.turn(90)' }
  const answer = { line: 11, has: 'return visitor.name' }
  const ring = { path: 'src/bell.ts', line: 4, has: 'openDoor(visitor)' }

  // Act
  const afterGuard = await outcomeOf([tourThrough(guard, motor)])
  const afterReturn = await outcomeOf([tourThrough(answer, motor)])
  const passed = [
    await outcomeOf([tourThrough({ line: 9, has: 'if (!answer)' }, motor)]),
    await outcomeOf([tourThrough(answer, ring, motor)]),
    await outcomeOf([
      tourThrough(guard, { ...motor, otherPath: 'The visitor may enter' }),
    ]),
    await outcomeOf([tourThrough({ line: 4, has: 'return true' }, motor)]),
  ]

  // Assert
  assert.equal(
    afterGuard.split('\n')[1],
    '- “ring-tour” steps[2].line: goes on in the function that steps[1] left at src/door.ts:9. A tour follows one path: leave this step out, cite before it the line that calls the function again, say in startedBy what starts it again, or begin another path here with otherPath. If line 9 does not return on this path, let “has” of steps[1] end before the return.',
  )
  assert.equal(
    afterReturn.split('\n')[1],
    '- “ring-tour” steps[2].line: goes on in the function that steps[1] left at src/door.ts:11. A tour follows one path: leave this step out, cite before it the line that calls the function again, say in startedBy what starts it again, or begin another path here with otherPath.',
  )
  for (const outcome of passed)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
})

// Value: protects=the reader who tells two paths of one tour apart; fails_when=the name of another path is not shown where it begins, or the tour's first step carries one; why_new=outside review of Cycle 0198; seam=the invented project's lines
test('another path of a tour begins under its own name, and never with the first step', async () => {
  // Arrange
  const tour = tourThrough(
    { line: 9, has: 'return null' },
    { line: 10, has: 'motor.turn(90)', otherPath: 'The visitor may enter' },
  )

  // Act
  const html = await outcomeOf([tour])
  const first = await outcomeOf([
    withValueAt(DOOR_TOUR, 'steps.0.otherPath', 'From the start'),
  ])

  // Assert
  assert.match(
    textOf(html),
    /2 goes on :9 in openDoor Another path The visitor may enter src\/door\.ts 3 goes on :10/,
  )
  assert.equal(
    first.split('\n')[1],
    '- “ring-tour” steps[0].otherPath: the first step begins the tour’s own path; leave this field out.',
  )
})

// Value: protects=the tour of a component whose return holds the element the next step cites; fails_when=a return that only begins on the cited line counts as the function's end; why_new=Cycle 0198 (React components); seam=lines of an invented component
test('a tour may go from a return that opens an expression to a line inside that expression', async () => {
  // Arrange
  const sources = {
    'src/bell.ts': DOOR_SOURCES['src/bell.ts']!,
    'src/door.ts': [
      'export function openDoor({ visitors }) {',
      '  return (',
      '    <List items={visitors} />',
      '  )',
      '}',
      '',
      'export function other() {}',
    ],
  }
  const record = {
    ...tourThrough(
      { line: 2, has: 'return (' },
      { line: 3, has: '<List items' },
    ),
    parts: [
      DOOR_TOUR.parts[0],
      { ...DOOR_TOUR.parts[1], line: 1, has: 'function openDoor' },
    ],
  }

  // Act
  const outcome = await outcomeOf([record], { sources })

  // Assert
  assert.match(outcome, /^<figure class="codebook-explainer"/)
})

// Value: protects=the reader of a tour: one connected path in which every named part acts; fails_when=a step starts where the path has not been, or a part stands above no arrow; why_new=Cycle 0198; seam=none
test('a tour whose step starts at a part nobody reached, or that never uses a part, is refused', async () => {
  // Arrange
  const jump = structuredClone(DOOR_TOUR)
  jump.steps.splice(1, 1)
  jump.steps[1] = { ...jump.steps[1]!, from: 'rule', to: 'rule' }
  const unused = structuredClone(DOOR_TOUR)
  unused.steps.splice(1, 1)

  // Act
  const jumped = await outcomeOf([jump])
  const idle = await outcomeOf([unused])

  // Assert
  assert.equal(
    jumped.split('\n')[1],
    '- “ring-tour” steps[1].from: “rule” is not reached yet; a step starts at a part an earlier step reached. When something outside of this path starts it, say what in startedBy, such as "the timer of the queue".',
  )
  assert.equal(
    idle.split('\n')[1],
    '- “ring-tour” parts[2].id: no step reaches “rule”; take the part out or add its step.',
  )
})

// Value: protects=the reader of a remark whose number stands beside its line; fails_when=a figure without a remark, a remark outside the shown code or two on one line pass, or one remark alone is refused; why_new=a line that needs no remark got one, because three were demanded; seam=the invented project's lines
test('Numbered Callouts mark as many lines of the shown code as need a remark, each once', async () => {
  // Arrange
  const [first, second, third] = DOOR_CALLOUTS.callouts
  const withCallouts = (...callouts: unknown[]) => [
    { ...DOOR_CALLOUTS, callouts },
  ]

  // Act
  const single = await outcomeOf(withCallouts(first))
  const outcomes = [
    await outcomeOf(withCallouts()),
    await outcomeOf(
      withCallouts(first, second, {
        line: 4,
        has: 'return true',
        text: 'Outside.',
      }),
    ),
    await outcomeOf(withCallouts(first, second, third, second)),
  ].map((outcome) => outcome.split('\n').slice(1))

  // Assert
  assert.match(single, /^<figure class="codebook-explainer"/)
  assert.deepEqual(outcomes, [
    ['- “open-lines” callouts: has 0 items; write at least 1.'],
    ['- “open-lines” callouts[2].line: lies outside the shown lines 7 to 12.'],
    ['- “open-lines” callouts[3].line: line 8 has a callout already.'],
  ])
})

// Value: protects=the reader of a function of eighty lines, who sees its remarks beside their lines, where it begins and ends, and how much is left out; fails_when=a long function is refused, is printed whole so that a remark and its line are screens apart, or lines are left out without a word; why_new=a function of more than forty lines was refused; seam=an invented file
test('Numbered Callouts of a long function show its first and last line and those near a remark, and say how many are left out between them', async () => {
  // Arrange: 80 lines with a remark on lines 20 and 26; the lines 24 and 25 between them are near both.
  const lines = Array.from({ length: 80 }, (_unused, at) => `line_${at + 1}()`)
  const record = {
    ...DOOR_CALLOUTS,
    code: { path: 'src/long.ts', line: 1, endLine: 80 },
    callouts: [
      { line: 20, has: 'line_20()', text: 'The check.' },
      { line: 26, has: 'line_26()', text: 'The write.' },
    ],
  }

  // Act
  const html = await outcomeOf([record], { sources: { 'src/long.ts': lines } })
  const shown = [
    ...html.matchAll(/<span (?:data-line="(\d+)"|class="xp-cut">([^<]*)\n)/g),
  ].map(([, line, cut]) => line ?? cut)

  // Assert
  assert.deepEqual(shown, [
    '1',
    '⋯ 15 lines not shown',
    ...['17', '18', '19', '20', '21', '22', '23'],
    ...['24', '25', '26', '27', '28', '29'],
    '⋯ 50 lines not shown',
    '80',
  ])
})

// Value: protects=the reader of a rule with a case that never comes: no result is made up for it; fails_when=such a row is refused, is drawn like a result, says neither its line nor its reason, or carries a result as well; why_new=every combination demanded a result; seam=the invented project's lines
test('a Decision Table says of a case that it cannot happen, with the line or the reason that rules it out', async () => {
  // Arrange
  const [first, second, third] = DOOR_TABLE.rows
  const tableWith = (row: Record<string, unknown>): ExplainerRecord => ({
    ...DOOR_TABLE,
    rows: [first, { when: second!.when, ...row }, third],
  })
  const place = { path: 'src/door.ts', line: 2, has: 'visitor.kind' }

  // Act
  const byLine = await outcomeOf(
    [tableWith({ cannotHappen: true, ...place })],
    {
      version: 4,
    },
  )
  const byReason = await outcomeOf(
    [tableWith({ cannotHappen: true, inferred: 'every guest is invited' })],
    { version: 4 },
  )
  const refusals = [
    await outcomeOf([tableWith({ cannotHappen: true })], { version: 4 }),
    await outcomeOf(
      [tableWith({ cannotHappen: true, result: 'It opens.', ...place })],
      { version: 4 },
    ),
    await outcomeOf([tableWith(place)], { version: 4 }),
    await outcomeOf([tableWith({ result: 'It opens.' })], { version: 4 }),
  ].map((outcome) => outcome.split('\n').slice(1))

  // Assert
  assert.deepEqual(rowsOf(byLine)[1], [
    'yes',
    'no',
    'This cannot happen.',
    'const isGuest = visitor.kind === "guest" src/door.ts:2',
  ])
  assert.deepEqual(rowsOf(byReason)[1], [
    'yes',
    'no',
    'This cannot happen. Reasoning every guest is invited',
    '',
  ])
  assert.deepEqual(refusals, [
    [
      '- “may-open” rows[1]: needs a cited line (path, line, has), or “inferred” with how you know it.',
    ],
    [
      '- “may-open” rows[1].result: must be left out of a case that cannot happen; say in “inferred” why it cannot.',
    ],
    [
      '- “may-open” rows[1].result: is missing; say what happens then, or write "cannotHappen": true for a case that never comes.',
    ],
    [
      '- “may-open” rows[1]: needs path, line and has: the line that gives this result.',
    ],
  ])
})

// Value: protects=the reader of a rule with many conditions, all of whose cases are told; fails_when=six conditions are refused, or a seventh doubles the cases once more; why_new=four were the most; seam=an invented rule
test('a Decision Table takes up to six conditions', async () => {
  // Arrange: the first condition that holds decides, so each row leaves the later ones open.
  const ruleOf = (count: number): ExplainerRecord => {
    const ids = Array.from({ length: count }, (_unused, at) => `c${at}`)
    const place = { path: 'src/rule.ts', line: 1, has: 'allowed' }
    const whenOf = (decides: number) =>
      Object.fromEntries(
        ids.map((id, at) => [
          id,
          at < decides ? false : at === decides || 'any',
        ]),
      )
    return {
      ...DOOR_TABLE,
      conditions: ids.map((id) => ({ id, label: `${id} holds`, ...place })),
      rows: [...ids.keys(), count].map((decides) => ({
        when: whenOf(decides),
        result: `Case ${decides}.`,
        ...place,
      })),
    }
  }
  const sources = { 'src/rule.ts': ['const allowed = rule()'] }

  // Act
  const six = await outcomeOf([ruleOf(6)], { sources })
  const seven = await outcomeOf([ruleOf(7)], { sources })

  // Assert
  assert.equal(rowsOf(six).length, 7)
  assert.equal(
    seven.split('\n')[1],
    '- “may-open” conditions: has 7 items; write 1 to 6.',
  )
})

// Value: protects=the reader of code that runs apart from what set it off: a timer, a worker, the next request; fails_when=a tour refuses a step whose part nobody of the path called although it says what starts it, or draws it as if the step before had called it; why_new=a queue worker could not be told in one tour; seam=the invented project's lines
test('a tour goes on in a part that nobody of the path called, when the step says what starts it', async () => {
  // Arrange: the bell is left out, so openDoor and mayOpen start by themselves.
  const [, asks, turns] = DOOR_TOUR.steps
  const record = {
    ...DOOR_TOUR,
    parts: DOOR_TOUR.parts.slice(1),
    steps: [asks, { ...turns, startedBy: 'a visitor rings again' }],
  }

  // Act
  const html = await outcomeOf([record], { version: 4 })

  // Assert
  assert.match(
    textOf(html),
    /1 asks whether it may :8 openDoor to mayOpen Started by a visitor rings again src\/door\.ts 2 turns the motor/,
  )
  assert.match(
    await outcomeOf(
      [
        {
          ...DOOR_TOUR,
          parts: [DOOR_TOUR.parts[0], DOOR_TOUR.parts[1], DOOR_TOUR.parts[2]],
          steps: [
            { ...asks, from: 'door', to: 'door' },
            {
              ...DOOR_TOUR.steps[0],
              startedBy: 'somebody at the door',
            },
            asks,
          ],
        },
      ],
      { version: 4 },
    ),
    /<b>Started by<\/b> somebody at the door/,
  )
})

// Value: protects=the reader with an older Codebook, who gets a sentence and not a figure with a hole; fails_when=a field that came later is taken in a page that names an earlier version; why_new=three fields came with version 4; seam=none
test('a field that came with a later version is refused in a page that names an earlier one', async () => {
  // Arrange
  const table = structuredClone(DOOR_TABLE) as ExplainerRecord &
    typeof DOOR_TABLE
  Object.assign(table.rows[1]!, { cannotHappen: true, result: undefined })
  const record = JSON.parse(JSON.stringify(table)) as ExplainerRecord
  const tour = withValueAt(DOOR_TOUR, 'steps.2.startedBy', 'a timer')

  // Act
  const outcomes = [
    await outcomeOf([record], { version: 3 }),
    await outcomeOf([tour], { version: 1 }),
  ].map((outcome) => outcome.split('\n').slice(1))

  // Assert
  assert.deepEqual(outcomes, [
    ['- “may-open” rows[1].cannotHappen: needs "version": 4 in explainers.'],
    ['- “ring-tour” steps[2].startedBy: needs "version": 4 in explainers.'],
  ])
})

// Value: protects=the reader of a figure whose words fit their places, and the chat that mistyped an id or a line range; fails_when=a text longer than its place, a control character, a piece too short to be found, an id written twice or unknown, or a range outside the file passes, or is refused without its place; why_new=Cycle 0198; seam=the invented project's lines
test('a text, an id or a line range that does not fit is refused, naming its place', async () => {
  // Arrange: each case changes one place of a record that holds.
  const cases: [ExplainerRecord, string, unknown][] = [
    [DOOR_TABLE, 'title', 'x'.repeat(201)],
    [DOOR_TABLE, 'point', 'one\u0000two'],
    [DOOR_TABLE, 'conditions.0.has', ' "'],
    [DOOR_TABLE, 'conditions.1.id', 'guest'],
    [DOOR_TABLE, 'rows.0.when.visitor', true],
    [DOOR_TABLE, 'rows.0.path', 'src/none.ts'],
    [DOOR_TOUR, 'steps.0.to', 'nobody'],
    [DOOR_TOUR, 'steps.2.endLine', 9],
    [DOOR_TOUR, 'steps.2.endLine', 13],
    [DOOR_CALLOUTS, 'code.endLine', 48],
    [DOOR_CALLOUTS, 'code.line', 99],
  ]

  // Act
  const refusals: string[] = []
  for (const [record, path, value] of cases)
    refusals.push(
      (await outcomeOf([withValueAt(record, path, value)])).split('\n')[1] ??
        '',
    )

  // Assert
  assert.deepEqual(refusals, [
    '- “may-open” title: has 201 characters; at most 200 fit.',
    '- “may-open” point: holds a control character; write plain text.',
    '- “may-open” conditions[0].has: is too short to be found; copy at least 3 characters of the line.',
    '- “may-open” conditions[1].id: “guest” stands twice.',
    '- “may-open” rows[0].when.visitor: is no id of conditions.',
    '- “may-open” rows[0].path: “src/none.ts” is no file of the source index (includedSources).',
    '- “ring-tour” steps[0].to: “nobody” is no id of parts.',
    '- “ring-tour” steps[2].endLine: must be a line from 10 to 12.',
    '- “ring-tour” steps[2].endLine: must be a line from 10 to 12.',
    '- “open-lines” code.endLine: must be a line from 7 to 12.',
    '- “open-lines” code.line: lies after the last line of the file, 12.',
  ])
})

// Value: protects=the reader of a page without its script, and of a file with a line of thousands of characters; fails_when=the code of every step stands open at once, a very long line is printed whole, or a cut one passes for the whole line; why_new=Cycle 0198, the note since Cycle 0209; seam=an invented file with one long line
test('a tour is printed with the code of its first step open, and a very long line is cut and says its length', async () => {
  // Arrange
  const lines = [...DOOR_SOURCES['src/bell.ts']!]
  lines[4] = `  greet(name) // ${'x'.repeat(500)}`

  // Act
  const html = await outcomeOf([DOOR_TOUR], {
    sources: { ...DOOR_SOURCES, 'src/bell.ts': lines },
  })
  const [, longLine, note] =
    /data-line="5" class="xp-line">([^<]*)<i class="line-cut" lang="en">([^<]*)<\/i>\n/.exec(
      html,
    ) ?? []

  // Assert
  assert.deepEqual(html.match(/data-panel="\d+"(?: hidden)?/g), [
    'data-panel="0"',
    'data-panel="1" hidden',
    'data-panel="2" hidden',
    'data-panel="3" hidden',
  ])
  assert.equal(longLine?.length, 400)
  assert.ok(longLine?.endsWith('x…'))
  assert.equal(note, ' [cut: this line has 517 characters]')
})

// Value: protects=the reader's browser on a page of many figures; fails_when=a page may hold any number of characters or elements, a page of many small figures is refused for their number alone, or the refusal does not say what to do; why_new=the budget is the page's and not a number of figures; seam=none
test('a page holds as many figures as its characters and drawn elements allow', async () => {
  // Arrange: the longest tour, 24 times, with its longest code around every step.
  const lines = Array.from(
    { length: 40 },
    (_unused, index) => `call_${index + 1}()`,
  )
  const sources = { ...DOOR_SOURCES, 'src/long.ts': lines }
  const step = (index: number) => ({
    from: 'bell',
    to: 'bell',
    label: 'calls',
    path: 'src/long.ts',
    line: index * 2 + 3,
    endLine: index * 2 + 10,
    has: `call_${index * 2 + 3}()`,
  })
  const longTour = (id: string) => ({
    ...DOOR_TOUR,
    id,
    parts: DOOR_TOUR.parts.slice(0, 2),
    steps: [
      DOOR_TOUR.steps[0],
      ...Array.from({ length: 11 }, (_unused, index) => step(index)),
    ],
  })
  const named = (count: number, wide = '') =>
    Array.from({ length: count }, (_unused, index) => ({
      ...DOOR_CALLOUTS,
      id: `figure-${index}`,
      point: `A point.${wide}`,
    }))

  // Act
  const many = await outcomeOf(named(40))
  const tooWide = await outcomeOf(named(24, ' '.repeat(5_000)))
  const tooDense = await outcomeOf(
    Array.from({ length: 24 }, (_unused, index) => longTour(`tour-${index}`)),
    { sources },
  )

  // Assert
  assert.equal(many.match(/<figure class="codebook-explainer"/g)?.length, 40)
  assert.match(
    tooWide,
    /^the records of this page hold \d{6} characters; at most 100000 fit\. Move a figure to another page, or write shorter texts\.$/,
  )
  assert.match(
    tooDense,
    /- the figures of this page need \d{4} elements; at most 6000 fit\. Move a figure to another page, or show less in the largest one\.$/,
  )
})

// Value: protects=the learner on whose reader's origin the page script runs; fails_when=the script of the first three kinds builds anything but the buttons that stand in place of a printed text; why_new=Cycle 0198 (acceptance criteria 3 and 4); seam=the script's text; surviving=what it does in a page (Reader DOM check)
test('the script of the figures drawn from cited lines builds nothing but buttons', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-lines.mjs')

  // Act
  const text = script()

  // Assert
  assert.deepEqual(text.match(/createElement\([^)]*\)/g), [
    "createElement('button')",
  ])
  assert.doesNotMatch(text, /setInterval/)
})

/** A tour through one invented file whose second line calls `work`, which begins on its fifth. */
function tourIn(
  path: string,
  lines: string[],
  steps: Record<string, unknown>[],
): Promise<string> {
  const part = (id: string, line: number) => ({
    id,
    label: id,
    path,
    line,
    has: `${id}()`,
  })
  return outcomeOf(
    [
      {
        id: 'work',
        kind: 'code-step-tour',
        title: 'How work runs',
        point: 'It runs once.',
        parts: [part('caller', 1), part('work', 5)],
        steps: [
          {
            from: 'caller',
            to: 'work',
            label: 'calls work',
            path,
            line: 2,
            has: 'work()',
          },
          ...steps.map((step) => ({
            from: 'work',
            to: 'work',
            label: 'goes on',
            path,
            ...step,
          })),
        ],
      },
    ],
    { sources: { [path]: lines } },
  )
}

/** The same tour through TypeScript, where the test gives only the body of `work`: it begins on line 6. */
const tourOf = (
  body: string[],
  steps: Record<string, unknown>[],
): Promise<string> =>
  tourIn(
    'src/work.ts',
    [
      'export function caller() {',
      '  work()',
      '}',
      '',
      'export function work() {',
      ...body,
      '}',
    ],
    steps,
  )

/** A tour that leaves `finish` of `src/job.ts` by its return, cites a call in another file, and goes on in `finish` before that return. */
function tourThroughNamesake(
  path: string,
  lines: string[],
  call: string,
): Promise<string> {
  const job = [
    'export function finish(row) {',
    '  log(row)',
    '  return row',
    '}',
  ]
  const steps = [
    { path: 'src/job.ts', line: 3, has: 'return row' },
    {
      path,
      line: 1 + lines.findIndex((line) => line.trim() === call),
      has: call,
    },
    { path: 'src/job.ts', line: 2, has: 'log(row)' },
  ]
  return outcomeOf(
    [
      {
        id: 'finish',
        kind: 'code-step-tour',
        title: 'How a job ends',
        point: 'It ends once.',
        parts: [
          { id: 'job', label: 'job', ...steps[0] },
          { id: 'other', label: 'other', ...steps[1] },
        ],
        steps: [
          { from: 'job', to: 'other', label: 'returns', ...steps[0] },
          { from: 'other', to: 'job', label: 'calls', ...steps[1] },
          { from: 'job', to: 'job', label: 'goes on', ...steps[2] },
        ],
      },
    ],
    { sources: { 'src/job.ts': job, [path]: lines } },
  )
}

/** The refused step and the one that left its function, or how the outcome begins when no step was refused for that. */
const refusedPlaceOf = (outcome: string): string => {
  const [, refused, left] =
    /(steps\[\d\])\.line: goes on in the function that (steps\[\d\]) left/.exec(
      outcome,
    ) ?? []
  return refused ? `${refused} after ${left}` : outcome.slice(0, 80)
}

// Value: protects=the reader who takes a tour for something that can happen; fails_when=a tour goes on behind a completed return or throw because the later step carries `inferred`, or because a bracket in a text makes the return look unfinished; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:236 and :230); seam=the lines of an invented function
test('no word of the author and no bracket in a text lets a tour go on behind a return', async () => {
  // Arrange
  const later = { line: 7, has: 'log()', inferred: 'log writes a message' }

  // Act
  const outcomes = [
    await tourOf(
      ['  return 1', '  log()'],
      [{ line: 6, has: 'return 1' }, later],
    ),
    await tourOf(
      ["  return '{';", '  log()'],
      [{ line: 6, has: 'return' }, later],
    ),
    await tourOf(
      ['  throw stop // )', '  log()'],
      [{ line: 6, has: 'throw stop' }, later],
    ),
    // The line that would go on calls the function itself, but only once it runs.
    await tourOf(
      ['  return 1', '  work()'],
      [
        { line: 6, has: 'return 1' },
        { line: 7, has: 'work()' },
      ],
    ),
  ]

  // Assert
  for (const outcome of outcomes)
    assert.match(
      outcome,
      /steps\[2\]\.line: goes on in the function that steps\[1\] left at src\/work\.ts:6\./,
    )
})

// Value: protects=the author of a tour through a failure: what is thrown is caught, and what is cleaned up runs after a return; fails_when=a step in the `catch` or `finally` around a cited `throw` or `return` is refused, or what follows the caught error, or a line of the block the error left is drawn behind its `catch`; why_new=review of 0.2.196 (explainer-patterns.mjs:274 and :308; check-package.mjs throws on line 19 and prints it on line 36); seam=the lines of an invented function
test('a tour may go from a throw or a return in a try to what catches it or cleans up after it', async () => {
  // Arrange
  const body = [
    '  try {',
    '    if (isEmpty) throw stop',
    '    return send()',
    '  } catch (error) {',
    '    report(error)',
    '  } finally {',
    '    close()',
    '  }',
    '  log()',
  ]
  const thrown = { line: 7, has: 'throw stop' }
  const returned = { line: 8, has: 'return send()' }
  const caught = { line: 10, has: 'report(error)' }
  const closed = { line: 12, has: 'close()' }
  const after = { line: 14, has: 'log()' }

  // Act
  const drawn = [
    await tourOf(body, [thrown, caught, closed, after]),
    await tourOf(body, [thrown, after]),
    await tourOf(body, [returned, closed]),
    await tourOf(body, [returned, caught, after]),
  ]
  const refused = [
    await tourOf(body, [thrown, returned]),
    await tourOf(body, [returned, after]),
    await tourOf(body, [returned, closed, after]),
    // Caught, the error does not lead back into the block it left.
    await tourOf(body, [thrown, caught, returned]),
    await tourOf(body, [thrown, after, caught]),
  ]
  // In a loop the block begins again after an error, and never after a return.
  const inLoop = (...steps: { line: number; has: string }[]) =>
    tourOf(
      ['  for (const door of doors) {', ...body, '  }'],
      steps.map(({ line, has }) => ({ line: line + 1, has })),
    )
  const repeated = await inLoop(thrown, caught, returned)
  const returnedInLoop = await inLoop(returned, closed, thrown)

  // Assert
  assert.match(repeated, /^<figure class="codebook-explainer"/)
  assert.match(returnedInLoop, /steps\[3\]\.line: goes on in the function/)
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
  assert.deepEqual(
    refused.map(
      (outcome) =>
        /steps\[\d\]\.line: goes on in the function that steps\[1\] left at src\/work\.ts:\d+/.exec(
          outcome,
        )?.[0],
    ),
    [
      'steps[2].line: goes on in the function that steps[1] left at src/work.ts:7',
      'steps[2].line: goes on in the function that steps[1] left at src/work.ts:8',
      'steps[3].line: goes on in the function that steps[1] left at src/work.ts:8',
      'steps[3].line: goes on in the function that steps[1] left at src/work.ts:7',
      'steps[3].line: goes on in the function that steps[1] left at src/work.ts:7',
    ],
  )
})

// Value: protects=the reader of a tour through an error whose `catch` returns; fails_when=a step behind the `try` is drawn although the `catch` leaves the function on every path, also after its `finally`; why_new=hosted review of 0.2.196 (tryHandlersOf.ts:85); seam=the lines of an invented function
test('a tour does not go on behind a try whose catch always returns or throws', async () => {
  // Arrange
  const body = [
    '  try {',
    '    throw stop',
    '  } catch (error) {',
    '    report(error)',
    '    return 1',
    '  } finally {',
    '    close()',
    '  }',
    '  log()',
  ]
  const thrown = { line: 7, has: 'throw stop' }
  const caught = { line: 9, has: 'report(error)' }
  const closed = { line: 12, has: 'close()' }
  const after = { line: 14, has: 'log()' }
  const python = [
    'def caller():',
    '    work()',
    '',
    '',
    'def work():',
    '    try:',
    '        raise stop',
    '    except Stop:',
    '        report()',
    '        return None',
    '    log()',
  ]

  // Act
  const drawn = [
    await tourOf(body, [thrown, caught, closed]),
    await tourOf(body, [thrown, caught, { line: 10, has: 'return 1' }]),
  ]
  const refused = [
    await tourOf(body, [thrown, after]),
    await tourOf(body, [thrown, caught, after]),
    await tourOf(body, [thrown, caught, closed, after]),
    await tourOf(
      [
        '  for (const row of rows) {',
        '    try { throw stop }',
        '    catch (error) { report(error); throw error }',
        '  }',
        '  log()',
      ],
      [
        { line: 7, has: 'throw stop' },
        { line: 10, has: 'log()' },
      ],
    ),
    await tourIn('src/work.py', python, [
      { line: 7, has: 'raise stop' },
      { line: 11, has: 'log()' },
    ]),
  ]

  // Assert
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
  assert.deepEqual(refused.map(refusedPlaceOf), [
    'steps[2] after steps[1]',
    'steps[3] after steps[1]',
    'steps[4] after steps[1]',
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
  ])
})

// Value: protects=the author of a true tour behind a `try`: a `catch` that returns only sometimes, or jumps out, lets the function go on; fails_when=a return under a condition, a `break`, a loop, or an outer `try` around the `catch` is overlooked and a right figure is refused; why_new=hosted review of 0.2.196 (tryHandlersOf.ts:85), the cases a stricter rule must not refuse; seam=the lines of an invented function
test('a tour goes on behind a try whose catch returns only on some paths', async () => {
  // Arrange
  const tourBehindCatch = (
    caught: string[],
    around: { before?: string[]; behind?: string[] } = {},
  ) => {
    const before = around.before ?? []
    const body = [
      ...before,
      '  try {',
      '    throw stop',
      '  } catch (error) {',
      ...caught,
      '  }',
      ...(around.behind ?? []),
      '  log()',
    ]
    return tourOf(body, [
      { line: 7 + before.length, has: 'throw stop' },
      { line: 5 + body.length, has: 'log()' },
    ])
  }
  const inPython = (around: string, ...caught: string[]) =>
    tourIn(
      'src/work.py',
      [
        'def caller():',
        '    work()',
        '',
        '',
        'def work():',
        `    ${around}:`,
        '        try:',
        '            raise stop',
        '        except Stop:',
        ...caught.map((line) => `            ${line}`),
        '    log()',
      ],
      [
        { line: 8, has: 'raise stop' },
        { line: 10 + caught.length, has: 'log()' },
      ],
    )

  // Act
  const drawn = [
    await tourBehindCatch(['    if (isFatal) return 1']),
    await tourBehindCatch(['    if (isFatal)', '      return 1']),
    await tourBehindCatch([
      '    if (isFatal) stop()',
      '    else',
      '      return 1',
    ]),
    await tourBehindCatch(['    if (isFatal) {', '      return 1', '    }']),
    await tourBehindCatch(['    rows.map(() => { return 1 })']),
    await tourBehindCatch(['    if (isSmall) break', '    return 1'], {
      before: ['  switch (kind) {', '    case 1:'],
      behind: ['  }'],
    }),
    await tourBehindCatch(['    if (isSmall) continue', '    return 1'], {
      before: ['  for (const row of rows) {'],
      behind: ['  }'],
    }),
    await tourBehindCatch(['    throw error'], {
      before: ['  try {'],
      behind: ['  } catch {', '    report()', '  }'],
    }),
    // What a `finally` jumps to takes the place of the return.
    await tourBehindCatch(['    return 2', '  } finally {', '    break'], {
      before: ['  for (const row of rows) {'],
      behind: ['  }'],
    }),
    // A text can speak of a return.
    await tourBehindCatch([
      '    const hint = <p>Please',
      '      return home</p>',
    ]),
    await inPython('if isOpen', 'print("""', 'return help', '""")'),
    await inPython('if isOpen', "print('usage \\", "return help')"),
    await inPython('with suppress(Stop)', 'raise'),
    await inPython('for row in rows', 'if isSmall: break', 'return 1'),
    await inPython('if isOpen', 'if isFatal:', '    return 1'),
  ]

  // Assert
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
})

// Value: protects=the author of a tour through a component that returns, then runs what the reader pressed; fails_when=an arrow function without braces counts as lines of the function it is written in, so the press after the return is refused, or every line beside one passes; why_new=found by a comparison with the TypeScript compiler after the Codex check of 0.2.196 (explainer-patterns.mjs:301); seam=the lines of an invented function
test('a tour may go from a return to an arrow function without braces that the function wrote before', async () => {
  // Arrange
  const body = [
    '  const send = (text) => post(text)',
    '  const stop = useCallback(',
    '    () =>',
    '      halt(),',
    '    [rows],',
    '  )',
    '  const size = measure(',
    '    stop,',
    '  )',
    '  const halt = () => {',
    '    post(size)',
    '  }',
    '  return 1',
  ]
  const returned = { line: 18, has: 'return 1' }

  // Act
  const drawn = [
    await tourOf(body, [returned, { line: 6, has: 'post(text)' }]),
    await tourOf(body, [returned, { line: 9, has: 'halt()' }]),
    await tourOf(body, [returned, { line: 16, has: 'post(size)' }]),
  ]
  const refused = [
    await tourOf(body, [returned, { line: 6, has: 'const send' }]),
    await tourOf(body, [returned, { line: 12, has: 'measure(' }]),
    await tourOf(body, [returned, { line: 13, has: 'stop,' }]),
    await tourOf(body, [returned, { line: 10, has: '[rows]' }]),
    await tourOf(body, [returned, { line: 15, has: 'halt = () => {' }]),
  ]

  // Assert
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
  assert.deepEqual(refused.map(refusedPlaceOf), [
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
  ])
})

// Value: protects=the reader of a tour that takes a guard's return and then the ordinary one, the most common mistake of a chat; fails_when=an arrow function inside the cited statement lets the statement pass as the arrow's own line, or the arrow function cited by itself is refused; why_new=Codex check of 0.2.196 (sourceFlowOf.ts:357); seam=the lines of an invented function
test('a tour does not go from a guard to the ordinary return, also when that return holds an arrow function', async () => {
  // Arrange
  const body = [
    '  if (isBad) return []',
    '  const ids = rows.map((row) => row.id)',
    '  return rows.filter((row) => ids.has(row))',
    '  log(rows.some((row: Row): boolean => row.isOld))',
    '  const steps = [',
    '    async (row) => save(row)',
    '  ]',
  ]
  const guard = { line: 6, has: 'return []' }
  const thenCite = (line: number, has: string) =>
    tourOf(body, [guard, { line, has }])

  // Act
  const refused = [
    await thenCite(8, 'return rows.filter((row) => ids.has(row))'),
    await thenCite(8, 'rows.filter('),
    await thenCite(7, 'const ids = rows.map((row) => row.id)'),
  ]
  const drawn = [
    await thenCite(8, 'ids.has(row)'),
    await thenCite(8, '(row) => ids.has(row)'),
    await thenCite(9, '(row: Row): boolean => row.isOld'),
    await thenCite(11, 'async (row) => save(row)'),
  ]

  // Assert
  assert.deepEqual(refused.map(refusedPlaceOf), [
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
    'steps[2] after steps[1]',
  ])
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
})

// Value: protects=the reader of a tour through two files that each have a function of one name; fails_when=the call of the other file's own function counts as a call of the one that was left, so a line behind its return is drawn; why_new=hosted review of 0.2.196 (explainer-patterns.mjs:293); seam=the lines of two invented files
test('a call of another file’s own function does not enter the function of the same name again', async () => {
  // Arrange
  const own = [
    'export function finish(row) {',
    '  return row',
    '}',
    'export function close(row) {',
    '  finish(row)',
    '}',
  ]

  // Act
  const outcomes = [
    await tourThroughNamesake('src/close.ts', own, 'finish(row)'),
    await tourThroughNamesake(
      'src/close.ts',
      own.with(0, 'const finish = (row) => {'),
      'finish(row)',
    ),
    // Many projects end no statement with a semicolon.
    await tourThroughNamesake(
      'src/close.ts',
      ['export type Done = Promise<void>', ...own],
      'finish(row)',
    ),
    await tourThroughNamesake(
      'src/close.ts',
      [
        'export const size = most',
        'function finish(row) {',
        '}',
        ...own.slice(3),
      ],
      'finish(row)',
    ),
  ]

  // Assert
  assert.deepEqual(outcomes.map(refusedPlaceOf), [
    'steps[2] after steps[0]',
    'steps[2] after steps[0]',
    'steps[2] after steps[0]',
    'steps[2] after steps[0]',
  ])
})

// Value: protects=the author of a true tour that calls a function again from another file; fails_when=a file that imports the name, is handed it, calls it on an object, or shares it with its package is taken to mean its own function, and the right figure is refused; why_new=hosted review of 0.2.196 (explainer-patterns.mjs:293), the cases a stricter rule must not refuse; seam=the lines of two invented files
test('a call by name enters a function again wherever the other file can mean it', async () => {
  // Arrange
  const close = ['export function close(row) {', '  finish(row)', '}']
  const ownFinish = ['export function finish(row) {', '  return row', '}']

  // Act
  const drawn = [
    await tourThroughNamesake('src/close.ts', close, 'finish(row)'),
    await tourThroughNamesake(
      'src/close.ts',
      ["import { finish } from './job'", ...close],
      'finish(row)',
    ),
    // The function of another file can be handed over.
    await tourThroughNamesake(
      'src/close.ts',
      [...ownFinish, ...close.with(0, 'function close(row, { finish }) {')],
      'finish(row)',
    ),
    await tourThroughNamesake(
      'src/close.ts',
      [...ownFinish, ...close.with(1, '  job.finish(row)')],
      'job.finish(row)',
    ),
    // A method is not what a bare name calls.
    await tourThroughNamesake(
      'src/close.ts',
      [
        'class Door {',
        '  finish(row) {',
        '    return row',
        '  }',
        '}',
        ...close,
      ],
      'finish(row)',
    ),
    // Only the function itself knows the name of an expression.
    await tourThroughNamesake(
      'src/close.ts',
      ['const local = function finish(row) { return row }', ...close],
      'finish(row)',
    ),
    await tourThroughNamesake(
      'src/close.ts',
      [
        'const local =',
        '  function finish(row) {',
        '    return row',
        '  }',
        ...close,
      ],
      'finish(row)',
    ),
    await tourThroughNamesake(
      'src/close.ts',
      [
        'function rows() {',
        '  log(1)',
        '  { log(2) }',
        '  function finish() {}',
        '}',
        ...close,
      ],
      'finish(row)',
    ),
    await tourThroughNamesake(
      'src/close.ts',
      ['const kind = typeof', 'function finish(row) {', '}', ...close],
      'finish(row)',
    ),
    // The constant can hold what another file gives.
    await tourThroughNamesake(
      'src/close.ts',
      ['const finish = isOld ? jobs.first : (row) => {', '}', ...close],
      'finish(row)',
    ),
    // Without an import or export the functions of all scripts of a page share their names.
    await tourThroughNamesake(
      'page/close.js',
      ['function finish(row) {', '}', 'finish(1)'],
      'finish(1)',
    ),
    // Two functions of one package can carry one name with other parameters.
    await tourThroughNamesake(
      'src/Close.kt',
      [
        'fun finish(row: Row) {',
        '  return',
        '}',
        'fun close() {',
        '  finish(1)',
        '}',
      ],
      'finish(1)',
    ),
  ]

  // Assert
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
})

// Value: protects=the author of the same tour in Python, whose blocks have no braces; fails_when=a step in the `except` or `finally` around a cited `raise` is refused, or one that no error reaches is drawn; why_new=review of 0.2.196 (explainer-patterns.mjs:274); seam=the lines of an invented module
test('a tour may go from a raise to its except in Python, and not on inside the try', async () => {
  // Arrange
  const sources = {
    'src/save.py': [
      'def caller():',
      '    save(1)',
      '',
      'def save(note):',
      '    try:',
      '        if note:',
      '            raise ValueError(note)',
      '        send(note)',
      '    except ValueError as error:',
      '        report(error)',
      '    finally:',
      '        close()',
    ],
  }
  const tourThroughSave = (...lines: { line: number; has: string }[]) => {
    const cite = (line: number, has: string) => ({
      path: 'src/save.py',
      line,
      has,
    })
    return outcomeOf(
      [
        {
          id: 'save',
          kind: 'code-step-tour',
          title: 'A note that fails',
          point: 'The error is reported.',
          parts: [
            { id: 'caller', label: 'caller', ...cite(1, 'def caller') },
            { id: 'save', label: 'save', ...cite(4, 'def save') },
          ],
          steps: [
            {
              from: 'caller',
              to: 'save',
              label: 'saves',
              ...cite(2, 'save(1)'),
            },
            ...lines.map(({ line, has }) => ({
              from: 'save',
              to: 'save',
              label: 'goes on',
              ...cite(line, has),
            })),
          ],
        },
      ],
      { sources },
    )
  }
  const raised = { line: 7, has: 'raise ValueError' }

  // Act
  const caught = await tourThroughSave(
    raised,
    { line: 10, has: 'report(error)' },
    { line: 12, has: 'close()' },
  )
  const inside = await tourThroughSave(raised, { line: 8, has: 'send(note)' })

  // Assert
  assert.match(caught, /^<figure class="codebook-explainer"/)
  assert.match(
    inside,
    /steps\[2\]\.line: goes on in the function that steps\[1\] left at src\/save\.py:7\./,
  )
})

// Value: protects=the author of a tour through a function that calls itself in what it returns, and the reader of one that calls another function of that name; fails_when=the returned call does not count as entering the function again, or that of `queue.work()` in `work` does; why_new=review of 0.2.196 (explainer-patterns.mjs:274 and :318); seam=the lines of an invented function
test('a tour may go from a return that calls its own function to its first line, not from one that calls a namesake', async () => {
  // Arrange
  const tourWith = (returned: string) =>
    tourOf(
      ['  if (isDone) return 0', `  return 1 + ${returned}`],
      [
        { line: 6, has: 'if (isDone)' },
        { line: 7, has: returned },
        { line: 6, has: 'return 0' },
      ],
    )

  // Act
  const drawn = [
    await tourWith('work(next)'),
    await tourWith('this.work(next)'),
    await tourWith('sum(...work(next))'),
  ]
  const refused = [
    await tourWith('queue.work()'),
    await tourWith('queue?.work<Row>()'),
  ]

  // Assert
  for (const outcome of drawn)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
  for (const outcome of refused)
    assert.match(
      outcome,
      /steps\[3\]\.line: goes on in the function that steps\[2\] left at src\/work\.ts:7\./,
    )
})

// Value: protects=a password of one file that the words beside another file's figure repeat, on the same page, also where a newer Codebook names the file with its line; fails_when=each figure is checked against its own files only, or `src/door.ts:2` names no file; why_new=review of 0.2.196 (explainer-patterns.mjs:138); seam=the door's file with hidden values
test('words that repeat a hidden value are refused in every figure of the page, whichever of them names the file', async () => {
  // Arrange
  const bell: ExplainerRecord = {
    id: 'ring-lines',
    kind: 'numbered-callouts',
    title: 'What ring does',
    point: 'It asks with guest-list-7.',
    code: { path: 'src/bell.ts', line: 3, endLine: 6 },
    callouts: [
      { line: 3, has: 'function ring', text: 'Begins.' },
      { line: 4, has: 'await openDoor', text: 'Waits.' },
      { line: 5, has: 'greet(name)', text: 'Greets.' },
    ],
  }
  const door = withValueAt(DOOR_CALLOUTS, 'callouts.0.has', 'motor.unlock(')
  const newer: ExplainerRecord = {
    id: 'later',
    kind: 'value-map',
    point: 'It asks with guest-list-7.',
    at: 'src/door.ts:2',
  }

  // Act
  const beside = await outcomeOf([bell, door], { sources: DOOR_WITH_SECRETS })
  const alone = await outcomeOf([bell], { sources: DOOR_WITH_SECRETS })
  const later = await outcomeOf([newer], {
    sources: DOOR_WITH_SECRETS,
    version: 99,
  })

  // Assert
  const refusal =
    '1 place in the figures (explainers) must be corrected:\n- records[0].point repeats a text that Codebook hides on line 2 of src/door.ts, because it can be a secret. Say or cite something else.'
  assert.deepEqual([beside, later], [refusal, refusal])
  assert.match(alone, /^<figure class="codebook-explainer"/)
})

// Value: protects=the reader who takes hidden lines for empty ones, and the chat that cites one again and again; fails_when=a line that is hidden whole is drawn without the mask, or the refusal does not say which lines show nothing; why_new=review of 0.2.196 (maskSecretSourceValues.ts:21 and explainer-patterns.mjs:161); seam=none (the real search)
test('every hidden line carries the mask, and citing one names all the lines that show nothing', async () => {
  // Arrange
  const sources = {
    'src/door.ts': [
      'export const secret = `inner-1',
      '  inner-2',
      '',
      '  inner-3',
      '`',
      'export const angle = 90',
      'export const speed = 2',
      'export const label = 1',
    ],
  }
  const record = {
    ...DOOR_CALLOUTS,
    code: { path: 'src/door.ts', line: 1, endLine: 8 },
    callouts: [
      { line: 6, has: 'angle = 90', text: 'A whole opening.' },
      { line: 7, has: 'speed = 2', text: 'Slow.' },
      { line: 8, has: 'label =', text: 'Shown on the bell.' },
    ],
  }
  const citesHidden = withValueAt(
    withValueAt(record, 'callouts.0.line', 4),
    'callouts.0.has',
    'inner-3',
  )

  // Act
  const html = await outcomeOf([record], { sources })
  const refusal = await outcomeOf([citesHidden], { sources })
  const shown = [
    ...html.matchAll(/<span data-line="[1-5]" class="xp-line">(.*)\n/g),
  ].map(([, line]) => line)

  // Assert
  assert.deepEqual(shown, [
    'export const secret = [masked]',
    '  [masked]',
    '',
    '  [masked]',
    '[masked]',
  ])
  assert.equal(
    refusal.split('\n')[1],
    '- “open-lines” callouts[0].line: nothing of src/door.ts:4 is shown, because lines 2 to 5 can hold a secret. Cite a line outside them, or say it in a sentence.',
  )
})

// Value: protects=the reader who looks for the cited piece in a very long line, such as an element with many classes; fails_when=the line is cut before the piece; why_new=review of 0.2.196 (explainer-patterns.mjs:375); seam=an invented file with one long line
test('a very long line is cut around the piece a figure cites of it, in all three patterns', async () => {
  // Arrange
  const lines = [...DOOR_SOURCES['src/door.ts']!]
  lines[9] = `  await motor.turn(${'1 + '.repeat(100)}90, openSlowly) // ${'x'.repeat(400)}`
  const cited = 'openSlowly'
  const table = withValueAt(
    withValueAt(DOOR_TABLE, 'rows.2.line', 10),
    'rows.2.has',
    cited,
  )
  const tour = withValueAt(DOOR_TOUR, 'steps.2.has', cited)
  const callouts = withValueAt(DOOR_CALLOUTS, 'callouts.0.has', cited)

  // Act
  const html = await outcomeOf([table, tour, callouts], {
    sources: { ...DOOR_SOURCES, 'src/door.ts': lines },
  })
  const cuts = [
    ...html.matchAll(
      /(…[^<\n]*openSlowly[^<\n]*…)<i class="line-cut" lang="en">([^<]*)<\/i>/g,
    ),
  ].map(([, line, note]) => [line?.length, note])

  // Assert: the row, the lit line of the step and the numbered line.
  assert.deepEqual(cuts, [
    [400, ' [cut: this line has 838 characters]'],
    [400, ' [cut: this line has 838 characters]'],
    [400, ' [cut: this line has 838 characters]'],
  ])
})

/** One record of each kind the publisher draws; together they hold every type of an input and of a part. */
const RECORD_OF_EACH_KIND = Object.values(EXPLAINER_SAMPLES).flatMap(
  ({ records }) => records,
)

/** Draws a record with the invented project it cites, in a field of the given version. */
const outcomeOfAny = (
  record: ExplainerRecord,
  version: number,
): Promise<string> => {
  const samples = Object.values(EXPLAINER_SAMPLES).find(({ records }) =>
    records.some(({ kind }) => kind === record.kind),
  )
  return outcomeOf([record], {
    version,
    sources: samples?.sources ?? DOOR_SOURCES,
    earlier: samples?.earlier,
  })
}

/** The path of every object of a record, the record itself as an empty one. */
const objectPlacesOf = (record: ExplainerRecord): string[] => [
  '',
  ...new Set(
    placesOf(record).flatMap((path) => {
      const keys = path.split('.')
      return (
        keys
          .map((_key, index) => keys.slice(0, index).join('.'))
          // A list is no object: its items have numbers for names.
          .filter((_place, index) => index > 0 && !/^\d+$/.test(keys[index]!))
      )
    }),
  ),
]

// Value: protects=the reader question that is answered by a file only a figure shows; fails_when=the page guide of the extension knows other kinds or fields of figures than the publisher draws, at any depth of a record; why_new=review of 0.2.196 (wikiPageGuideOf.ts:164 and :139), and the nested fields of Cycle 0208; seam=none (the publisher's own refusals)
test('the page guide knows the kinds and the fields of figures the publisher draws', async () => {
  // Arrange: at each object of a record, the publisher lists the fields it knows there; none where the author chooses the names.
  const refusal = await outcomeOf([{ ...DOOR_CALLOUTS, kind: 'a-newer-kind' }])
  const kinds = /it draws ([a-z, -]+)\./.exec(refusal)?.[1]?.split(', ')
  const newest = await newestExplainerVersion()
  const places: {
    record: ExplainerRecord
    place: string
    listed: string[] | undefined
  }[] = []
  for (const record of RECORD_OF_EACH_KIND)
    for (const place of objectPlacesOf(record)) {
      const path = place ? `${place}.colour` : 'colour'
      const outcome = await outcomeOfAny(
        withValueAt(record, path, 'red'),
        newest,
      )
      const listed = outcome.match(
        /colour: is no field here; the fields are ([\w, ]+)\./,
      )?.[1]
      places.push({ record, place, listed: listed?.split(', ') })
    }
  // Every name that stands in a list of the publisher or of the extension.
  const names = new Set([
    'colour',
    ...places.flatMap(({ listed }) => listed ?? []),
    ...(JSON.stringify(WIKI_FIGURE_FORMS).match(/\w+/g) ?? []),
  ])

  // Act
  const different: string[] = []
  let compared = 0
  for (const { record, place, listed } of places)
    for (const name of names) {
      const path = place ? `${place}.${name}` : name
      if (placesOf(record).some((held) => `${held}.`.startsWith(`${path}.`)))
        continue
      compared += 1
      const isListed = listed === undefined || listed.includes(name)
      if (isKnownFigure(withValueAt(record, path, 'x')) !== isListed)
        different.push(`${record.kind} ${path}`)
    }

  // Assert
  assert.deepEqual(kinds, Object.keys(WIKI_FIGURE_FORMS))
  assert.ok(compared > 1_000, `${compared} fields were compared`)
  assert.deepEqual(different, [])
})

// Value: protects=the reader of a Wiki that a newer Codebook wrote: a figure this one prints as a notice routes no question to a file nobody can see there; fails_when=a known kind with a newer field, at the top or in a cited line, counts as drawn in the page guide or in the publisher alone; why_new=review of 0.2.196 (wikiPageGuideOf.ts:139); seam=none (the publisher's own page)
test('a figure is known to the page guide exactly when the publisher draws it', async () => {
  // Arrange
  const newer = [
    withValueAt(DOOR_TABLE, 'colour', 'red'),
    withValueAt(DOOR_TABLE, 'rows.0.colour', 'red'),
    withValueAt(DOOR_TOUR, 'steps.1.colour', 'red'),
    withValueAt(DOOR_CALLOUTS, 'code.colour', 'red'),
    { ...DOOR_CALLOUTS, kind: 'value-map' },
    withValueAt(BELL_MODEL, 'inputs.0.colour', 'red'),
    withValueAt(BELL_MODEL, 'inputs.0.type', 'choice'),
    withValueAt(BELL_MODEL, 'show.0.lanes.1.marks.colour', 'red'),
    withValueAt(BELL_MODEL, 'show.0.type', 'map'),
    withValueAt(BELL_MODEL, 'tables.presses.colour', 'red'),
    withValueAt(BELL_MODEL, 'cases', WAITS_MODEL.cases),
    withValueAt(WAITS_MODEL, 'cases.values.1.colour', 'red'),
    withValueAt(PRICE_MODEL, 'say.0.colour', 'red'),
  ]

  // Act
  const isDrawn: boolean[] = []
  for (const record of [...RECORD_OF_EACH_KIND, ...newer]) {
    const outcome = await outcomeOfAny(record, 99)
    assert.match(outcome, /^<figure class="codebook-explainer"/)
    isDrawn.push(!outcome.includes('this figure needs a newer Codebook'))
  }

  // Assert: a record of each kind is drawn, and the newer ones are not.
  assert.deepEqual(isDrawn, [
    ...RECORD_OF_EACH_KIND.map(() => true),
    ...newer.map(() => false),
  ])
  assert.deepEqual(
    [...RECORD_OF_EACH_KIND, ...newer].map(isKnownFigure),
    isDrawn,
  )
})

// Value: protects=the reader who learns from a table which branch does what; fails_when=two rows with swapped branches pass, although the cited line itself says under which condition it returns; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:178); seam=the lines of an invented function; no_claim=a branch whose condition is not the cited piece itself, which the author has to read
test('a row that cites a return for the opposite of the condition on its line is refused', async () => {
  // Arrange
  const sources = {
    'src/may.ts': [
      'export function may(isOk, isLate) {',
      '  if (!isLate) return early()',
      '  if (isOk) return true',
      '  return false',
      '}',
    ],
  }
  const cite = (line: number, has: string) => ({
    path: 'src/may.ts',
    line,
    has,
  })
  const table = (whenOk: number, whenNot: number, late: string) => ({
    id: 'may',
    kind: 'decision-table',
    title: 'Who may',
    point: 'Only ok may.',
    conditions: [
      { id: 'late', label: 'It is late', ...cite(2, late) },
      { id: 'ok', label: 'It is ok', ...cite(3, 'isOk') },
    ],
    rows: [
      {
        when: { late: late !== 'isLate', ok: 'any' },
        result: 'Too early.',
        ...cite(2, 'return early()'),
      },
      {
        when: { late: late === 'isLate', ok: true },
        result: 'Yes.',
        ...cite(whenOk, 'return'),
      },
      {
        when: { late: late === 'isLate', ok: false },
        result: 'No.',
        ...cite(whenNot, 'return'),
      },
    ],
  })

  // Act
  const right = await outcomeOf([table(3, 4, 'isLate')], { sources })
  const negated = await outcomeOf([table(3, 4, '!isLate')], { sources })
  const swapped = await outcomeOf([table(4, 3, 'isLate')], { sources })

  // Assert
  assert.match(right, /^<figure class="codebook-explainer"/)
  assert.match(negated, /^<figure class="codebook-explainer"/)
  assert.equal(
    swapped.split('\n')[1],
    '- “may” rows[2].when.ok: must be true, because src/may.ts:3 returns there only when the piece cited by conditions[1] is true.',
  )
})

// Value: protects=the author whose table cites the same word in two functions; fails_when=a row is judged by a condition that stands in another function, where the word can mean something else; why_new=self review of Cycle 0198's fixes; seam=the lines of two invented functions
test('a row is not judged by a condition that another function names with the same word', async () => {
  // Arrange
  const cite = (line: number, has: string) => ({
    path: 'src/may.ts',
    line,
    has,
  })
  const table = {
    id: 'may',
    kind: 'decision-table',
    title: 'Who may',
    point: 'The guest may.',
    conditions: [{ id: 'guest', label: 'A guest rings', ...cite(2, 'isOk') }],
    rows: [
      { when: { guest: true }, result: 'No.', ...cite(3, 'return 0') },
      { when: { guest: false }, result: 'Yes.', ...cite(6, 'return 1') },
    ],
  }

  // Act
  const outcome = await outcomeOf([table], {
    sources: {
      'src/may.ts': [
        'export function ring(isOk) {',
        '  log(isOk)',
        '  return 0',
        '}',
        'export function open(isOk) {',
        '  if (isOk) return 1',
        '}',
      ],
    },
  })

  // Assert
  assert.match(outcome, /^<figure class="codebook-explainer"/)
})

// Protects: a screen reader on a page in another language. Fails when the name a record has inside, which nobody sees, decides whether Codebook's own heading beside it is read as English.
test('Codebook’s own words are declared English whatever name the record has inside', async () => {
  // Act
  const html = await outcomeOf([{ ...DOOR_TABLE, id: 'Source' }], {
    language: 'ja',
  })

  // Assert
  assert.match(html, /<th [^>]*lang="en"[^>]*>Result<\/th>/)
  assert.match(html, /<th [^>]*lang="en"[^>]*>Source<\/th>/)
})
