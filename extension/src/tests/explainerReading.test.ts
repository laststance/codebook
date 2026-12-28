import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createContext, runInContext } from 'node:vm'

import { readFigureSource } from '../wikiFigureSource'

import { outcomeOf, withValueAt } from './utils/explainerOutcomeOf'
import {
  loadExplainerModule,
  type ExplainerRecord,
} from './utils/explainerRecords'
import { loadExplainerFamily } from './utils/loadExplainerFamily'
import {
  CODE_LINKS,
  CODE_TRACKS,
  DOCK_DETAILS,
  DOCK_LEVELS,
  DOCK_STEPS,
  HARBOUR_SOURCES,
  READING_RECORDS,
  SHIP_TYPES,
  SIGNAL_EXAMPLES,
} from './utils/readingRecords'

/** Draws a record into a page of the harbour, or answers the refusal. */
const drawn = (
  record: ExplainerRecord,
  sources: Record<string, string[]> = HARBOUR_SOURCES,
): Promise<string> => outcomeOf([record], { version: 3, sources })
/** What a reader sees of printed markup: its words, without the parts that are hidden. */
const wordsOf = (html: string): string =>
  html
    .replace(/<(\w+)[^>]* hidden[^>]*>.*?<\/\1>/gs, '')
    .replace(/<[^>]+>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#39;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replace(/\s+/g, ' ')
    .trim()
/** The elements of printed markup that carry an attribute, as the reader sees their words. */
const wordsWith = (html: string, attribute: string): string[] =>
  Array.from(
    html.matchAll(
      new RegExp(`<(\\w+)[^>]* ${attribute}[^>]*>(.*?)</\\1>`, 'gs'),
    ),
    ([, , inside]) => wordsOf(inside ?? ''),
  )
/** The places a refusal names, each with its sentence. */
const refusalsOf = (outcome: string): string[] =>
  outcome
    .split('\n- ')
    .slice(1)
    .map((line) => line.replace(/^“[^”]+” /, ''))

/** A field as a figure shows it when its type is hidden. @example hiddenField('pin') // => the name, then the mask */
const hiddenField = (name: string): string => [name, '[masked]'].join(': ')

// Protects: the Wiki of a team whose other member has an older Codebook. Fails when a figure of this family is published under a version that does not know it.
test('a figure that helps to read code needs version 3 of the page’s field', async () => {
  // Act
  const outcome = await outcomeOf([CODE_LINKS], {
    version: 2,
    sources: HARBOUR_SOURCES,
  })

  // Assert
  assert.deepEqual(refusalsOf(outcome), [
    'kind: “linked-highlighting” needs "version": 3 in explainers.',
  ])
})

// ---- Linked Highlighting ----

// Protects: the reader who presses words and trusts that the lit signs mean them. Fails when words and pieces are joined to the wrong partner, or the first state shows no connection.
test('Linked Highlighting joins the words of its text with their pieces of code, in the order of the text', async () => {
  // Act
  const html = await drawn(CODE_LINKS)

  // Assert
  assert.deepEqual(wordsWith(html, 'data-press'), [
    'two capital letters',
    'three digits',
    'a dash between',
  ])
  assert.deepEqual(
    Array.from(
      html.matchAll(/data-lit-by="([^"]+)">([^<]+)</g),
      ([, links, piece]) => `${links} ${piece}`,
    ),
    // The dash between letters and digits, not the one inside the brackets.
    ['0 [A-Z]{2}', '2 -', '1 \\d{3}'],
  )
  assert.match(html, /class="xr-word xp-lit" data-press data-go="0"/)
  assert.match(html, /class="xr-piece xp-lit" data-lit-by="0"/)
  // Without the script a list says what belongs together.
  assert.match(
    wordsOf(html),
    /two capital letters: \[A-Z\]\{2\} \(line 1\)three digits: \\d\{3\} \(line 1\)a dash between: - \(line 1\)/,
  )
  assert.match(wordsOf(html), /three digits:Reasoning the letter d stands/)
})

// Protects: the reader of a dense line, where a sign is a part of a longer piece. Fails when only one of two links that share signs lights them, or a press on them takes the wider one.
test('signs that belong to two links light with both, and the shorter piece comes first', async () => {
  // Arrange
  const record = {
    ...CODE_LINKS,
    links: [
      { words: 'A code', pieces: [{ line: 1, has: '^[A-Z]{2}-\\d{3}(-X)?$' }] },
      { words: 'three digits', pieces: [{ line: 1, has: '\\d{3}' }] },
    ],
  }

  // Act
  const html = await drawn(record)

  // Assert
  assert.deepEqual(
    Array.from(
      html.matchAll(/data-lit-by="([^"]+)">([^<]+)</g),
      ([, links, piece]) => `${links}: ${piece}`,
    ),
    ['0: ^[A-Z]{2}-', '1 0: \\d{3}', '0: (-X)?$'],
  )
})

// Protects: the chat that corrects a record from the refusal. Fails when a piece or words that name nothing, or two places, are taken for one of them.
test('Linked Highlighting refuses words and pieces that name no place or more than one', async () => {
  // Arrange
  const record = {
    ...CODE_LINKS,
    text: 'A code has letters and digits, and a dash and a dash more.',
    links: [
      { words: 'a dash', pieces: [{ line: 1, has: '-' }] },
      { words: 'signs', pieces: [{ line: 1, has: 'z' }] },
      { words: 'has letters', pieces: [{ line: 2, has: 'x' }] },
      { words: 'letters and', pieces: [{ line: 1, has: '\\d', nth: 2 }] },
    ],
  }

  // Act
  const refusals = refusalsOf(await drawn(record))

  // Assert
  assert.deepEqual(refusals, [
    'links[0].words: stands 2 times in text; copy more words around it, so that it names one place.',
    'links[1].words: does not stand in text; copy the words as they stand there.',
    'links[3].words: overlaps the words of links[2]; each word belongs to one of them.',
    'links[0].pieces[0].has: stands 3 times on line 1; copy more of the line, or say with nth which one from the left.',
    'links[1].pieces[0].has: does not stand on line 1 as the figure shows it, which is “export const SHIP_CODE = /^[A-Z]{2}-\\d{3}(-X)?$/”.',
    'links[2].pieces[0].line: lies outside the shown lines 1 to 1.',
    'links[3].pieces[0].nth: line 1 holds the piece only once.',
  ])
})

// ---- Pseudocode ----

