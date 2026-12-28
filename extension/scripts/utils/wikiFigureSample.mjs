/**
 * Writes a source file that holds given lines at given numbers, so a record can cite the line numbers of a real file without a copy of it.
 * Called below for the files the sample figures cite.
 * @param {Record<number, string>} lines - The lines by number.
 * @returns {string} The file: the given lines, and a comment on every other line up to the last given one.
 * @example
 * fileWithLines({ 2: 'return true' }) // => '// line 1\nreturn true\n'
 */
function fileWithLines(lines) {
  const last = Math.max(...Object.keys(lines).map(Number))
  return Array.from(
    { length: last },
    (_unused, index) => `${lines[index + 1] ?? `// line ${index + 1}`}\n`,
  ).join('')
}

/** The files the sample figures cite: the desk of an invented library, where a visitor borrows books and writes notes about them. Only the lines a figure names are written; the others are comments. */
export const FIGURE_SOURCES = {
  'desk/lending.ts': fileWithLines({
    4: 'export function mayTakeHome(book, visitor) {',
    5: '  const hasCard = Boolean(visitor.card)',
    6: "  const isRare = book.shelf.startsWith('rare/')",
    7: '  if (isRare) {',
    8: "    if (hasCard) return 'read it here'",
    9: "    return 'ask at the desk'",
    10: '  }',
    11: "  if (hasCard) return 'take it home'",
    12: '  offerCard(visitor)',
    13: "  return 'read it here'",
    14: '}',
  }),
  'desk/note-field.ts': fileWithLines({
    8: 'export function NoteField(book, page) {',
    14: '  const keepNote = afterPause(async (text) => {',
    15: '    const note = text.trim()',
    16: '    if (note.length > LONGEST) {',
    17: '      return page.say(`${note.length - LONGEST} letters too many`)',
    18: '    }',
    19: '    const kept = await notes.put(book.id, note)',
    20: '    if (kept.before === note) return',
    21: "    page.show(book, { mark: 'kept' })",
    22: '    await tellReadersOf(book, kept)',
    23: '  }, 300)',
    29: "  field.addEventListener('input', () => {",
    30: '    keepNote(field.value)',
    31: '  })',
  }),
  'desk/book-page.ts': fileWithLines({
    12: 'export async function BookPage(id) {',
    17: '  const count = await countNotesOfTheBook(id)',
    24: '  page.append(await NotesOfTheBook({ id, first: 0 }))',
  }),
  'desk/notes-of-the-book.ts': fileWithLines({
    6: 'export async function NotesOfTheBook({ id, first }) {',
    9: '  const notes = await readNotesOfTheBook(id, first)',
  }),
  'desk/notes.ts': fileWithLines({
    2: "import { db } from './open-database'",
    44: 'export async function readNotesOfTheBook(id, first) {',
    47: '  const rows = await db.all(NOTES_OF_A_BOOK, id, first)',
    58: '  return rows.map((row) => ({',
  }),
  'desk/retry.ts': fileWithLines({
    3: 'export async function askTheCatalogue(title) {',
    4: '  for (let attempt = 0; attempt < 5; attempt += 1) {',
    7: '    await sleep(100 * 2 ** attempt)',
  }),
  'desk/queue.ts': fileWithLines({
    2: 'const LIMIT = 10',
    5: '  if (waiting.length >= LIMIT) return drop(job)',
    9: 'setInterval(() => run(waiting.splice(0, 2)), 1000)',
  }),
}

