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

/** The files the sample figures cite. The lines and their numbers are those of the working examples of Decision Table, Code Step Tour and Numbered Callouts on the pinned Explainer Pattern page, so the Reader DOM check compares what a press does with what it does there. */
export const FIGURE_SOURCES = {
  'auth.config.ts': fileWithLines({
    8: '    authorized({ auth, request: { nextUrl } }) {',
    9: '      const isLoggedIn = !!auth?.user',
    10: "      const isOnDashboard = nextUrl.pathname.startsWith('/dashboard')",
    11: '      if (isOnDashboard) {',
    12: '        if (isLoggedIn) return true',
    13: '        return false',
    14: '      } else if (isLoggedIn) {',
    15: "        return Response.redirect(new URL('/dashboard', nextUrl))",
    16: '      }',
    17: '      return true',
    18: '    },',
  }),
  'app/ui/search.tsx': fileWithLines({
    6: 'export default function Search({ placeholder }) {',
    10: '  const handleSearch = useDebouncedCallback((term: string) => {',
    11: '    const params = new URLSearchParams(searchParams)',
    12: "    params.set('page', '1')",
    13: '    if (term) {',
    14: "      params.set('query', term)",
    15: '    } else {',
    16: "      params.delete('query')",
    17: '    }',
    18: '    replace(`${pathname}?${params.toString()}`)',
    19: '  }, 300)',
    26: '      <input',
    29: '        onChange={(e) => {',
    30: '          handleSearch(e.target.value)',
    31: '        }}',
  }),
  'app/dashboard/invoices/page.tsx': fileWithLines({
    20: 'export default async function Page(props) {',
    25: '  const totalPages = await fetchInvoicesPages(query)',
    36: '        <Table query={query} currentPage={currentPage} />',
  }),
  'app/ui/invoices/table.tsx': fileWithLines({
    8: 'export default async function InvoicesTable({ query, currentPage }) {',
    15: '  const invoices = await fetchFilteredInvoices(query, currentPage)',
  }),
  'app/lib/data.ts': fileWithLines({
    1: "import { db } from '@/db'",
    120: 'export async function fetchFilteredInvoices(query, currentPage) {',
    129: '    const data = await db',
    154: '    return data.map((row) => ({',
  }),
  'app/lib/retry.ts': fileWithLines({
    3: 'export async function fetchWithRetry(url) {',
    4: '  for (let attempt = 0; attempt < 5; attempt += 1) {',
    7: '    await sleep(100 * 2 ** attempt)',
  }),
  'app/lib/queue.ts': fileWithLines({
    2: 'const LIMIT = 10',
    5: '  if (waiting.length >= LIMIT) return drop(job)',
    9: 'setInterval(() => run(waiting.splice(0, 2)), 1000)',
  }),
}