// Protects: the reader who takes the steps for the whole function. Fails when a line no step names is not marked, a step stands beside other lines than its own, or a step inside another does not move in.
test('Pseudocode sets each step beside its lines and marks the lines no step names', async () => {
  // Act
  const html = await drawn(DOCK_STEPS)
  const rows = Array.from(
    html.matchAll(/<li class="xr-beside[^>]*>(.*?)<\/li>/gs),
    ([row]) => ({
      words: wordsOf(row.replace(/<pre.*/s, '')),
      lines: Array.from(row.matchAll(/data-line="(\d+)"/g), ([, line]) =>
        Number(line),
      ),
      indent: /xr-in-(\d)/.exec(row)?.[1],
    }),
  )

  // Assert
  assert.deepEqual(rows, [
    { words: '1 Look for a free berth.', lines: [4], indent: '0' },
    { words: '2 There is none:', lines: [5], indent: '0' },
    {
      words: '3 ring the bell and stop.Reasoning the harbour master hears it',
      // The bracket behind the step is no line that was left out.
      lines: [6, 7, 8],
      indent: '1',
    },
    { words: '4 Give the berth to the ship.', lines: [10], indent: '0' },
    { words: 'Left out', lines: [11], indent: undefined },
    { words: '5 Say which berth it is.', lines: [12, 13], indent: '0' },
  ])
})

// Protects: the reader who follows the steps from top to bottom. Fails when steps share a line, run against the code or point outside it.
test('Pseudocode refuses steps that leave the order of the code or share a line', async () => {
  // Arrange
  const steps = [
    { line: 5, endLine: 8, has: 'if (!berth)', text: 'Stop without a berth.' },
    { line: 7, has: 'return null', text: 'Give nothing back.' },
    { line: 12, endLine: 20, has: 'return berth', text: 'Say which one.' },
    { line: 16, has: 'berths.filter', text: 'Look for one.' },
  ]

  // Act
  const refusals = refusalsOf(await drawn({ ...DOCK_STEPS, steps }))

  // Assert
  assert.deepEqual(refusals, [
    'steps[1].line: must lie behind line 8, where steps[0] ends: the steps follow the code, and each line belongs to one of them. A step for an “if” names the line of its condition, and what stands in it has a step of its own.',
    'steps[2].endLine: must be a line from 12 to 13.',
    'steps[3].line: lies outside the shown lines 4 to 13.',
    'steps[3].line: must lie behind line 20, where steps[2] ends: the steps follow the code, and each line belongs to one of them. A step for an “if” names the line of its condition, and what stands in it has a step of its own.',
  ])
})

// ---- Details on Demand ----

// Protects: the reader without the script, and the one who opens a word. Fails when a word opens another word's lines, or a page without the script loses the details.
test('Details on Demand prints its text whole, and every detail open below it in the order of the text', async () => {
  // Act
  const html = await drawn(DOCK_DETAILS)
  const details = Array.from(
    html.matchAll(/<div class="xr-detail" data-panel="(\d)">(.*?)<\/div>/gs),
    ([, index, detail]) => `${index} ${wordsOf(detail ?? '')}`,
  )

  // Assert
  assert.match(
    wordsOf(html),
    /A ship gets the first free berth that is long enough\. When there is none, the bell rings\./,
  )
  assert.deepEqual(wordsWith(html, 'data-press'), [
    'long enough',
    'the bell rings',
  ])
  assert.deepEqual(details, [
    '0 long enoughconst long = berths.filter((berth) => berth.length >= length) src/dock.ts:16',
    '1 the bell rings: The ship stays outside.if (!berth) { ring(ship) return null } src/dock.ts:5–8Reasoning the harbour master hears it',
  ])
})

// ---- Variable Level of Detail ----

// Protects: the reader who starts with the names. Fails when the first state shows more than the names with their sentences, the number of lines left out is wrong, or the levels of the source are mixed up.
test('Variable Level of Detail begins with the names and their sentences, and holds the calls and the rest behind them', async () => {
  // Act
  const html = await drawn(DOCK_LEVELS)
  const linesAt = (level: number): number[] =>
    Array.from(
      html.matchAll(/data-line="(\d+)" data-from="(\d)"/g),
      ([, line, from]) => (Number(from) === level ? Number(line) : 0),
    ).filter(Boolean)

  // Assert
  assert.deepEqual(linesAt(1), [3, 15, 20])
  assert.deepEqual(linesAt(2), [4, 5, 6, 7, 11, 12, 17])
  assert.deepEqual(linesAt(3), [8, 9, 10, 13, 14, 16, 18, 19, 21, 22])
  const code = /<pre[^>]*>(.*?)<\/pre>/s.exec(html)?.[1] ?? ''
  assert.equal(
    wordsOf(
      code.replace(/<span class="xp-line" [^\n]* hidden>.*?\n<\/span>/g, ''),
    ),
    'export function dock(ship: Ship): Berth | null { ⋯ 7 lines Lets a ship in. function freeBerth(length: number) { ⋯ 2 lines export const leave = (berth: Berth) => { ⋯ 1 line Lets it out again.Reasoning the next ship can take the berth',
  )
  assert.match(html, /<span data-count>3 of 20 lines<\/span>/)
})

// Protects: the chat that writes the sentences, and the reader of one long function. Fails when a sentence stands at a line that is no name, where the first level does not show it, or when code with a single name is refused.
test('Variable Level of Detail names the lines a sentence can stand at, and refuses only code without any name', async () => {
  // Act
  const elsewhere = refusalsOf(
    await drawn({
      ...DOCK_LEVELS,
      parts: [
        { line: 12, has: 'return berth', text: 'Says which berth it is.' },
        { line: 15, has: 'freeBerth', text: 'Looks for one.' },
        { line: 15, has: 'freeBerth', text: 'Looks for one again.' },
      ],
    }),
  )
  const single = await drawn({
    ...DOCK_LEVELS,
    code: { ...DOCK_LEVELS.code, endLine: 13 },
    parts: DOCK_LEVELS.parts.slice(0, 1),
  })
  const nameless = refusalsOf(
    await drawn({
      ...DOCK_LEVELS,
      code: { ...DOCK_LEVELS.code, line: 4, endLine: 13 },
      parts: [{ line: 12, has: 'return berth', text: 'Says which berth.' }],
    }),
  )

  // Assert
  assert.deepEqual(elsewhere, [
    'parts[0].line: begins no function and no type that Codebook reads. In the shown code they begin on lines 3, 15, 20.',
    'parts[2].line: line 15 has a sentence already.',
  ])
  assert.match(single, /^<figure class="codebook-explainer"/)
  assert.deepEqual(nameless, [
    'code: begins no function and no type that Codebook reads there, so its level “Names” would be empty. Show the lines where one begins, or take pseudocode or numbered-callouts.',
  ])
})

// ---- Type Expansion ----

/** The markup of a type without the types that open inside it. */
function withoutOpened(html: string): string {
  const start = html.indexOf('<div class="xr-opened')
  if (start === -1) return html
  let depth = 0
  let end = start
  for (const { 0: tag, index } of html.matchAll(/<\/?div\b[^>]*>/g)) {
    if (index < start) continue
    depth += tag.startsWith('</') ? -1 : 1
    end = index + tag.length
    if (depth === 0) break
  }
  return withoutOpened(html.slice(0, start) + html.slice(end))
}
/** The rows of the first type as a reader sees them, without what opens below them. */
const rowsOf = (html: string): string[] =>
  Array.from(
    withoutOpened(html).matchAll(/<li class="xr-field-row[^"]*">(.*?)<\/li>/gs),
    ([, row]) => wordsOf(row ?? '').replace(/ (?:line |src\/[\w./]+:)\d+/, ''),
  )

// Protects: the reader who wants the fields of a type in the end. Fails when a field that was left out counts as one, a field names the wrong origin, or a type opens in itself.
test('Type Expansion shows the fields a type has in the end, where each comes from, and opens the types of its fields', async () => {
  // Act
  const html = await drawn(SHIP_TYPES)
  const opened = Array.from(
    html.matchAll(
      /<div class="xr-opened" data-panel="\d+"><p[^>]*><code><b>([^<]+)/g,
    ),
    ([, name]) => name,
  )
  const own = rowsOf(html)

  // Assert
  assert.deepEqual(own, [
    "= Omit<Ship, 'cargo'> & { cargo: string }",
    'name: string from Ship',
    'length: number from Ship',
    'cargo: Crate[] left out by Omit',
    'flag?: Flag from Ship',
    'cargo: stringThe list shows only how much there is.Reasoning a crate has no name',
  ])
  // The ships of an owner stay a name: Ship is open around them. So does Flag, which no file declares.
  assert.deepEqual(opened, ['Ship', 'Crate', 'Owner'])
  assert.match(wordsOf(html), /ships: Ship\[\]/)
})

/** A Type Expansion of the given declarations, without a note. */
const typeRecord = (
  declarations: readonly { path: string; line: number; has: string }[],
): ExplainerRecord => ({
  id: 'one-type',
  kind: 'type-expansion',
  title: 'One type',
  point: 'It has these fields.',
  declarations,
})
/** Draws one type of a single file and answers its rows. */
const rowsOfType = async (
  lines: string[],
  line: number,
  has: string,
): Promise<string[]> => {
  const html = await drawn(typeRecord([{ path: 'src/a.ts', line, has }]), {
    'src/a.ts': lines,
  })
  return html.includes('must be corrected') ? refusalsOf(html) : rowsOf(html)
}

// Protects: the reader who trusts a calculated type. Fails when names that stand for keys, a changed `?`, what a type is given, or a field that takes another's place are worked out wrongly.
test('Type Expansion works out Pick, Omit, Partial, Required, extends and the types a type is given', async () => {
  // Arrange
  const base = [
    'interface Row { id: string; at?: number; by: User; size: number; tone: string }',
    "type Keys = 'id' | 'at'",
    'interface User { name: string }',
    'interface Page<T> { rows: T[]; next: Map<string, T> }',
  ]

  // Act
  const results = {
    pick: await rowsOfType(
      [...base, 'type A = Required<Pick<Row, Keys>>'],
      5,
      'type A',
    ),
    omit: await rowsOfType(
      [...base, 'type A = Partial<Omit<Row, keyof User | Keys>>'],
      5,
      'type A',
    ),
    given: await rowsOfType([...base, 'type A = Page<User>'], 5, 'type A'),
    extended: await rowsOfType(
      [...base, 'interface A extends Row { at: Date; by: User }'],
      5,
      'interface A',
    ),
    both: await rowsOfType(
      [...base, 'type A = User & { name: Short }'],
      5,
      'type A',
    ),
    update: await rowsOfType(
      [...base, "type A = Pick<Row, 'id' | 'at'> & Partial<Row>"],
      5,
      'type A',
    ),
    readonly: await rowsOfType(
      [...base, 'type A = Readonly<User> & { size: 1 }'],
      5,
      'type A',
    ),
    keysOfWhatIsLeft: await rowsOfType(
      [
        ...base,
        "type Known = Omit<Row, 'tone'>",
        'type A = Pick<Row, keyof Known>',
      ],
      6,
      'type A',
    ),
    everyName: await rowsOfType(
      [
        ...base,
        'interface Bag { [key: string]: unknown; id: string }',
        "type A = Omit<Bag, 'id'> & { a: 1; b: 2 }",
      ],
      6,
      'type A',
    ),
  }

  // Assert
  assert.deepEqual(results, {
    pick: [
      '= Required<Pick<Row, Keys>>',
      'id: string from Row',
      'at: number from Row',
      'by: User left out by Pick',
      'size: number left out by Pick',
      'tone: string left out by Pick',
    ],
    omit: [
      '= Partial<Omit<Row, keyof User | Keys>>',
      'id: string left out by Omit',
      'at?: number left out by Omit',
      'by?: User from Row',
      'size?: number from Row',
      'tone?: string from Row',
    ],
    given: [
      '= Page<User>',
      'rows: User[] from Page',
      'next: Map<string, User> from Page',
    ],
    extended: [
      'id: string from Row',
      'at: Date',
      'by: User',
      'size: number from Row',
      'tone: string from Row',
    ],
    both: ['= User & { name: Short }', 'name: string & Short'],
    // A field that one part needs is needed; one that comes back is not left out.
    update: [
      "= Pick<Row, 'id' | 'at'> & Partial<Row>",
      'id: string from Row',
      'at?: number from Row',
      'by?: User from Row',
      'size?: number from Row',
      'tone?: string from Row',
    ],
    readonly: [
      '= Readonly<User> & { size: 1 }',
      'readonly name: string from User',
      'size: 1',
    ],
    keysOfWhatIsLeft: [
      '= Pick<Row, keyof Known>',
      'id: string from Row',
      'at?: number from Row',
      'by: User from Row',
      'size: number from Row',
      'tone: string left out by Pick',
    ],
    // `Omit` of a type with every name does not take one name away.
    everyName: [
      "= Omit<Bag, 'id'> & { a: 1; b: 2 }",
      'a: 1',
      'b: 2',
      "and what Omit<Bag, 'id'> has, which this figure does not read",
    ],
  })
})

// Protects: the reader who copies a type out of the figure. Fails when a type of several parts loses the brackets it needs beside `[]`, `&` or `[…]`.
test('Type Expansion keeps the brackets of a type that is put into another', async () => {
  // Act
  const given = await rowsOfType(
    [
      'interface Page<T> { rows: T[]; first: T; load: () => Promise<T> }',
      'type A = Page<string | null>',
    ],
    2,
    'type A',
  )
  const joined = await rowsOfType(
    [
      "type A = { s: 'a' | 'b'; run: () => void } & { s: 'b' | 'c'; run: () => string }",
    ],
    1,
    'type A',
  )
  const picked = await rowsOfType(
    ["type A = Pick<Mine | Yours, 'id' | 'at'>"],
    1,
    'type A',
  )

  // Assert
  assert.deepEqual(given, [
    '= Page<string | null>',
    'rows: (string | null)[] from Page',
    'first: string | null from Page',
    'load: () => Promise<string | null> from Page',
  ])
  assert.deepEqual(joined.slice(1), [
    "s: ('a' | 'b') & ('b' | 'c')",
    'run: (() => void) & (() => string)',
  ])
  assert.deepEqual(picked.slice(1), [
    "id: (Mine | Yours)['id'] from Mine | Yours",
    "at: (Mine | Yours)['at'] from Mine | Yours",
  ])
})

// Protects: the reader of a type whose comments speak of a token or a password. Fails when hiding such a line takes the end of its comment with it, and the fields behind it vanish without a word.
test('Type Expansion shows every field beside a line that is hidden, and hides only what can be a secret', async () => {
  // Act
  const besideNotes = await rowsOfType(
    [
      'interface User {',
      '  id: string',
      '  /** The token of the last visit. */',
      '  visit: string',
      "  role: 'admin' | 'guest'",
      '  /** When the password was changed. */',
      '  at: Date',
      '}',
    ],
    1,
    'interface User',
  )
  const besideValues = await rowsOfType(
    [
      'interface Login {',
      "  password: 'low-entropy'; name: string",
      '  token: 123456',
      '}',
    ],
    1,
    'interface Login',
  )
  const leftOut = await rowsOfType(
    [
      'interface User { id: string; password: string }',
      "type A = Omit<User, 'password'>",
    ],
    2,
    'type A',
  )

  // Assert
  assert.deepEqual(besideNotes, [
    'id: string',
    'visit: string',
    "role: 'admin' | 'guest'",
    'at: Date',
  ])
  assert.deepEqual(besideValues, [
    hiddenField('password'),
    'name: string',
    hiddenField('token'),
  ])
  // The name of a field is no secret.
  assert.deepEqual(leftOut, [
    "= Omit<User, 'password'>",
    'id: string from User',
    'password: string left out by Omit',
  ])
})

// Value: protects=the reader of a Type Expansion of a class with `accessor` fields; fails_when=the parser refuses the word, so the class is read by its words alone, or such a field is left out without a sign; why_new=found by a probe of the parser before release 0.2.199; seam=none
test('a class shows its accessor fields beside the others', async () => {
  // Act
  const rows = await rowsOfType(
    [
      'class Shelf {',
      '  accessor size: number = 1',
      '  static accessor count: number = 0',
      '  name: string',
      '}',
    ],
    1,
    'class Shelf',
  )

  // Assert
  assert.deepEqual(rows, [
    'size: number',
    'static count: number',
    'name: string',
  ])
})

/** Draws the first of the given declarations with files of its own, and answers its rows and the types that open in it, or the refusal. */
const openedFrom = async (
  sources: Record<string, string[]>,
  declarations: readonly { path: string; line: number; has: string }[],
): Promise<{ rows: string[]; opened: string[] } | string[]> => {
  const html = await drawn(typeRecord(declarations), sources)
  if (html.includes('must be corrected')) return refusalsOf(html)
  const opened = Array.from(
    html.matchAll(
      /<div class="xr-opened[^>]*><p[^>]*><code><b>([^<]+)<\/b><\/code> <span[^>]*><a[^>]*>(.*?)<\/a>/g,
    ),
    ([, name, place]) => `${name} ${wordsOf(place ?? '')}`,
  )
  return { rows: rowsOf(html), opened }
}

// Protects: the reader who opens a name and trusts that it is the one the code means. Fails when a type of a library, or a global one, opens into a type of the project that only has the same name.
test('Type Expansion opens no type that only has the name of another one', async () => {
  // Arrange
  const definitions = [
    'export interface User { id: string; hash: string }',
    'export interface Event { sku: string }',
    'export interface Booking { total: number; by: User }',
  ]

  // Act
  const ofLibrary = await openedFrom(
    {
      'src/visit.ts': [
        "import type { User } from 'next-auth'",
        "import type { Booking } from './definitions'",
        "export type Visit = Omit<User, 'id'> & { user: User; last: Booking }",
      ],
      'src/definitions.ts': definitions,
    },
    [
      { path: 'src/visit.ts', line: 3, has: 'type Visit' },
      { path: 'src/definitions.ts', line: 3, has: 'interface Booking' },
    ],
  )
  const ofBrowser = await openedFrom(
    {
      'src/view.ts': [
        "import type { Booking } from './definitions'",
        'export interface View { press: (event: Event) => void; of: Booking }',
      ],
      'src/definitions.ts': definitions,
    },
    [
      { path: 'src/view.ts', line: 2, has: 'interface View' },
      { path: 'src/definitions.ts', line: 3, has: 'interface Booking' },
    ],
  )
  const ofItsOwnParameter = await rowsOfType(
    [
      'interface Row { id: string }',
      'interface A { map: <Row>(one: Row) => Row; size: number }',
    ],
    2,
    'interface A',
  )

  // Assert
  assert.deepEqual(ofLibrary, {
    rows: [
      "= Omit<User, 'id'> & { user: User; last: Booking }",
      'user: User',
      'last: Booking',
      "and what Omit<User, 'id'> has, which this figure does not read",
    ],
    opened: [
      'Booking src/definitions.ts:3',
      'User src/definitions.ts:1',
      'Booking src/definitions.ts:3',
      'User src/definitions.ts:1',
    ],
  })
  assert.deepEqual(ofBrowser, {
    rows: ['press: (event: Event) => void', 'of: Booking'],
    opened: ['Booking src/definitions.ts:3', 'User src/definitions.ts:1'],
  })
  assert.deepEqual(ofItsOwnParameter, [
    'map: <Row>(one: Row) => Row',
    'size: number',
  ])
})

// Protects: the chat whose project renames what it imports or hands types on from one file. Fails when a cited declaration is not found behind such an import, or the refusal asks for a line that is cited already or that nothing declares.
test('Type Expansion follows an import that renames, takes all of a module or leads through another file', async () => {
  // Arrange
  const ship = ['export interface Ship { id: string; cargo: string }']
  const cited = [
    { path: 'src/list.ts', line: 2, has: 'type Row' },
    { path: 'src/ship.ts', line: 1, has: 'interface Ship' },
  ]
  const listOf = (from: string, name: string): string[] => [
    from,
    `export type Row = Omit<${name}, 'cargo'> & { at: Date }`,
  ]

  // Act
  const outcomes = {
    renamed: await openedFrom(
      {
        'src/list.ts': listOf(
          "import type { Ship as Boat } from './ship'",
          'Boat',
        ),
        'src/ship.ts': ship,
      },
      cited,
    ),
    asDefault: await openedFrom(
      {
        'src/list.ts': listOf("import Boat from './ship'", 'Boat'),
        'src/ship.ts': [ship[0]!.replace('export', 'export default')],
      },
      cited,
    ),
    asModule: await openedFrom(
      {
        'src/list.ts': listOf("import * as types from './ship'", 'types.Ship'),
        'src/ship.ts': ship,
      },
      cited,
    ),
    handedOn: await openedFrom(
      {
        'src/list.ts': listOf("import { Ship } from '.'", 'Ship'),
        'src/index.ts': ["export * from './ship'"],
        'src/ship.ts': ship,
      },
      cited,
    ),
    // Where `types/ship` leads stands in a configuration.
    byRoot: await openedFrom(
      {
        'src/list.ts': listOf("import { Ship } from 'harbour/ship'", 'Ship'),
        'src/harbour/ship.ts': ship,
      },
      [cited[0]!, { ...cited[1]!, path: 'src/harbour/ship.ts' }],
    ),
    ofPackage: await openedFrom(
      {
        'src/list.ts': listOf("import { Ship } from '@harbour/types'", 'Ship'),
        'src/types/package.json': ['{ "name": "@harbour/types" }'],
        'src/types/index.ts': ship,
      },
      [cited[0]!, { ...cited[1]!, path: 'src/types/index.ts' }],
    ),
  }
  const missing = await openedFrom(
    {
      'src/list.ts': listOf("import { Ship as Boat } from '.'", 'Boat'),
      'src/index.ts': ["export * from './ship'"],
      'src/ship.ts': ship,
    },
    cited.slice(0, 1),
  )
  const ofLibrary = await openedFrom(
    {
      'src/list.ts': [
        "import type { Trip } from './types'",
        'export type Row = Trip & { at: Date; kind: Extract<Lib, "Trip"> }',
      ],
      'src/types.ts': ["export type { Trip } from 'trips'"],
    },
    cited.slice(0, 1),
  )

  // Assert
  for (const [way, outcome] of Object.entries(outcomes)) {
    assert.ok('rows' in outcome, `${way}: ${String(outcome)}`)
    assert.deepEqual(outcome.rows.slice(1), [
      'id: string from Ship',
      'cargo: string left out by Omit',
      'at: Date',
    ])
  }
  assert.deepEqual(missing, [
    'declarations: “Row” has fields of “Boat”, which src/ship.ts:1 declares as “Ship”. Add that line.',
  ])
  assert.deepEqual(ofLibrary, {
    rows: [
      '= Trip & { at: Date; kind: Extract<Lib, "Trip"> }',
      'at: Date',
      'kind: Extract<Lib, "Trip">',
      'and what Trip has, which this figure does not read',
    ],
    opened: [],
  })
})

// Protects: the reader who takes the rows for all a type has. Fails when a field that stands in a constructor, in a second declaration, in a superclass or without a name of its own is left out without a word.
test('Type Expansion shows or names every member of a class, a struct and an interface of two parts', async () => {
  // Act
  const ofClass = await rowsOfType(
    [
      'class Repo<T> extends Base(T) {',
      '  static count = 0',
      '  #cache = new Map<string, T>()',
      '  constructor(private readonly db: Db, public name: string) { super() }',
      '  get total(): number { return 1 }',
      '  find(id: string): T { return this.db.one(id) }',
      '}',
    ],
    1,
    'class Repo',
  )
  const ofTwoParts = await rowsOfType(
    ['interface A { id: string }', 'interface A { at: Date }'],
    1,
    'interface A',
  )
  const drawnFrom = async (
    path: string,
    lines: string[],
    line: number,
    has: string,
  ): Promise<string[]> => {
    const html = await drawn(typeRecord([{ path, line, has }]), {
      [path]: lines,
    })
    return html.includes('must be corrected') ? refusalsOf(html) : rowsOf(html)
  }
  const ofSwift = await drawnFrom(
    'Car.swift',
    [
      'class Vehicle { var wheels: Int = 4 }',
      'final class Car: Vehicle, Codable {',
      '  private let doors, seats: Int',
      '  func open() { }',
      '}',
    ],
    2,
    'class Car',
  )
  const ofGo = await drawnFrom(
    'server.go',
    [
      'type Server struct {',
      '\t*http.Client',
      '\tX, Y int',
      '\tmu sync.Mutex `json:"-"`',
      '}',
    ],
    1,
    'type Server',
  )

  // Assert
  assert.deepEqual(ofClass, [
    'static count',
    '#cache',
    'private readonly db: Db',
    'name: string',
    'readonly total: number',
    'and a function: find',
    'and what Base(T) has, which this figure does not read',
  ])
  assert.deepEqual(ofTwoParts, ['id: string', 'at: Date'])
  assert.deepEqual(ofSwift, [
    'wheels: Int from Vehicle',
    'private let doors: Int',
    'private let seats: Int',
    'and a function: open',
    'and what Codable has, which this figure does not read',
  ])
  assert.deepEqual(ofGo, ['*http.Client', 'X int', 'Y int', 'mu sync.Mutex'])
})

// Protects: the chat whose file has a mistake. Fails when a file nobody can read is said to declare nothing.
test('Type Expansion and Variable Level of Detail say that a file with a mistake in its syntax cannot be read', async () => {
  // Arrange
  const lines = ['interface A { id: string', 'function b( { }']

  // Act
  const type = await rowsOfType(lines, 1, 'interface A')
  const levels = refusalsOf(
    await drawn(
      {
        ...DOCK_LEVELS,
        code: { path: 'src/a.ts', line: 1, endLine: 2 },
        parts: [{ line: 1, has: 'interface A', text: 'A type.' }],
      },
      { 'src/a.ts': lines },
    ),
  )

  // Assert
  assert.deepEqual(type, [
    'declarations[0].line: Codebook cannot read src/a.ts: its syntax has a mistake. Take another declaration, or another kind of figure.',
  ])
  assert.deepEqual(levels, [
    'code.path: Codebook cannot read src/a.ts: its syntax has a mistake. Take another file, or numbered-callouts for a part of it.',
  ])
})

// Protects: the reader of a page without the script, or on paper. Fails when a type that five fields name stands there five times, or cannot be opened from each of them.
test('Type Expansion prints a type open once, and lets every field that names it open it', async () => {
  // Act
  const html = await drawn(
    typeRecord([{ path: 'src/a.ts', line: 1, has: 'interface Trip' }]),
    {
      'src/a.ts': [
        'interface Trip {',
        '  from: Port',
        '  to: Port',
        '}',
        'interface Port { name: string }',
      ],
    },
  )

  // Assert
  assert.equal(wordsWith(html, 'data-press').join(), 'Port,Port')
  assert.equal(wordsOf(html).match(/name: string/g)?.length, 1)
  assert.equal(html.match(/data-panel="\d"/g)?.length, 2)
})

// Protects: the reader of a type that is made with a library. Fails when what cannot be read is passed over in silence, or guessed.
test('Type Expansion names what it cannot read, and shows choices, cases and functions as they are written', async () => {
  // Act
  const results = {
    unread: await rowsOfType(
      ['type A = Props<"a"> & Omit<Theirs & { id: string; b: number }, "id">'],
      1,
      'type A',
    ),
    picked: await rowsOfType(
      ["type A = Partial<Pick<Theirs, 'id' | 'at'>>"],
      1,
      'type A',
    ),
    choices: await rowsOfType(
      ["type A = { is: 'a'; b: B } | 'none'", 'interface B { c: string }'],
      1,
      'type A',
    ),
    cases: await rowsOfType(["enum A { One = 'one', Two }"], 1, 'enum A'),
    many: await rowsOfType(
      [
        'interface R { a: 1; b: 2; c: 3; d: 4; e: 5; f: 6 }',
        "type A = Pick<R, 'a' | 'f'>",
      ],
      2,
      'type A',
    ),
  }

  // Assert
  assert.deepEqual(results, {
    unread: [
      '= Props<"a"> & Omit<Theirs & { id: string; b: number }, "id">',
      'id: string left out by Omit',
      'b: number',
      'and what Props<"a"> has, which this figure does not read',
      'and what Omit<Theirs, "id"> has, which this figure does not read',
    ],
    picked: [
      "= Partial<Pick<Theirs, 'id' | 'at'>>",
      "id?: Theirs['id'] from Theirs",
      "at?: Theirs['at'] from Theirs",
    ],
    choices: ['One of these:', "{ is: 'a'; b: B }", "'none'"],
    cases: ['One of these cases:', "One = 'one'", 'Two'],
    many: [
      "= Pick<R, 'a' | 'f'>",
      'a: 1 from R',
      'f: 6 from R',
      'Pick leaves out 4 fields: b, c, d, e',
    ],
  })
})

// Protects: the chat that reads a project in a language whose types Codebook does not read. Fails when it is told that the file declares no type, which is not true, or that its syntax has a mistake.
test('Type Expansion says of a file in another language that it does not read it, and of tracks for one that nothing compares them', async () => {
  // Arrange
  const sources = {
    'src/Door.php': ['<?php', 'final class Door', '{', '  // ^[a-z]+$', '}'],
  }
  const tracks = {
    id: 'word',
    kind: 'railroad-diagram',
    title: 'A word',
    point: 'Small letters.',
    rules: [
      {
        name: 'word',
        is: '[a-z]+',
        path: 'src/Door.php',
        line: 4,
        has: '[a-z]+',
      },
    ],
    samples: [
      { text: 'ab', fits: true },
      { text: 'A', fits: false },
    ],
  }

  // Act
  const type = refusalsOf(
    await drawn(
      typeRecord([{ path: 'src/Door.php', line: 2, has: 'class Door' }]),
      sources,
    ),
  )
  const rule = refusalsOf(await drawn(tracks, sources))

  // Assert
  assert.match(
    type[0] ?? '',
    /^declarations\[0\]\.line: is not read: this figure does not know the language of src\/Door\.php, whatever the line declares\. It reads interface/,
  )
  assert.match(
    rule[0] ?? '',
    /Codebook reads regular expressions of JavaScript and TypeScript only, so it does not compare the tracks with src\/Door\.php:4\./,
  )
})

// Protects: the chat that corrects a record from the refusal. Fails when a line that begins no type, a declaration nobody can open or a note at no field is published.
test('Type Expansion refuses a line without a type, a declaration nothing leads to, one that is missing, and a note at no field', async () => {
  // Arrange
  const sources = {
    ...HARBOUR_SOURCES,
    'src/crew.ts': ['export interface Crew { size: number; ship: string }'],
  }

  // Act
  const noType = refusalsOf(
    await drawn(
      withValueAt(SHIP_TYPES, 'declarations.1', {
        path: 'src/ship.ts',
        line: 2,
        has: 'name: string',
      }),
    ),
  )
  const none = refusalsOf(
    await drawn(
      withValueAt(SHIP_TYPES, 'declarations.1', {
        path: 'src/dock.ts',
        line: 3,
        has: 'function dock',
      }),
    ),
  )
  const unmet = refusalsOf(
    await drawn(
      {
        ...SHIP_TYPES,
        declarations: [
          ...SHIP_TYPES.declarations,
          { path: 'src/crew.ts', line: 1, has: 'interface Crew' },
        ],
      },
      sources,
    ),
  )
  const uncited = refusalsOf(
    await drawn({
      ...SHIP_TYPES,
      declarations: SHIP_TYPES.declarations.slice(0, 1),
    }),
  )
  const calculated = await drawn(
    typeRecord([
      SHIP_TYPES.declarations[0]!,
      { path: 'src/ship.ts', line: 1, has: 'type Ship' },
    ]),
    {
      ...sources,
      'src/ship.ts': ['export type Ship = Awaited<ReturnType<typeof load>>'],
    },
  )
  const notes = refusalsOf(
    await drawn({
      ...SHIP_TYPES,
      notes: [
        { type: 'ShipRow', field: 'berth', text: 'Where it lies.' },
        { type: 'Flag', field: 'colour', text: 'What it says.' },
      ],
    }),
  )
  const alone = await rowsOfType(['type A = string'], 1, 'type A')

  // Assert
  assert.deepEqual(noType, [
    'declarations[1].line: begins no type that Codebook reads; in src/ship.ts they begin on lines 1, 7, 8.',
  ])
  assert.deepEqual(none, [
    'declarations[1].line: src/dock.ts declares no type that Codebook reads. It reads interface, type, class and enum in TypeScript, struct and enum in Rust, struct, class, actor and enum in Swift, and struct and interface in Go.',
  ])
  assert.deepEqual(unmet, [
    'declarations[2]: no field on the way from “ShipRow” leads to this “Crew”, so nobody can open it; take it out.',
  ])
  assert.deepEqual(uncited, [
    'declarations: “ShipRow” has fields of “Ship”, which src/ship.ts:1 declares. Add that line.',
  ])
  // A cited type whose fields nobody can read here is drawn as far as it goes.
  assert.doesNotMatch(calculated, /must be corrected/)
  assert.match(
    wordsOf(calculated),
    /and what Omit<Ship, 'cargo'> has, which this figure does not read/,
  )
  assert.deepEqual(notes, [
    'notes[0].field: “berth” is no field of ShipRow; it has name, length, cargo, flag.',
    'notes[1].type: “Flag” is no type this figure opens; it opens ShipRow, Ship, Crate, Owner.',
  ])
  assert.deepEqual(alone, ['= string'])
})

// Protects: the reader who calls what a type offers. Fails when a field that holds a function looks like one that is a function, or the other way round.
test('Type Expansion keeps apart a function and a field that holds one', async () => {
  // Act
  const rows = await rowsOfType(
    [
      'interface A {',
      '  run(now: boolean): void',
      '  done: () => void',
      '  <T>(one: T): T',
      '}',
    ],
    1,
    'interface A',
  )

  // Assert
  assert.deepEqual(rows, [
    'run(now: boolean): void',
    'done: () => void',
    '<T>(one: T): T',
  ])
})

// Protects: the reader of a type that a generator wrote, whose fields run over pages. Fails when one row fills the figure.
test('Type Expansion keeps the start of a very long type', async () => {
  // Act
  const rows = await rowsOfType(
    [
      `interface A { long: { ${'name: string; '.repeat(40)}}`,
      '  short: string',
      '}',
    ],
    1,
    'interface A',
  )

  // Assert
  assert.equal(rows[0]?.length, 'long: '.length + 240)
  assert.match(rows[0] ?? '', /^long: \{ name: string; name: string; .*…$/)
  assert.equal(rows[1], 'short: string')
})

// Protects: a secret a type holds as its value. Fails when the fields are read from the file as it is and not as it may be shown.
test('Type Expansion shows no value that Codebook hides', async () => {
  // Act
  const rows = await rowsOfType(
    ['interface Login {', "  password: 'low-entropy'", '  name: string', '}'],
    1,
    'interface Login',
  )

  // Assert
  assert.equal(rows.join().includes('entropy'), false)
  assert.equal(rows.at(-1), 'name: string')
})

// ---- Faded Worked Example ----

// Protects: the learner who practises. Fails when the first example hides something, a later one leaves no more to the learner than the one before, the right piece is not among the choices, or its reason is another's.
test('Faded Worked Example shows the first place whole and leaves more of the last steps to the learner at each other place', async () => {
  // Act
  const html = await drawn(SIGNAL_EXAMPLES)
  const examples = html
    .split('<p class="xr-example-name">')
    .slice(1)
    .map((example) => ({
      name: wordsOf(example.split('</p>')[0] ?? ''),
      choices: Array.from(
        example.matchAll(
          /<button type="button" data-option( data-right)? data-says="([^"]+)"><code>(.*?)<\/code>/g,
        ),
        ([, isRight, says, piece]) =>
          `${isRight ? 'right' : 'wrong'} ${wordsOf(piece ?? '')} | ${wordsOf(says ?? '')}`,
      ),
    }))

  // Assert
  assert.deepEqual(examples, [
    { name: '1. Enter the harbour every step is shown', choices: [] },
    {
      name: '2. Leave the harbour one step is yours',
      choices: [
        'wrong dock(ship) | No, that is “Enter the harbour”: The ship needs a berth.',
        'right leave(ship.berth) | Right: Its berth becomes free.',
        'wrong sendTug() | No, that is “Call for help”: The tug finds the ship by itself.',
      ],
    },
    {
      name: '3. Call for help every step is yours',
      choices: [
        "wrong flag: 'blue' | No, that is “Leave the harbour”: Blue says good-bye.",
        "right flag: 'red' | Right: Red is seen from far.",
        "wrong flag: 'white' | No, that is “Enter the harbour”: White asks to come in.",
        'wrong dock(ship) | No, that is “Enter the harbour”: The ship needs a berth.',
        'wrong leave(ship.berth) | No, that is “Leave the harbour”: Its berth becomes free.',
        'right sendTug() | Right: The tug finds the ship by itself.',
      ],
    },
  ])
})