/** One record of each pattern that is drawn from source. */
export const FIGURE_RECORDS = [
  {
    id: 'who-may-take-it-home',
    kind: 'decision-table',
    title: 'Who may take which book home',
    point: 'Two questions decide it at the desk.',
    conditions: [
      {
        id: 'rare',
        label: 'Book from rare/',
        path: 'desk/lending.ts',
        line: 6,
        has: "startsWith('rare/')",
      },
      {
        id: 'card',
        label: 'Has a card',
        path: 'desk/lending.ts',
        line: 5,
        has: 'Boolean(visitor.card)',
      },
    ],
    rows: [
      {
        when: { rare: true, card: true },
        result: 'The visitor reads it here.',
        path: 'desk/lending.ts',
        line: 8,
        has: "return 'read it here'",
      },
      {
        when: { rare: true, card: false },
        result: 'The visitor is sent to the desk.',
        path: 'desk/lending.ts',
        line: 9,
        has: "return 'ask at the desk'",
        inferred: 'only the desk holds the key of rare/',
      },
      {
        when: { rare: false, card: true },
        result: 'The visitor takes it home.',
        path: 'desk/lending.ts',
        line: 11,
        has: "return 'take it home'",
      },
      {
        when: { rare: false, card: false },
        result: 'The visitor reads it here and is offered a card.',
        path: 'desk/lending.ts',
        line: 13,
        has: "return 'read it here'",
      },
    ],
  },
  {
    id: 'note-tour',
    kind: 'code-step-tour',
    title: 'From a typed letter to the notes of a book',
    point:
      'The field and the list never talk to each other; the page reads the notes again.',
    parts: [
      [
        'visitor',
        'Visitor',
        'desk/note-field.ts',
        29,
        'field.addEventListener',
      ],
      ['field', 'NoteField', 'desk/note-field.ts', 8, 'function NoteField'],
      ['page', 'BookPage', 'desk/book-page.ts', 12, 'function BookPage'],
      [
        'list',
        'NotesOfTheBook',
        'desk/notes-of-the-book.ts',
        6,
        'function NotesOfTheBook',
      ],
      [
        'notes',
        'readNotesOfTheBook',
        'desk/notes.ts',
        44,
        'function readNotesOfTheBook',
      ],
      ['db', 'SQLite', 'desk/notes.ts', 2, "from './open-database'"],
    ].map(([id, label, path, line, has]) => ({ id, label, path, line, has })),
    steps: [
      [
        'visitor',
        'field',
        'types a letter',
        'desk/note-field.ts',
        29,
        "'input'",
      ],
      [
        'field',
        'field',
        'waits 300 ms',
        'desk/note-field.ts',
        14,
        'afterPause(',
      ],
      [
        'field',
        'page',
        'marks the book',
        'desk/note-field.ts',
        21,
        'page.show(book',
      ],
      [
        'page',
        'notes',
        'asks how many there are',
        'desk/book-page.ts',
        17,
        'countNotesOfTheBook(id)',
      ],
      [
        'page',
        'list',
        'passes the id',
        'desk/book-page.ts',
        24,
        'NotesOfTheBook({ id',
      ],
      [
        'list',
        'notes',
        'asks for ten notes',
        'desk/notes-of-the-book.ts',
        9,
        'readNotesOfTheBook(id',
      ],
      ['notes', 'db', 'SELECT', 'desk/notes.ts', 47, 'await db.all'],
      [
        'notes',
        'list',
        'returns the notes',
        'desk/notes.ts',
        58,
        'return rows.map(',
      ],
    ].map(([from, to, label, path, line, has]) => ({
      from,
      to,
      label,
      path,
      line,
      has,
    })),
  },
  {
    id: 'note-callouts',
    kind: 'numbered-callouts',
    title: 'How the field keeps a note',
    point:
      'A note is kept 300 ms after the last letter, and only when it changed.',
    code: { path: 'desk/note-field.ts', line: 14, endLine: 23 },
    callouts: [
      {
        line: 15,
        has: 'text.trim()',
        text: 'Spaces at both ends are not part of the note.',
      },
      {
        line: 16,
        has: 'note.length > LONGEST',
        text: 'A note that is too long is not kept; the page says by how much.',
      },
      {
        line: 19,
        has: 'notes.put(book.id, note)',
        text: 'One note for each book, so a second text replaces the first.',
        inferred: 'put() has no key but the book',
      },
      {
        line: 20,
        has: 'kept.before === note',
        text: 'The same text again changes nothing, so nobody hears of it.',
      },
      { line: 23, has: '}, 300)', text: 'Waits 300 ms after the last letter.' },
    ],
  },
]

