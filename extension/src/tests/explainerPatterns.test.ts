import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DOOR_CALLOUTS,
  DOOR_SOURCES,
  DOOR_TABLE,
  DOOR_TOUR,
  type ExplainerRecord,
  loadExplainerModule,
} from './utils/explainerRecords'

/** The slot a chat writes into a page for each record. */
const slotsOf = (records: readonly ExplainerRecord[]): string =>
  records
    .map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`)
    .join('')

/**
 * Draws records into a page of the invented project, or answers the refusal's sentence.
 * Called by the tests of this file.
 * @param records - The records as a chat writes them.
 * @param options.contentHtml - The page's content; one slot for each record when omitted.
 * @param options.version - The version of the field; 1 when omitted.
 * @param options.shown - The lines of files as Codebook may show them, where they differ from the file's.
 * @returns The page's content with its figures, or the message of the refusal.
 */
async function outcomeOf(
  records: readonly ExplainerRecord[],
  options: {
    contentHtml?: string
    version?: number
    sources?: Record<string, string[]>
    shown?: Record<string, string[]>
  } = {},
): Promise<string> {
  const { renderWikiExplainers } = await loadExplainerModule()
  const sources = options.sources ?? DOOR_SOURCES
  try {
    return renderWikiExplainers(
      {
        contentHtml: options.contentHtml ?? slotsOf(records),
        explainers: { version: options.version ?? 1, records },
      },
      {
        sourceOf: (path) => {
          const raw = sources[path]
          return raw && { raw, shown: options.shown?.[path] ?? raw }
        },
        hrefOf: (path, line) => `vscode://sample/${path}:${line}`,
      },
    ).contentHtml
  } catch (error) {
    return (error as Error).message
  }
}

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

// Value: protects=a possible secret of the learner's source in the chat, the terminal and the page; fails_when=a refusal repeats the piece that touches a hidden part or quotes the line as the file has it, or the figure shows it; why_new=Cycle 0198; seam=`shown` stands for the search, which wikiFigures.test.ts runs for real
test('a hidden part of a line is not shown in a figure, not repeated by a refusal, and no piece that touches it is accepted', async () => {
  // Arrange: the file's line 2 holds a value that Codebook hides.
  const hidden = {
    'src/door.ts': DOOR_SOURCES['src/door.ts']!.map((line, index) =>
      index === 1 ? '  const isGuest = [masked]' : line,
    ),
  }
  const elsewhere = structuredClone(DOOR_TABLE)
  elsewhere.conditions[0]!.has = 'const isGuest'
  const quoted = structuredClone(DOOR_TABLE)
  quoted.conditions[0]!.has = 'no such words'
  const drawn = structuredClone(DOOR_CALLOUTS)
  drawn.code = { path: 'src/door.ts', line: 1, endLine: 12 }

  // Act
  const refused = await outcomeOf([DOOR_TABLE], { shown: hidden })
  const accepted = await outcomeOf([elsewhere], { shown: hidden })
  const refusedWithTheLine = await outcomeOf([quoted], { shown: hidden })
  const figure = await outcomeOf([drawn], { shown: hidden })

  // Assert
  assert.equal(
    refused,
    '1 place in the figures (explainers) must be corrected:\n- “may-open” conditions[0].line: the piece in “has” touches a part that Codebook hides because it can be a secret. Cite another piece of the line, or another line.',
  )
  assert.match(accepted, /^<figure class="codebook-explainer"/)
  assert.ok(
    refusedWithTheLine.endsWith('Line 2 is “const isGuest = [masked]”.'),
  )
  assert.ok(figure.includes('const isGuest = [masked]'))
  assert.equal(figure.includes('visitor.kind'), false)
})