/** One record of each pattern, with the conditions, steps and callouts of the pinned page's examples. */
export const FIGURE_RECORDS = [
  {
    id: 'who-may-open',
    kind: 'decision-table',
    title: 'Who may open which page',
    point: 'Two questions decide every request.',
    conditions: [
      {
        id: 'dashboard',
        label: 'Page under /dashboard',
        path: 'auth.config.ts',
        line: 10,
        has: "startsWith('/dashboard')",
      },
      {
        id: 'signedIn',
        label: 'Signed in',
        path: 'auth.config.ts',
        line: 9,
        has: '!!auth?.user',
      },
    ],
    rows: [
      {
        when: { dashboard: true, signedIn: true },
        result: 'The page opens.',
        path: 'auth.config.ts',
        line: 12,
        has: 'return true',
      },
      {
        when: { dashboard: true, signedIn: false },
        result: 'Sent to the sign-in page.',
        path: 'auth.config.ts',
        line: 13,
        has: 'return false',
        inferred: 'Auth.js redirects when it gets false',
      },
      {
        when: { dashboard: false, signedIn: true },
        result: 'Sent to /dashboard.',
        path: 'auth.config.ts',
        line: 15,
        has: 'Response.redirect(',
      },
      {
        when: { dashboard: false, signedIn: false },
        result: 'The page opens for a visitor.',
        path: 'auth.config.ts',
        line: 17,
        has: 'return true',
      },
    ],
  },
  {
    id: 'search-tour',
    kind: 'code-step-tour',
    title: 'From a typed letter to rows',
    point: 'The URL is the only link between the search box and the query.',
    parts: [
      ['user', 'User', 'app/ui/search.tsx', 26, '<input'],
      ['search', 'Search', 'app/ui/search.tsx', 6, 'function Search'],
      ['page', 'Page', 'app/dashboard/invoices/page.tsx', 20, 'function Page'],
      [
        'table',
        'InvoicesTable',
        'app/ui/invoices/table.tsx',
        8,
        'function InvoicesTable',
      ],
      [
        'data',
        'fetchFilteredInvoices',
        'app/lib/data.ts',
        120,
        'function fetchFilteredInvoices',
      ],
      ['db', 'PostgreSQL', 'app/lib/data.ts', 1, "from '@/db'"],
    ].map(([id, label, path, line, has]) => ({ id, label, path, line, has })),
    steps: [
      [
        'user',
        'search',
        'types a letter',
        'app/ui/search.tsx',
        29,
        'onChange=',
      ],
      [
        'search',
        'search',
        'waits 300 ms',
        'app/ui/search.tsx',
        10,
        'useDebouncedCallback(',
      ],
      [
        'search',
        'page',
        'changes the URL',
        'app/ui/search.tsx',
        18,
        'replace(`${pathname}',
      ],
      [
        'page',
        'data',
        'asks for the page count',
        'app/dashboard/invoices/page.tsx',
        25,
        'fetchInvoicesPages(query)',
      ],
      [
        'page',
        'table',
        'passes query',
        'app/dashboard/invoices/page.tsx',
        36,
        '<Table query={query}',
      ],
      [
        'table',
        'data',
        'asks for six rows',
        'app/ui/invoices/table.tsx',
        15,
        'fetchFilteredInvoices(query',
      ],
      ['data', 'db', 'SELECT', 'app/lib/data.ts', 129, 'await db'],
      [
        'data',
        'table',
        'returns the rows',
        'app/lib/data.ts',
        154,
        'return data.map(',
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
    id: 'search-callouts',
    kind: 'numbered-callouts',
    title: 'How the search box writes the URL',
    point:
      'Typing never fetches; it replaces the URL 300 ms after the last key.',
    code: { path: 'app/ui/search.tsx', line: 10, endLine: 19 },
    callouts: [
      {
        line: 11,
        has: 'new URLSearchParams(searchParams)',
        text: 'Copies the current URL.',
        inferred: 'the value of useSearchParams() is read-only',
      },
      {
        line: 12,
        has: "params.set('page', '1')",
        text: 'Back to page 1: page 3 of a new search may be empty.',
      },
      {
        line: 16,
        has: "params.delete('query')",
        text: 'An empty box removes the key and leaves no ?query=.',
      },
      {
        line: 18,
        has: 'replace(',
        text: 'Replaces the history entry, so Back does not walk through letters.',
      },
      { line: 19, has: '}, 300)', text: 'Waits 300 ms after the last key.' },
    ],
  },
]

/** The sample page that holds one figure of each pattern; the Reader DOM check publishes it with its sample Wiki. */
export const FIGURES_PAGE = {
  path: 'pages/figures.html',
  title: 'Figures the reader operates',
  section: 'Guide',
  contentHtml: `<h2 id="figures">Figures</h2>${FIGURE_RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
  sources: [{ path: 'auth.config.ts', line: 8 }],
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
 * @param {(string | number)[][]} nodes - Each node's name with, for a flow, its row and its column.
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
    ...(kind === 'flow' ? { row, column } : {}),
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

/** The drawings of {@link DIAGRAMS_PAGE}: four steps in three columns, as a script that fills many pages lays every flow; a grid that leads one arrow behind a node; and four parts that talk to each other. */
const DRAWING_RECORDS = [
  drawingRecord(
    'three-columns',
    'flow',
    [
      ['Request', 0, 0],
      ['RequestDispatcher', 0, 1],
      ['StoredEntry', 0, 2],
      ['Answer', 1, 0],
    ],
    [
      ['Request', 'RequestDispatcher', 'METHOD NOT ALLOWED'],
      ['RequestDispatcher', 'StoredEntry', 'reads the entry', 'it is stored'],
      ['StoredEntry', 'Answer', 'returns the stored value'],
    ],
  ),
  drawingRecord(
    'behind-a-node',
    'flow',
    [
      ['Map', 0, 0],
      ['State', 0, 1],
      ['Actions', 0, 2],
      ['Result', 1, 0],
    ],
    [
      ['Map', 'State', 'gives the state'],
      ['Map', 'Actions', 'gives the actions'],
      ['State', 'Result', 'is read'],
      ['Actions', 'Result', 'are accepted'],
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

/** Two sources the small models cite: the wait before the search replaces the URL, and the timer that a new letter clears. */
const WAIT_SOURCE = {
  path: 'app/ui/search.tsx',
  line: 10,
  has: 'useDebouncedCallback(',
}
/** The letters of the pinned page's Live Figure and the moments they are typed at. */
const TYPED = { times: [0, 130, 250, 430, 900, 1010, 1160], word: 'invoice' }

/** One record of each small model. The Live Figure and the Reactive Document have the numbers of the pinned Explainer Pattern page's examples, so the Reader DOM check compares what they calculate with what those examples do. */
export const MODEL_RECORDS = [
  {
    id: 'search-wait',
    kind: 'live-figure',
    title: 'How often the search box replaces the URL',
    point: 'Only a pause as long as the wait lets a call through.',
    sources: [
      WAIT_SOURCE,
      { path: 'app/ui/search.tsx', line: 19, has: '}, 300)' },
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
            label: 'replace()',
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
    say: "Seven letters make {calls} {calls == 1 ? 'call' : 'calls'} of replace(). The URL changes {wait} ms after the last letter.",
    expect: [
      { with: { wait: 300 }, is: 'calls == 2' },
      { with: { wait: 0 }, is: 'calls == 7' },
      { with: { wait: 600 }, is: 'calls == 1 and keys[6].fires == 1760' },
    ],
  },
  {
    id: 'retry-total',
    kind: 'reactive-document',
    title: 'How long all the tries take',
    point: 'The last wait alone is longer than all waits before it.',
    sources: [
      { path: 'app/lib/retry.ts', line: 4, has: 'attempt < 5' },
      { path: 'app/lib/retry.ts', line: 7, has: 'sleep(100 * 2 ** attempt)' },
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
      { path: 'app/lib/queue.ts', line: 5, has: 'waiting.length >= LIMIT' },
      { path: 'app/lib/queue.ts', line: 9, has: 'waiting.splice(0, 2)' },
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
            label: 'replace()',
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
            label: 'replace()',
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
  sources: [{ path: 'app/lib/retry.ts', line: 3 }],
  outline: [{ id: 'models', label: 'Small models' }],
  explainers: { version: 2, records: MODEL_RECORDS },
}