/** The sample page that holds one figure of each pattern; the Reader DOM check publishes it with its sample Wiki. */
export const FIGURES_PAGE = {
  path: 'pages/figures.html',
  title: 'Figures the reader operates',
  section: 'Guide',
  contentHtml: `<h2 id="figures">Figures</h2>${FIGURE_RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
  sources: [{ path: 'desk/lending.ts', line: 4 }],
  outline: [{ id: 'figures', label: 'Figures' }],
  explainers: { version: 1, records: FIGURE_RECORDS },
}

/** The citation every node and arrow of the sample drawings carries; the check looks at their places, not at what they say. */
const DRAWN_SOURCE = {
  path: 'src/a.ts',
  line: 1,
  endLine: 1,
  quote: 'export const value = 1',
}

/**
 * A sample diagram record.
 * Called below for {@link DIAGRAMS_PAGE}.
 * @param {string} id - The diagram's id.
 * @param {'flow' | 'sequence'} kind - What it draws.
 * @param {(string | number)[][]} nodes - Each node's name with, for a flow of an older record, its row and its column.
 * @param {string[][]} arrows - Each arrow's start, end, label and, for a branch, its condition.
 * @returns {object} The record.
 * @example
 * drawingRecord('talk', 'sequence', [['Form'], ['Server']], [['Form', 'Server', 'sends the text']])
 */
const drawingRecord = (id, kind, nodes, arrows) => ({
  id,
  title: `The drawing ${id}`,
  caption: 'Only `value` decides.',
  kind,
  nodes: nodes.map(([name, row, column]) => ({
    id: name,
    label: name,
    ...(row === undefined ? {} : { row, column }),
    sources: [DRAWN_SOURCE],
  })),
  edges: arrows.map(([from, to, label, condition], index) => ({
    id: `arrow-${index + 1}`,
    from,
    to,
    label,
    kind: condition ? 'branch' : 'call',
    ...(condition ? { condition } : {}),
    sources: [DRAWN_SOURCE],
  })),
})

/** The drawings of {@link DIAGRAMS_PAGE}: a flow of an older record, whose grid leads one arrow behind a node; a flow with a decision, a way back and conditions in Japanese; four parts that talk to each other; and eight, which are wider than a narrow article. */
const DRAWING_RECORDS = [
  drawingRecord(
    'older-grid',
    'flow',
    [
      ['Map', 0, 0],
      ['StateOfTheStore', 0, 1],
      ['Actions', 0, 2],
      ['Result', 1, 0],
    ],
    [
      ['Map', 'StateOfTheStore', 'METHOD NOT ALLOWED'],
      ['Map', 'Actions', 'gives the actions'],
      ['StateOfTheStore', 'Result', 'is read', 'it is stored'],
      ['Actions', 'Result', 'are accepted'],
    ],
  ),
  drawingRecord(
    'way-back',
    'flow',
    [['TakeNext'], ['SendMail'], ['MarkAsSent'], ['WaitAndRetry'], ['GiveUp']],
    [
      ['TakeNext', 'SendMail', 'メールを渡す'],
      ['SendMail', 'MarkAsSent', '時刻を書き残す', 'サーバーが受け取った'],
      ['SendMail', 'WaitAndRetry', 'あとで試す', 'サーバーが混んでいる'],
      ['WaitAndRetry', 'SendMail', 'もう一度送る', '試したのが五回より少ない'],
      ['WaitAndRetry', 'GiveUp', 'あきらめる', '五回目も失敗した'],
      ['MarkAsSent', 'TakeNext', '次のメールへ進む'],
    ],
  ),
  drawingRecord(
    'four-parts',
    'sequence',
    [['Form'], ['Server'], ['Session'], ['Database']],
    [
      ['Form', 'Server', 'sends the password'],
      ['Server', 'Session', 'METHOD NOT ALLOWED'],
      ['Session', 'Database', 'reads the user by e-mail'],
      ['Session', 'Form', 'sets the cookie', 'the password fits'],
    ],
  ),
  drawingRecord(
    'eight-parts',
    'sequence',
    [
      ['Browser'],
      ['EdgeProxy'],
      ['Session'],
      ['Authorization'],
      ['Notes'],
      ['Database'],
      ['MailQueue'],
      ['AuditLog'],
    ],
    [
      ['Browser', 'EdgeProxy', 'asks for the notes'],
      ['EdgeProxy', 'Notes', 'hands the request on'],
      ['Notes', 'AuditLog', 'writes who read them'],
      ['AuditLog', 'AuditLog', 'removes old entries'],
    ],
  ),
]

/** The sample page that holds the drawings of the diagram renderer; the Reader DOM check publishes it with its sample Wiki. */
export const DIAGRAMS_PAGE = {
  path: 'pages/diagrams.html',
  title: 'Drawings',
  section: 'Guide',
  contentHtml: `<h2 id="drawings">What \`value\` decides</h2><p>Nothing else is asked.</p>${DRAWING_RECORDS.map(({ id }) => `<figure data-codebook-diagram="${id}"></figure>`).join('')}<h2 id="sentences">Sentences</h2><p>Each figure draws one answer. The rest stands beside it.</p>`,
  sources: [{ path: 'src/a.ts', line: 1 }],
  outline: [{ id: 'drawings', label: 'What `value` decides' }],
  diagrams: DRAWING_RECORDS,
}