// Protects: the learner who is asked something that has an answer. Fails when a step with the same piece everywhere is asked for, or an example has more or fewer lines than there are steps.
test('Faded Worked Example keeps a step that is the same everywhere shown, and refuses an example without a question', async () => {
  // Arrange
  const [first, second] = SIGNAL_EXAMPLES.examples
  const same = {
    path: 'src/signals.ts',
    line: 3,
    has: 'answer: (ship) =>',
    why: 'Every answer gets the ship.',
  }
  const examples = [
    { ...first, lines: [first!.lines[0]!, { ...same, line: 2 }] },
    { ...second, lines: [second!.lines[0]!, same] },
  ]

  // Act
  const html = await drawn({ ...SIGNAL_EXAMPLES, examples })
  const nothing = refusalsOf(
    await drawn({
      ...SIGNAL_EXAMPLES,
      examples: examples.map((example) => ({
        ...example,
        lines: [same, same],
      })),
    }),
  )
  const short = refusalsOf(
    await drawn(withValueAt(SIGNAL_EXAMPLES, 'steps', ['One', 'Two', 'Three'])),
  )

  // Assert
  assert.equal(html.match(/data-blank/g)?.length, 1)
  assert.match(wordsOf(html), /2\. Leave the harbour one step is yours/)
  assert.deepEqual(nothing, [
    'examples[1]: leaves nothing to choose, because the steps it leaves to the reader have the same pieces in every example. Cite the part of the line that differs, or take another place of the source.',
  ])
  assert.deepEqual(short, [
    'examples[0].lines: has 2 lines; write one for each of the 3 steps, in their order.',
    'examples[1].lines: has 2 lines; write one for each of the 3 steps, in their order.',
    'examples[2].lines: has 2 lines; write one for each of the 3 steps, in their order.',
  ])
})

