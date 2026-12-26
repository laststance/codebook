/** What stands in a record for the hash of the commit that holds {@link COMPARING_EARLIER}: the check makes that commit in its sample project and writes the real hash here. */
export const EARLIER_COMMIT = 'e'.repeat(40)

/** Writes lines as a file. @example fileOf(['a', 'b']) // => 'a\nb\n' */
const fileOf = (lines) => `${lines.join('\n')}\n`
/** Writes a file of comment lines, so a folder has a known size. @example filler(2, 'price') // => '// price 1\n// price 2\n' */
const filler = (count, name) =>
  fileOf(Array.from({ length: count }, (_unused, at) => `// ${name} ${at + 1}`))

/** The lines above and below the counts, the same in both versions, so a part has lines to fold. */
const ABOVE_THE_COUNTS = [
  "import { countCustomers, countOpen, countOrders } from './counting'",
  '',
  "/** The overview's title. */",
  "export const TITLE = 'Overview'",
  '',
  '/** How many numbers it shows. */',
  'export const SHOWN = 3',
  '',
]
const BELOW_THE_COUNTS = [
  '  return { orders, customers, open }',
  '}',
  '',
  '/** Says a count. */',
  'export function said(count) {',
  "  return count === 0 ? 'none' : String(count)",
  '}',
]

/** The files the sample figures cite, as they are now. They stand in a folder of their own, so a map of it counts no file of another sample. */
export const COMPARING_SOURCES = {
  'shelf/orders.ts': fileOf([
    '/** The page shows ten orders with their names. */',
    'export async function listOrders(db, page) {',
    '  return db',
    "    .select('orders')",
    "    .join('customers')",
    '    .limit(10)',
    '    .offset(page * 10)',
    '}',
  ]),
  'shelf/counts.ts': fileOf([
    ...ABOVE_THE_COUNTS,
    'export async function readCounts() {',
    '  const [orders, customers, open] = await Promise.all([',
    '    countOrders(),',
    '    countCustomers(),',
    '    countOpen(),',
    '  ])',
    ...BELOW_THE_COUNTS,
  ]),
  'shelf/stores/memory.ts': fileOf([
    'export class MemoryStore {',
    '  sessions = new Map()',
    '  save(session) {',
    '    this.sessions.set(session.id, session)',
    '  }',
    '}',
  ]),
  'shelf/stores/file.ts': fileOf([
    "import { writeFile } from 'node:fs/promises'",
    '',
    'export class FileStore {',
    '  async save(session) {',
    '    await writeFile(session.id, JSON.stringify(session))',
    '  }',
    '}',
  ]),
  'shelf/stores/table.ts': fileOf([
    "import { sessions } from '../tables'",
    '',
    'export class TableStore {',
    '  async save(session) {',
    '    await this.db.insert(sessions).values(session)',
    '  }',
    '}',
  ]),
  'shelf/checkout/steps.ts': `export const steps = []\n${filler(59, 'step')}`,
  'shelf/checkout/price.ts': filler(30, 'price'),
}

/** The two files that changed, as they were at {@link EARLIER_COMMIT}. */
export const COMPARING_EARLIER = {
  'shelf/orders.ts': fileOf([
    '/** The page shows ten orders with their names. */',
    'export async function listOrders(db, page) {',
    "  const orders = await db.select('orders').limit(10).offset(page * 10)",
    '  for (const order of orders)',
    '    order.customer = await db.find(order.customerId)',
    '  return orders',
    '}',
  ]),
  'shelf/counts.ts': fileOf([
    ...ABOVE_THE_COUNTS,
    'export async function readCounts() {',
    '  const orders = await countOrders()',
    '  const customers = await countCustomers()',
    '  const open = await countOpen()',
    ...BELOW_THE_COUNTS,
  ]),
}

/** Cites a line of a file of the folder. @example at('orders.ts', 3, 'return db') // => { path: 'shelf/orders.ts', line: 3, has: 'return db' } */
const at = (file, line, has) => ({ path: `shelf/${file}`, line, has })