/** The source most small models cite: the wait before a typed note is kept. */
const WAIT_SOURCE = {
  path: 'desk/note-field.ts',
  line: 14,
  has: 'afterPause(',
}
/** Seven typed letters and the moments they are typed at: two groups with a pause between them that is longer than the wait in the source. */
const TYPED = { times: [0, 140, 260, 410, 880, 1020, 1170], word: 'gardens' }

/** One record of each small model. The Reader DOM check calculates the same results by rules of its own and compares them. */
export const MODEL_RECORDS = [
  {
    id: 'note-wait',
    kind: 'live-figure',
    title: 'How often a typed note is kept',
    point: 'Only a pause as long as the wait lets a call through.',
    sources: [
      WAIT_SOURCE,
      { path: 'desk/note-field.ts', line: 23, has: '}, 300)' },
    ],
    simplifies:
      'Seven letters typed at fixed moments. The source waits 300 ms; here you can change that.',
    inputs: [
      {
        type: 'number',
        id: 'wait',
        label: 'Wait',
        min: 0,
        max: 600,
        step: 10,
        start: 300,
        unit: 'ms',
      },
    ],
    lists: TYPED,
    tables: {
      keys: {
        from: 'times',
        columns: {
          fires: 'it + wait',
          isSent: 'row == last or next.it >= fires',
        },
      },
    },
    values: { calls: 'count(keys.isSent)' },
    show: [
      {
        type: 'timeline',
        from: 0,
        to: 1800,
        unit: 'ms',
        lanes: [
          {
            label: 'Typed',
            marks: { rows: 'keys', at: 'it', text: '{word[row]}' },
          },
          {
            label: 'put()',
            marks: {
              rows: 'keys',
              at: 'fires',
              when: 'isSent',
              text: '{slice(word, 0, row + 1)}',
              tone: 'hot',
            },
          },
        ],
      },
    ],
    say: "Seven letters make {calls} {calls == 1 ? 'call' : 'calls'} of put(). The whole note is kept {wait} ms after the last letter.",
    expect: [
      { with: { wait: 300 }, is: 'calls == 2' },
      { with: { wait: 0 }, is: 'calls == 7' },
      { with: { wait: 600 }, is: 'calls == 1 and keys[6].fires == 1770' },
    ],
  },
  {
    id: 'retry-total',
    kind: 'reactive-document',
    title: 'How long all the tries take',
    point: 'The last wait alone is longer than all waits before it.',
    sources: [
      { path: 'desk/retry.ts', line: 4, has: 'attempt < 5' },
      { path: 'desk/retry.ts', line: 7, has: 'sleep(100 * 2 ** attempt)' },
    ],
    simplifies: 'Counts the waits alone, not the time of the requests',
    inputs: [
      {
        type: 'number',
        id: 'base',
        label: 'First wait',
        min: 50,
        max: 1000,
        step: 50,
        start: 100,
        unit: 'ms',
      },
      {
        type: 'number',
        id: 'factor',
        label: 'Factor',
        min: 1,
        max: 4,
        step: 1,
        start: 2,
      },
      {
        type: 'number',
        id: 'tries',
        label: 'Tries',
        min: 2,
        max: 7,
        step: 1,
        start: 5,
      },
    ],
    tables: {
      waits: {
        from: 'range(1, tries - 1)',
        columns: { ms: 'base * pow(factor, it - 1)' },
      },
    },
    values: { total: 'sum(waits.ms)' },
    show: [
      {
        type: 'prose',
        text: 'When a request fails, wait {base} ms and try again. Each wait is {factor} times the one before. There are at most {tries} tries.',
      },
      {
        type: 'bars',
        rows: 'waits',
        label: 'After try {it}',
        size: 'ms',
        text: "{ms >= 1000 ? round(ms / 1000, 2) + ' s' : ms + ' ms'}",
      },
    ],
    say: [
      {
        when: 'total > 10000',
        text: 'When every try fails, a user waits {round(total / 1000, 2)} s: too long in front of a screen.',
        tone: 'bad',
      },
      {
        when: 'total > 1000',
        text: 'When every try fails, a user waits {round(total / 1000, 2)} s, so the page says that it tries again.',
      },
      {
        text: 'When every try fails, a user waits {total} ms: no message needed.',
        tone: 'good',
      },
    ],
    expect: [
      { with: { base: 100, factor: 2, tries: 5 }, is: 'total == 1500' },
      { with: { factor: 1, tries: 2 }, is: 'total == 100' },
    ],
  },
  {
    id: 'queue-run',
    kind: 'simulation',
    title: 'When the queue begins to drop jobs',
    point: 'One job too many a second fills any queue.',
    sources: [
      { path: 'desk/queue.ts', line: 5, has: 'waiting.length >= LIMIT' },
      { path: 'desk/queue.ts', line: 9, has: 'waiting.splice(0, 2)' },
    ],
    simplifies: 'Jobs come evenly, all at the start of a second.',
    inputs: [
      {
        type: 'clock',
        id: 'now',
        label: 'Time',
        min: 0,
        max: 30,
        step: 1,
        start: 0,
        unit: 's',
      },
      {
        type: 'number',
        id: 'arrive',
        label: 'New jobs a second',
        min: 1,
        max: 5,
        step: 1,
        start: 3,
      },
    ],
    lists: { limit: 10, taken: 2 },
    tables: {
      seconds: {
        from: 'range(0, now)',
        columns: {
          left: 'row == 0 ? 0 : max(0, prev.waiting - taken)',
          lost: 'max(0, left + arrive - limit)',
          waiting: 'left + arrive - lost',
        },
      },
    },
    values: {
      waits: 'seconds[len(seconds) - 1].waiting',
      dropped: 'sum(seconds.lost)',
    },
    show: [
      {
        type: 'bars',
        rows: "[['Waiting', waits]]",
        label: '{it[0]}',
        size: 'it[1]',
        to: 'limit',
        text: '{it[1]} of {limit}',
        tone: "waits == limit ? 'bad' : 'hot'",
      },
      {
        type: 'timeline',
        from: 0,
        to: 30,
        unit: 's',
        lanes: [
          {
            label: 'Dropped',
            marks: {
              rows: 'seconds',
              at: 'it',
              when: 'lost > 0',
              text: '{lost}',
              tone: 'bad',
            },
          },
        ],
      },
    ],
    say: 'After {now} s, {waits} jobs wait and {dropped} were dropped.',
    expect: [
      { with: { now: 0 }, is: 'waits == 3 and dropped == 0' },
      { with: { now: 8 }, is: 'waits == 10 and dropped == 1' },
      { with: { now: 30, arrive: 2 }, is: 'waits == 2 and dropped == 0' },
    ],
  },
  {
    id: 'waits-compared',
    kind: 'small-multiples',
    title: 'Which wait lets how many calls through',
    point: 'Below the pause between two letters, the wait saves nothing.',
    sources: [WAIT_SOURCE],
    simplifies: 'Seven letters, all with the same pause between them.',
    inputs: [
      {
        type: 'number',
        id: 'pause',
        label: 'Pause between letters',
        min: 50,
        max: 250,
        step: 10,
        start: 150,
        unit: 'ms',
      },
    ],
    cases: {
      id: 'wait',
      values: [100, 150, 200, 300].map((is) => ({
        is,
        label: "{wait} ms: {calls == 1 ? '1 call' : calls + ' calls'}",
      })),
    },
    tables: {
      keys: {
        from: 'range(0, 6)',
        columns: {
          at: 'it * pause',
          fires: 'at + wait',
          isSent: 'row == last or at + pause >= fires',
        },
      },
    },
    values: { calls: 'count(keys.isSent)' },
    show: [
      {
        type: 'timeline',
        from: 0,
        to: 1800,
        unit: 'ms',
        lanes: [
          {
            label: 'put()',
            marks: {
              rows: 'keys',
              at: 'fires',
              when: 'isSent',
              tone: 'hot',
            },
          },
        ],
      },
    ],
    say: 'With {pause} ms between two letters, every wait up to {pause} ms sends all seven.',
    expect: [
      { with: { wait: 100 }, is: 'calls == 7' },
      { with: { wait: 200 }, is: 'calls == 1' },
      { with: { wait: 200, pause: 250 }, is: 'calls == 7' },
    ],
  },
  {
    id: 'wait-or-pace',
    kind: 'side-by-side-mechanism',
    title: 'Waiting for a pause, or a fixed pace',
    point: 'Waiting sends the last text alone; a pace sends texts on the way.',
    sources: [WAIT_SOURCE],
    simplifies:
      'The source waits. The fixed pace is not in it and stands here for comparison.',
    inputs: [
      {
        type: 'number',
        id: 'time',
        label: 'Time',
        min: 100,
        max: 600,
        step: 100,
        start: 300,
        unit: 'ms',
      },
    ],
    cases: {
      id: 'way',
      values: [
        { is: 'pause', label: 'Waits for a pause: {calls} calls' },
        { is: 'pace', label: 'Fixed pace: {calls} calls' },
      ],
    },
    lists: TYPED,
    tables: {
      keys: {
        from: 'times',
        columns: {
          free: 'row == 0 ? 0 : prev.isFirst ? prev.it + time : prev.free',
          isFirst: 'it >= free',
          fires: "way == 'pause' ? it + time : it",
          isSent: "way == 'pause' ? row == last or next.it >= fires : isFirst",
        },
      },
    },
    values: { calls: 'count(keys.isSent)' },
    show: [
      {
        type: 'timeline',
        from: 0,
        to: 1800,
        unit: 'ms',
        lanes: [
          {
            label: 'Typed',
            marks: { rows: 'keys', at: 'it', text: '{word[row]}' },
          },
          {
            label: 'put()',
            marks: {
              rows: 'keys',
              at: 'fires',
              when: 'isSent',
              text: '{slice(word, 0, row + 1)}',
              tone: 'hot',
            },
          },
        ],
      },
    ],
    say: 'Both have the same time, {time} ms, and the same seven letters.',
    expect: [
      { with: { way: 'pause' }, is: 'calls == 2' },
      { with: { way: 'pace' }, is: 'calls == 3' },
      { with: { way: 'pace', time: 100 }, is: 'calls == 7' },
    ],
  },
]

/** The sample page that holds one figure of each small model; the Reader DOM check publishes it with its sample Wiki. */
export const MODELS_PAGE = {
  path: 'pages/models.html',
  title: 'Small models the reader operates',
  section: 'Guide',
  contentHtml: `<h2 id="models">Small models</h2>${MODEL_RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
  sources: [{ path: 'desk/retry.ts', line: 3 }],
  outline: [{ id: 'models', label: 'Small models' }],
  explainers: { version: 2, records: MODEL_RECORDS },
}