// Protects: the chat that finds four short places in its source. Fails when an example between the first and the last leaves no step to the learner, so a true record is refused.
test('Faded Worked Example leaves a step to the learner in every example but the first, also with four of two steps', async () => {
  // Arrange
  const examples = ['a', 'b', 'c', 'd'].map((name, index) => ({
    title: `Read ${name}`,
    lines: [
      {
        path: 'src/routes.ts',
        line: index + 1,
        has: `'/${name}'`,
        why: 'Its address.',
      },
      {
        path: 'src/routes.ts',
        line: index + 1,
        has: `read${name}`,
        why: 'Its answer.',
      },
    ],
  }))

  // Act
  const html = await drawn(
    { ...SIGNAL_EXAMPLES, examples },
    {
      'src/routes.ts': ['a', 'b', 'c', 'd'].map(
        (name) => `get('/${name}', read${name})`,
      ),
    },
  )

  // Assert
  assert.deepEqual(
    Array.from(html.matchAll(/<i> ([^<]*)<\/i><\/p>/g), ([, left]) => left),
    [
      'every step is shown',
      'one step is yours',
      'one step is yours',
      'every step is yours',
    ],
  )
})

// ---- Railroad Diagram ----

/** Draws a grammar with samples, or answers what is refused. */
const tracksOf = async (
  is: string | Record<string, string>,
  samples: Record<string, boolean>,
): Promise<string> => {
  const rules = typeof is === 'string' ? { whole: is } : is
  const outcome = await drawn({
    ...CODE_TRACKS,
    rules: Object.entries(rules).map(([name, grammar], index) => ({
      path: 'src/dock.ts',
      line: 4,
      has: 'freeBerth',
      name,
      is: grammar,
      // Nothing on the line can prove the tracks.
      ...(index === 0 && { inferred: 'read out of the code' }),
    })),
    samples: Object.entries(samples).map(([text, fits]) => ({ text, fits })),
  })
  return outcome.includes('must be corrected')
    ? refusalsOf(outcome).join('\n')
    : 'drawn'
}