// Value: protects=a possible secret on a line that a table quotes beside a result or that stands near the running line of a tour; fails_when=only Numbered Callouts show the lines with their hidden parts; why_new=Cycle 0198; seam=`shown` stands for the search, which wikiFigures.test.ts runs for real
test('a table and a tour show a line with its hidden part hidden too', async () => {
  // Arrange: line 4 gives a row its result, and line 9 stands beside the running line 10.
  const shown = {
    'src/door.ts': DOOR_SOURCES['src/door.ts']!.map((line, index) =>
      index === 3 ? '  return [masked]' : index === 8 ? '  if [masked]' : line,
    ),
  }
  const table = structuredClone(DOOR_TABLE)
  table.rows[2]!.has = 'return'

  // Act
  const html = await outcomeOf([table, DOOR_TOUR], { shown })

  // Assert
  assert.equal(rowsOf(html)[2]?.[3], 'return [masked] src/door.ts:4')
  assert.ok(html.includes('data-line="9" class="xp-line">  if [masked]\n'))
  assert.equal(/return (?:true|null)/.test(html), false)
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

/** Lists the path of every text, number and nested value of a record, such as `rows.0.when.guest`. */
function placesOf(value: unknown, path = ''): string[] {
  if (typeof value !== 'object' || value === null) return [path]
  return Object.entries(value).flatMap(([key, nested]) =>
    placesOf(nested, path ? `${path}.${key}` : key),
  )
}

/** Answers a copy of a record with one place replaced. */
function withValueAt(
  record: ExplainerRecord,
  path: string,
  replacement: unknown,
): ExplainerRecord {
  const copy = structuredClone(record)
  const keys = path.split('.')
  const last = keys.pop() ?? ''
  const holder = keys.reduce<Record<string, unknown>>(
    (nested, key) => nested[key] as Record<string, unknown>,
    copy,
  )
  holder[last] = replacement
  return copy
}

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
  const kind = await outcomeOf([{ ...DOOR_CALLOUTS, kind: 'trace-table' }])

  // Assert
  assert.equal(
    field,
    '1 place in the figures (explainers) must be corrected:\n- “open-lines” colour: is no field here; the fields are id, kind, title, point, code, callouts.',
  )
  assert.equal(
    kind,
    '1 place in the figures (explainers) must be corrected:\n- “open-lines” kind: “trace-table” is no kind this Codebook draws; it draws decision-table, code-step-tour, numbered-callouts.',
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
  const kept = await outcomeOf([newer, DOOR_CALLOUTS], { version: 2 })
  const refused = await outcomeOf([newer, wrongLine], { version: 2 })

  // Assert
  assert.equal(
    textOf(kept.slice(0, kept.indexOf('</figure>'))),
    'How the angle changes It ends at ninety. Trace Table: this figure needs a newer Codebook.',
  )
  assert.ok(kept.includes('data-explainer="numbered-callouts"'))
  assert.match(refused, /callouts\[0\]\.line: .* It stands on line 10\.$/)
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

/** The tour with a step at each given line of `src/door.ts`, after the bell's own. */
const tourThrough = (
  ...steps: { line: number; has: string; inferred?: string }[]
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

// Value: protects=the reader who takes a tour for something that can happen; fails_when=a tour goes on in a function after its return (as a model's first tour did: "no such user: returns null", then the password check), or a true path is refused: a guard that does not return on this path and says so, a function that runs again and says so, or a return in another function; why_new=outside review of Cycle 0198's plan; seam=the invented project's lines
test('a tour that goes on in a function after its return is refused unless the step says why', async () => {
  // Arrange
  const guard = { line: 9, has: 'return null' }
  const motor = { line: 10, has: 'motor.turn(90)' }
  const answer = { line: 11, has: 'return visitor.name' }

  // Act
  const afterGuard = await outcomeOf([tourThrough(guard, motor)])
  const guardExplained = await outcomeOf([
    tourThrough({ ...guard, inferred: 'the visitor may open here' }, motor),
  ])
  const afterReturn = await outcomeOf([tourThrough(answer, motor)])
  const runsAgain = await outcomeOf([
    tourThrough(answer, { ...motor, inferred: 'the bell rings a second time' }),
  ])
  const returnElsewhere = await outcomeOf([
    tourThrough({ line: 4, has: 'return true' }, motor),
  ])

  // Assert
  assert.equal(
    afterGuard.split('\n')[1],
    '- “ring-tour” steps[2].line: goes on in the function that steps[1] left at src/door.ts:9. A tour is one path that can really happen: leave out the step of the other case, or show the cases in a decision-table. If line 9 does not return on this path, say so in steps[1].inferred.',
  )
  assert.equal(
    afterReturn.split('\n')[1],
    '- “ring-tour” steps[2].line: goes on in the function that steps[1] left at src/door.ts:11. A tour is one path that can really happen: leave out the step of the other case, or show the cases in a decision-table. If the function really runs again, say so in steps[2].inferred.',
  )
  for (const outcome of [guardExplained, runsAgain, returnElsewhere])
    assert.match(outcome, /^<figure class="codebook-explainer"/)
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
    '- “ring-tour” steps[1].from: “rule” is not reached yet; a step starts at a part an earlier step reached.',
  )
  assert.equal(
    idle.split('\n')[1],
    '- “ring-tour” parts[2].id: no step reaches “rule”; take the part out or add its step.',
  )
})

// Value: protects=the reader of Numbered Callouts, which mark three to six lines; fails_when=two or seven callouts, a callout outside the shown code or two on one line pass; why_new=outside review of Cycle 0198's plan (3 to 6); seam=the invented project's lines
test('Numbered Callouts hold three to six lines of the shown code, each once', async () => {
  // Arrange
  const [first, second, third] = DOOR_CALLOUTS.callouts
  const withCallouts = (...callouts: unknown[]) => [
    { ...DOOR_CALLOUTS, callouts },
  ]

  // Act
  const outcomes = [
    await outcomeOf(withCallouts(first, second)),
    await outcomeOf(withCallouts(...Array.from({ length: 7 }, () => first))),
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
  assert.deepEqual(outcomes, [
    ['- “open-lines” callouts: has 2 items; write 3 to 6.'],
    ['- “open-lines” callouts: has 7 items; write 3 to 6.'],
    ['- “open-lines” callouts[2].line: lies outside the shown lines 7 to 12.'],
    ['- “open-lines” callouts[3].line: line 8 has a callout already.'],
  ])
})

// Value: protects=the reader of a figure whose words fit their places, and the chat that mistyped an id or a line range; fails_when=a text longer than its place, a control character, a piece too short to be found, an id written twice or unknown, or a range outside the file passes, or is refused without its place; why_new=Cycle 0198; seam=the invented project's lines
test('a text, an id or a line range that does not fit is refused, naming its place', async () => {
  // Arrange: each case changes one place of a record that holds.
  const cases: [ExplainerRecord, string, unknown][] = [
    [DOOR_TABLE, 'title', 'x'.repeat(81)],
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
    '- “may-open” title: has 81 characters; at most 80 fit.',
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

// Value: protects=the reader of a page without its script, and of a file with a line of thousands of characters; fails_when=the code of every step stands open at once, or a very long line is printed whole; why_new=Cycle 0198; seam=an invented file with one long line
test('a tour is printed with the code of its first step open, and a very long line is cut', async () => {
  // Arrange
  const lines = [...DOOR_SOURCES['src/bell.ts']!]
  lines[4] = `  greet(name) // ${'x'.repeat(500)}`

  // Act
  const html = await outcomeOf([DOOR_TOUR], {
    sources: { ...DOOR_SOURCES, 'src/bell.ts': lines },
  })
  const longLine = /data-line="5" class="xp-line">([^<]*)\n/.exec(html)?.[1]

  // Assert
  assert.deepEqual(html.match(/data-panel="\d+"(?: hidden)?/g), [
    'data-panel="0"',
    'data-panel="1" hidden',
    'data-panel="2" hidden',
    'data-panel="3" hidden',
  ])
  assert.equal(longLine?.length, 240)
  assert.ok(longLine?.endsWith('x…'))
})

// Value: protects=the reader's browser and the chat's context on a page of many figures; fails_when=a page may hold any number of records, characters or elements; why_new=outside review of Cycle 0198's plan (budget of a whole page); seam=none
test('a page holds a bounded number of figures, characters and drawn elements', async () => {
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
  const tooMany = await outcomeOf(named(25))
  const tooWide = await outcomeOf(named(24, ' '.repeat(5_000)))
  const tooDense = await outcomeOf(
    Array.from({ length: 24 }, (_unused, index) => longTour(`tour-${index}`)),
    { sources },
  )

  // Assert
  assert.equal(tooMany, 'a page holds at most 24 figures; this one has 25.')
  assert.equal(
    tooWide,
    'the records of a page hold at most 100000 characters; write shorter texts or split the page.',
  )
  assert.match(
    tooDense,
    /- the figures of this page need \d{4} elements; at most 6000 fit\. Move some to another page\.$/,
  )
})

// Value: protects=the learner on whose reader's origin the page script runs; fails_when=the script turns text into markup or code, asks the network, starts something by itself or moves anything; why_new=Cycle 0198 (acceptance criteria 3 and 4); seam=the script's text; surviving=what it does in a page (Reader DOM check)
test('the script and the style of a page with figures build nothing from text, start nothing and move nothing', async () => {
  // Arrange
  const { explainerScript, EXPLAINER_STYLES } = await loadExplainerModule()

  // Act
  const script = explainerScript()

  // Assert
  assert.doesNotMatch(
    script,
    /innerHTML|outerHTML|insertAdjacent|document\.write|\beval\b|\bFunction\(|\bimport\b|\bfetch\b|XMLHttpRequest|setTimeout|setInterval|requestAnimationFrame|\bscroll|<\/script/,
  )
  assert.deepEqual(script.match(/createElement\([^)]*\)/g), [
    "createElement('button')",
  ])
  assert.doesNotMatch(EXPLAINER_STYLES, /transition|animation|url\(|@import|</)
})