/** One figure of each of the four kinds. */
const COMPARING_RECORDS = [
  {
    id: 'one-query',
    kind: 'before-after-toggle',
    title: 'How the orders get their names',
    point: 'One query with a join replaced one query for each order.',
    commit: EARLIER_COMMIT,
    code: { path: 'shelf/orders.ts', line: 1, endLine: 8 },
    before: 'Every order asks for its customer.',
    after: 'The database joins both tables.',
  },
  {
    id: 'start-together',
    kind: 'literate-diff',
    title: 'Three counts start together',
    point: 'The page waits for the slowest count only.',
    commit: EARLIER_COMMIT,
    parts: [
      {
        title: 'What was slow',
        text: 'Each await let the next count begin only at its end.',
        change: 'removed',
        ...at('counts.ts', 10, 'await countOrders()'),
      },
      {
        title: 'All three begin at once',
        text: 'None of them needs the result of another.',
        change: 'added',
        ...at('counts.ts', 10, 'await Promise.all(['),
        inferred: 'Promise.all waits for all of them',
      },
      {
        title: 'What stays',
        text: 'The function answers with the same numbers.',
        change: 'same',
        ...at('counts.ts', 15, 'return { orders, customers, open }'),
      },
    ],
  },
  {
    id: 'stores',
    kind: 'comparison-matrix',
    title: 'Where a session can be kept',
    point: 'Only the table keeps sessions for several servers.',
    things: [
      {
        id: 'memory',
        label: 'MemoryStore',
        ...at('stores/memory.ts', 1, 'class MemoryStore'),
      },
      {
        id: 'file',
        label: 'FileStore',
        ...at('stores/file.ts', 3, 'class FileStore'),
      },
      {
        id: 'table',
        label: 'TableStore',
        ...at('stores/table.ts', 3, 'class TableStore'),
      },
    ],
    rows: [
      {
        property: 'After a restart',
        cells: [
          {
            thing: 'memory',
            value: 'gone',
            ...at('stores/memory.ts', 2, 'new Map()'),
          },
          {
            thing: 'file',
            value: 'kept',
            ...at('stores/file.ts', 5, 'writeFile('),
          },
          {
            thing: 'table',
            value: 'kept',
            ...at('stores/table.ts', 5, 'insert(sessions)'),
          },
        ],
      },
      {
        property: 'Several servers',
        cells: [
          { thing: 'memory', value: 'no', inferred: 'each has its own Map' },
          { thing: 'file', value: 'no', inferred: 'each has its own disk' },
          {
            thing: 'table',
            value: 'yes',
            ...at('stores/table.ts', 5, 'insert(sessions)'),
          },
        ],
      },
      {
        property: 'Old sessions',
        cells: [
          { thing: 'memory', absent: 'delete' },
          { thing: 'file', absent: 'unlink' },
          { thing: 'table', absent: 'delete' },
        ],
      },
    ],
  },
  {
    id: 'sizes',
    kind: 'treemap',
    title: 'Where the code of the shelf stands',
    point: 'Read the checkout first.',
    root: 'shelf',
    measure: 'lines',
    depth: 2,
    parts: [
      {
        part: 'shelf/checkout',
        text: 'Prices and the order of the steps.',
        ...at('checkout/steps.ts', 1, 'export const steps'),
      },
      {
        part: 'shelf/stores/table.ts',
        text: 'Keeps sessions for every server.',
        ...at('stores/table.ts', 3, 'class TableStore'),
      },
    ],
  },
]

/** The sample page that holds them; the Reader DOM check publishes it with its sample Wiki. */
export const COMPARING_PAGE = {
  path: 'pages/comparing.html',
  title: 'Versions, stores and sizes compared',
  section: 'Guide',
  contentHtml: `<h2 id="compared">Compared</h2>${COMPARING_RECORDS.map(({ id }) => `<figure data-codebook-explainer="${id}"></figure>`).join('')}`,
  sources: [{ path: 'shelf/orders.ts', line: 1 }],
  outline: [{ id: 'compared', label: 'Compared' }],
  explainers: { version: 3, records: COMPARING_RECORDS },
}