// Protects: the reader who takes the tracks for what the source accepts. Fails when a part of a grammar takes other texts than its author means.
test('every part of a grammar takes the texts it stands for, and no others', async () => {
  // Act
  const outcomes = {
    text: await tracksOf(`'get' " it's"`, { "get it's": true, getit: false }),
    set: await tracksOf('[a-c_-] [^0-9\\]]', {
      'b!': true,
      '-x': true,
      'd!': false,
      'a]': false,
      a7: false,
    }),
    short: await tracksOf('\\d [\\w.] [\\s]', {
      '7_ ': true,
      '7. ': true,
      '77x': false,
    }),
    any: await tracksOf('. <word>', { '!any-word': true, '! two': false }),
    ways: await tracksOf("'a' ('b' | 'c' 'd')", {
      ab: true,
      acd: true,
      abd: false,
    }),
    maybe: await tracksOf("'a'? 'b'", { ab: true, b: true, aab: false }),
    often: await tracksOf("('a' 'b')*  'c'", {
      c: true,
      ababc: true,
      abac: false,
    }),
    counted: await tracksOf('[0-9]{2} [a-z]{1,2} [A-Z]{2,}', {
      '12abXYZ': true,
      '1aXY': false,
      '12abcXY': false,
      '12aX': false,
    }),
    backwards: await tracksOf('.* [0-9]', { ab12: true, ab12c: false }),
    nested: await tracksOf(
      { list: "'(' (item (',' item)*)? ')'", item: '[a-z]+ | list' },
      { '(a,(b,c),())': true, '(a,(b)': false },
    ),
  }

  // Assert
  assert.deepEqual(outcomes, {
    text: 'drawn',
    set: 'drawn',
    short: 'drawn',
    any: 'drawn',
    ways: 'drawn',
    maybe: 'drawn',
    often: 'drawn',
    counted: 'drawn',
    backwards: 'drawn',
    nested: 'drawn',
  })
})

// Protects: the chat whose grammar and samples differ, and the reader who reads the same sentence. Fails when a wrong sample passes, or the sentence names another place than the one where the text stops.
test('a sample that the tracks answer otherwise is refused, with the place where the text stops', async () => {
  // Act
  const outcome = await tracksOf("[a-z]+ ('-' [a-z]+)*", {
    'two--dashes': true,
    'one-dash': false,
    'end-': true,
  })

  // Assert
  assert.equal(
    outcome,
    [
      'samples[0].fits: is true, but “two--dashes” stops at its sign 5, “-”. There the tracks go on with “a-z”. Correct the rule, or fits when the source does the same.',
      'samples[1].fits: is false, but “one-dash” gets through to the end. Correct the rule, or fits when the source does the same.',
      'samples[2].fits: is true, but “end-” stops behind its last sign. There the tracks go on with “a-z”. Correct the rule, or fits when the source does the same.',
    ].join('\n'),
  )
})

// Protects: the chat that mistypes a grammar. Fails when a mistake is drawn, or its sentence does not say what is wrong.
test('a grammar that cannot be read is refused with the reason', async () => {
  // Arrange
  const samples = { a: true, b: false }

  // Act
  const outcomes = [
    await tracksOf("'a' = 'b'", samples),
    await tracksOf("('a'", samples),
    await tracksOf("'a')", samples),
    await tracksOf("'a' |", samples),
    await tracksOf("+ 'a'", samples),
    await tracksOf("'a'{3,2}", samples),
    await tracksOf('letter', samples),
    await tracksOf({ whole: "'a'", other: "'b'" }, samples),
    await tracksOf({ whole: 'other', other: "('x')? whole 'a'" }, samples),
    await tracksOf("'a'", { a: true, aa: true }),
    await tracksOf("([a-z]+)+ '!'", {
      'a!': true,
      abcdefghijklmnopqrstuvwxyzabcdefghijkl: false,
    }),
    await tracksOf("'a'?{900000} 'b'", { b: true, a: false }),
  ]

  // Assert
  assert.deepEqual(outcomes, [
    "rules[0].is: cannot be read from “= 'b'” on. Texts stand in quotes, signs in brackets, and ( ) | ? * + { } say how they are joined.",
    'rules[0].is: has a bracket that is not closed.',
    'rules[0].is: has a bracket too many.',
    'rules[0].is: has an empty part; write what stands there, or put ? behind the part that may be missing.',
    'rules[0].is: has “+” where a part is needed.',
    'rules[0].is: cannot have a part 3 to 2 times.',
    'rules: “letter” is no rule. Write its rule, or <letter> for any signs but a blank.',
    'rules[1].name: no rule names “other”; take it out, or name it where it belongs.',
    "rules[0].is: begins with itself, so no text would ever get past it. Write one and then more of it, such as item (',' item)*.\nrules[1].is: begins with itself, so no text would ever get past it. Write one and then more of it, such as item (',' item)*.",
    'samples[1].fits: is true, but “aa” stops at its sign 2, “a”. There the tracks go on with the end. Correct the rule, or fits when the source does the same.\nsamples: need at least one text that fits and one that does not.',
    'samples[1].text: cannot be tried. This text needs too many tries.',
    'samples[0].text: cannot be tried. This text needs too many tries.\nsamples[1].text: cannot be tried. This text needs too many tries.',
  ])
})

/** Draws a grammar beside the source that defines it, or answers what is refused; "Reasoning" when it is drawn with that label. */
const drawnBeside = async (
  lines: string | string[],
  is: string | Record<string, string>,
  samples: Record<string, boolean>,
  {
    path = 'src/a.ts',
    ...more
  }: { path?: string; inferred?: string; places?: [number, string][] } = {},
): Promise<string> => {
  const { places = [], inferred } = more
  const source = [lines].flat()
  const rules = Object.entries(typeof is === 'string' ? { whole: is } : is)
  const outcome = await drawn(
    {
      ...CODE_TRACKS,
      rules: rules.map(([name, grammar], index) => {
        const [line, has] = places[index] ?? [1, source[0]!.trim().slice(0, 12)]
        const label = index === 0 && inferred !== undefined && { inferred }
        return { path, line, has, name, is: grammar, ...label }
      }),
      samples: Object.entries(samples).map(([text, fits]) => ({ text, fits })),
    },
    { [path]: source },
  )
  if (outcome.includes('must be corrected'))
    return refusalsOf(outcome).join('\n')
  return outcome.includes('Reasoning') ? 'drawn as Reasoning' : 'drawn'
}

// Protects: the reader who takes the tracks for the regular expression beside them. Fails when a grammar that takes other texts than its source is drawn, however far they are from the samples.
test('a grammar that takes other texts than the regular expression of its line is refused with the shortest of them', async () => {
  // Act
  const outcomes = [
    await drawnBeside('const ID = /^[0-9a-f]{8}$/', '[0-9a-z]{8}', {
      deadbeef: true,
      dead: false,
    }),
    await drawnBeside('const COUNT = /^\\d{1,3}$/', '[0-9]{1,5}', {
      7: true,
      x: false,
    }),
    await drawnBeside('const NAME = /^[a-z]{2,8}$/', '[a-z]{2,}', {
      abc: true,
      a: false,
    }),
    await drawnBeside('const WAY = /^(get|post)$/i', "'get' | 'post'", {
      get: true,
      got: false,
    }),
    await drawnBeside(
      'const WAY = /^(get|post|put|delete)$/',
      "'get' | 'post'",
      { get: true, got: false },
    ),
    await drawnBeside(
      'const IMAGE = /^[a-z]+\\.(png|jpe?g|webp)$/',
      "[a-z]+ '.' ('png' | 'jpg' | 'webp')",
      { 'a.png': true, 'a.gif': false },
    ),
    await drawnBeside(
      "const NAME = new RegExp('^[a-z]+(-[a-z]+)?$')",
      "[a-z]+ ('-' [a-z]+)*",
      { 'a-b': true, A: false },
    ),
  ]

  // Assert
  assert.deepEqual(outcomes, [
    'rules: the tracks take “aaaaaaag”, but the regular expression on src/a.ts:1 does not. Correct the rules.',
    'rules: the tracks take “0000”, but the regular expression on src/a.ts:1 does not. Correct the rules.',
    'rules: the tracks take “aaaaaaaaa”, but the regular expression on src/a.ts:1 does not. Correct the rules.',
    'rules: the tracks do not take “geT”, but the regular expression on src/a.ts:1 does. Correct the rules.',
    'rules: the tracks do not take “put”, but the regular expression on src/a.ts:1 does. Correct the rules.',
    'rules: the tracks do not take “a.jpeg”, but the regular expression on src/a.ts:1 does. Correct the rules.',
    'rules: the tracks take “a-a-a”, but the regular expression on src/a.ts:1 does not. Correct the rules.',
  ])
})

// Protects: the reader who sees what the source proves and what the chat read out of it. Fails when tracks nothing was compared with stand there without “Reasoning”, or the refusal does not say why nobody can compare them.
test('a grammar needs a “Reasoning” where no regular expression of its line proves it', async () => {
  // Arrange
  const digits = '[0-9]{4}'
  const samples = { 1234: true, abc: false }

  // Act
  const proven = [
    await drawnBeside(
      'const ID = /^[0-9]{4}$/ // four digits',
      digits,
      samples,
    ),
    await drawnBeside(
      'export const isId = (one: string) => /^[0-9]{4}$/.test(one)',
      digits,
      samples,
    ),
    await drawnBeside(
      'export const id = z.string().regex(/^\\d{4}$/, "Four digits")',
      digits,
      samples,
    ),
    // One that is not bound to the end of the text is right with what it matches.
    await drawnBeside('const ID = /^[0-9]{4}/', digits, samples),
  ]
  const reasons = [
    await drawnBeside('const LENGTH = 4', digits, samples),
    await drawnBeside(
      'const name = z.string().min(4).regex(/^[0-9]+$/)',
      '[0-9]{4,}',
      samples,
    ),
    await drawnBeside('const ID = /^(?=.*\\d)[a-z\\d]+$/', '[a-z0-9]+', {
      a1: true,
      '-': false,
    }),
    await drawnBeside(
      // The text of a known kind of key, as a program that looks for them writes it.
      `const ID = /^(?:${['ghp', 'a'.repeat(28)].join('_')}|[0-9]{4})$/`,
      '\\d{4}',
      samples,
    ),
    await drawnBeside('const ID = /^[0-9]{4}$/ = 3', digits, samples),
  ].map((refusal) => refusal.split(' Correct the rules, ')[0])
  const labeled = await drawnBeside('const LENGTH = 4', digits, samples, {
    inferred: 'the loop below asks each sign for a digit',
  })
  const proof = await drawnBeside('const ID = /^[0-9]+$/', digits, samples, {
    inferred: 'four digits are usual',
  })

  // Assert
  assert.deepEqual(proven, ['drawn', 'drawn', 'drawn', 'drawn'])
  assert.deepEqual(reasons, [
    'rules[0].inferred: is missing. Codebook finds no regular expression on src/a.ts:1 to compare the tracks with.',
    'rules[0].inferred: is missing. The tracks do not take “0”, but the regular expression on src/a.ts:1 by itself does, so something else decides as well.',
    'rules[0].inferred: is missing. The regular expression on src/a.ts:1 looks ahead or back, which no tracks can show.',
    'rules[0].inferred: is missing. A part of src/a.ts:1 is hidden, so Codebook does not compare the tracks with it.',
    'rules[0].inferred: is missing. Codebook cannot read src/a.ts: its syntax has a mistake.',
  ])
  assert.equal(labeled, 'drawn as Reasoning')
  // No label makes tracks right that the source proves wrong.
  assert.equal(
    proof,
    'rules: the tracks do not take “0”, but the regular expression on src/a.ts:1 does. Correct the rules.',
  )
})

// Protects: the reader of a form that a function reads piece by piece. Fails when only the whole form is compared, and a wrong part beside its own regular expression is drawn.
test('a further rule is compared with the regular expression it cites, and not with one it cites a part of', async () => {
  // Arrange
  const source = [
    'export function parseTag(text: string) {',
    '  const ID = /^[0-9]{4}$/',
    '  return text[0] === "#" && ID.test(text.slice(1))',
    '}',
  ]
  const drawnWith = (id: string, has: string): Promise<string> =>
    drawnBeside(
      source,
      { tag: "'#' id", id },
      { '#1234': true, '#': false },
      {
        inferred: 'the function takes the sign away first',
        places: [
          [1, 'function parseTag'],
          [2, has],
        ],
      },
    )

  // Act
  const outcomes = {
    right: await drawnWith('[0-9]{4}', 'const ID'),
    wrong: await drawnWith('[0-9]+', 'const ID'),
    part: await drawnWith('[0-9]+', '[0-9]'),
  }

  // Assert
  assert.deepEqual(outcomes, {
    right: 'drawn as Reasoning',
    wrong:
      'rules[1].is: the tracks take “0”, but the regular expression on src/a.ts:2 does not. Correct the rule, or copy into “has” the part of the expression it stands for.',
    part: 'drawn as Reasoning',
  })
})

// Protects: the reader who presses a sample or types one, and a secret of the source. Fails when a sample holds what the field cannot, a sign in brackets means something else than it looks like, or a hidden value stands in the tracks in pieces.
test('a grammar refuses a sample of two lines, a letter that means nothing in brackets, and a hidden value in pieces', async () => {
  // Arrange
  const inferred = 'read out of the code'

  // Act
  const outcomes = [
    await drawnBeside(
      'const LENGTH = 4',
      "'a' [\\n] 'b'",
      { 'a\nb': true, ab: false },
      { inferred },
    ),
    await drawnBeside(
      'const LENGTH = 4',
      '[\\D]+',
      { D: true, a: false },
      { inferred },
    ),
    await drawnBeside(
      'const LENGTH = 4',
      '[z-a]',
      { b: true, 1: false },
      { inferred },
    ),
    await drawnBeside(
      "const password = 'low-entropy'",
      "'low' '-entro' 'py' | 'x'",
      { x: true, y: false },
      { inferred, places: [[1, 'const password']] },
    ),
  ]

  // Assert
  assert.deepEqual(outcomes, [
    'samples[0].text: must be a text of one line, as the reader can type it.',
    'rules[0].is: has “\\D” in brackets, which means nothing here. Write the signs, such as [^0-9] for every sign but a digit.',
    'rules[0].is: has the range “z-a”, which runs backwards.',
    'what the figure shows repeats a text that Codebook hides on line 1 of src/a.ts, because it can be a secret. Say or cite something else.',
  ])
})

// Protects: the reader on a phone, and the one who hears the page. Fails when a long row runs out of the narrow page, or the tracks say nothing to a screen reader.
test('a Railroad Diagram is laid out for a phone, a column and a wide page, and told in words', async () => {
  // Act
  const html = await drawn({
    ...CODE_TRACKS,
    rules: [
      {
        path: 'src/dock.ts',
        line: 4,
        has: 'freeBerth',
        name: 'code',
        is: "'one' 'two' 'three' 'four' 'five' 'six'? [0-9]{2} ('a' | 'b')",
        inferred: 'read out of the code',
      },
    ],
    samples: [
      { text: 'onetwothreefourfive12a', fits: true },
      { text: 'one', fits: false },
    ],
  })
  const widths = Array.from(
    html.matchAll(
      /class="xp-scroll xr-tracks ([^"]+)"><svg viewBox="0 0 (\d+) /g,
    ),
    ([, room, width]) => [room, Number(width)] as const,
  )

  // Assert
  assert.deepEqual(
    widths.map(([room]) => room),
    ['xr-narrow', 'xr-middle', 'xr-wide'],
  )
  assert.ok(widths[0]![1] <= 284, `narrow: ${widths[0]![1]}`)
  assert.ok(widths[1]![1] <= 460, `middle: ${widths[1]![1]}`)
  assert.ok(widths[2]![1] <= 660, `wide: ${widths[2]![1]}`)
  assert.match(
    wordsOf(html),
    /code: “one”, then “two”, then “three”, then “four”, then “five”, then optionally “six”, then 2 times one sign of 0-9, then either “a”, or “b”\./,
  )
})

// ---- The page script ----

// Protects: the reader who types a text: the page answers as the publisher did. Fails when the script lacks a function or a constant the tracks need.
test('the page script reads a grammar and sends a text over it by itself', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-reading.mjs')
  const context = createContext({ answers: [] })
  const text = script().replace(
    'startReading(document);',
    `const rules = readRules([['code', "[A-Z]{2} '-' number '-X'?"], ['number', '\\\\d{3}']]);
     for (const typed of ['AB-123', 'AB-1x3']) { const { isThrough, ways, says } = travel(rules, typed); answers.push([isThrough, ways.length > 0, says]); }
     answers.push(waysThrough(rules).size);`,
  )

  // Act
  runInContext(text, context)

  // Assert
  assert.deepEqual(JSON.parse(JSON.stringify(context.answers)), [
    [true, true, '“AB-123” gets through to the end.'],
    [
      false,
      true,
      '“AB-1x3” stops at its sign 5, “x”. There the tracks go on with “0-9”.',
    ],
    36,
  ])
})

// Protects: the reader who holds a key a moment too long. Fails when a held Enter opens and closes a word again and again.
test('a key that is held presses once', async () => {
  // Arrange
  const { script } = await loadExplainerFamily('explainer-reading.mjs')
  const context = createContext({ presses: 0, prevented: 0 })
  const text = script().replace(
    'startReading(document);',
    `const listeners = {};
     pressable({ setAttribute() {}, addEventListener(name, listener) { listeners[name] = listener; } }, () => { presses += 1; });
     for (const repeat of [false, true, true]) listeners.keydown({ key: 'Enter', repeat, preventDefault() { prevented += 1; } });`,
  )

  // Act
  runInContext(text, context)

  // Assert
  assert.equal(context['presses'], 1)
  // The page does not scroll under a held blank either.
  assert.equal(context['prevented'], 3)
})

// Protects: the coverage rule of a Wiki: a file that only one of these figures shows counts as explained. Fails when the files a kind cites are not found in its record.
test('every kind of the family counts the files it cites as explained', async () => {
  // Arrange
  const { renderWikiExplainers } = await loadExplainerModule()
  const read = {
    paths: Object.keys(HARBOUR_SOURCES),
    sourceOf: (path: string) =>
      Object.hasOwn(HARBOUR_SOURCES, path)
        ? readFigureSource(HARBOUR_SOURCES[path]!, path)
        : undefined,
    hrefOf: (path: string, line: number) => `vscode://sample/${path}:${line}`,
    earlierOf: () => ({ problem: 'has no earlier version' }),
    earlierSources: [],
  }

  // Act
  const cited = READING_RECORDS.map((record) => {
    const { citedPaths } = renderWikiExplainers(
      {
        contentHtml: `<figure data-codebook-explainer="${record.id}"></figure>`,
        explainers: { version: 3, records: [record] },
      },
      read,
    )
    return `${String(record.kind)}: ${[...new Set(citedPaths)].join(', ')}`
  })

  // Assert
  assert.deepEqual(cited, [
    'linked-highlighting: src/code.ts',
    'pseudocode: src/dock.ts',
    'details-on-demand: src/dock.ts',
    'variable-level-of-detail: src/dock.ts',
    'type-expansion: src/list.ts, src/ship.ts',
    'faded-worked-example: src/signals.ts',
    'railroad-diagram: src/code.ts',
  ])
})
