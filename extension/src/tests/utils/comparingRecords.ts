import type { ExplainerRecord } from './explainerRecords'

/** The commit the invented shop is compared with, by its whole hash; the records name its first seven digits. */
export const SHOP_COMMIT = '3f2a91c04e5d6b7a8091a2b3c4d5e6f708192a3b'

/** The invented shop as it is now: its recipes, its morning, three places for sessions, its checkout and its pages. */
export const SHOP_SOURCES: Record<string, string[]> = {
  'src/recipes.ts': [
    "import { db } from './db'",
    '',
    'export async function countRecipes() {',
    "  return db.count('recipes')",
    '}',
    '',
    '// Each season has its own recipes.',
    'export async function listRecipes(season) {',
    '  return db',
    "    .select('recipes')",
    "    .join('ingredients')",
    '    .where({ season })',
    "    .sort('title')",
    '}',
  ],
  'src/morning.ts': [
    "import { lightOven, mixDough, openTill } from './kitchen'",
    '',
    '/** What has to be done before the shop opens. */',
    'export async function prepareMorning() {',
    '  const [oven, dough, till] = await Promise.all([',
    '    lightOven(),',
    '    mixDough(),',
    '    openTill(),',
    '  ])',
    '  return { oven, dough, till }',
    '}',
    '',
    'export const JOBS = 3',
  ],
  'src/memory-store.ts': [
    '/** Keeps sessions as long as the process runs. */',
    '',
    'export class MemoryStore {',
    '  sessions = new Map()',
    '  save(session) {',
    '    this.sessions.set(session.id, session)',
    '  }',
    '}',
  ],
  'src/file-store.ts': [
    "import { writeFile } from 'node:fs/promises'",
    "import { join } from 'node:path'",
    '',
    '/** Keeps each session in a file of its own. */',
    '',
    'export class FileStore {',
    '  constructor(folder) {',
    '    this.folder = folder',
    '  }',
    '  async save(session) {',
    '    const path = join(this.folder, session.id)',
    '    await writeFile(path, JSON.stringify(session))',
    '  }',
    '}',
  ],
  'src/database-store.ts': [
    "import { db } from './db'",
    "import { sessions } from './tables'",
    '',
    'const DAYS = 30',
    '',
    '/** Keeps sessions for every server. */',
    '',
    '',
    'export class DatabaseStore {',
    '  async drop() {',
    '    await db.delete(sessions).where(olderThan(DAYS))',
    '  }',
    '',
    '  async save(session) {',
    '    await db.insert(sessions).values(session)',
    '  }',
    '}',
  ],
  'src/checkout/steps.ts': [
    "import { pay } from './payment/card'",
    "import { price } from './price'",
    '',
    'export const steps = [price, pay]',
    ...Array.from({ length: 56 }, (_nothing, index) => `// step ${index}`),
  ],
  'src/checkout/price.ts': Array.from(
    { length: 24 },
    (_nothing, index) => `// price ${index}`,
  ),
  'src/checkout/payment/card.ts': Array.from(
    { length: 16 },
    (_nothing, index) => `// card ${index}`,
  ),
  'src/pages/profile.tsx': [
    "import { steps } from '../checkout/steps'",
    '',
    '',
    '',
    '',
    '',
    'export default function Profile() {',
    '  return <Steps steps={steps} />',
    '}',
  ],
  'src/pages/recipes.tsx': Array.from(
    { length: 11 },
    (_nothing, index) => `// recipes ${index}`,
  ),
}

/** The same files at {@link SHOP_COMMIT}, where they were others, by commit and path. */
export const SHOP_EARLIER: Record<string, Record<string, string[]>> = {
  [SHOP_COMMIT]: {
    'src/recipes.ts': [
      "import { db } from './db'",
      '',
      'export async function countRecipes() {',
      "  return db.count('recipes')",
      '}',
      '',
      '// Each season has its own recipes.',
      'export async function listRecipes(season) {',
      "  const recipes = await db.select('recipes').where({ season }).sort('title')",
      '  for (const recipe of recipes) {',
      "    recipe.ingredients = await db.find('ingredients', recipe.id)",
      '  }',
      '  return recipes',
      '}',
    ],
    'src/morning.ts': [
      "import { lightOven, mixDough, openTill } from './kitchen'",
      '',
      '/** What has to be done before the shop opens. */',
      'export async function prepareMorning() {',
      '  const oven = await lightOven()',
      '  const dough = await mixDough()',
      '  const till = await openTill()',
      '  return { oven, dough, till }',
      '}',
    ],
  },
}

/** A Before / After Toggle that holds: five earlier lines became five others. */
export const RECIPES_TOGGLE = {
  id: 'one-query',
  kind: 'before-after-toggle',
  title: 'How a list of recipes gets its ingredients',
  point: 'One query with a join replaced one query for each recipe.',
  commit: '3f2a91c',
  code: { path: 'src/recipes.ts', line: 8, endLine: 14 },
  before: 'Every recipe asks for its ingredients.',
  after: 'The database joins both tables.',
  inferred: 'each await goes to the database',
}

/** A Literate Diff that holds: a removed place, what came there, and a line that stays. */
export const MORNING_DIFF = {
  id: 'start-together',
  kind: 'literate-diff',
  title: 'Three jobs start together',
  point: 'The shop waits for the slowest job only.',
  commit: '3f2a91c',
  parts: [
    {
      title: 'What was slow',
      text: 'Each await let the next job begin only at its end.',
      change: 'removed',
      path: 'src/morning.ts',
      line: 5,
      has: 'await lightOven()',
    },
    {
      title: 'All three begin at once',
      text: 'None of them needs the result of another.',
      change: 'added',
      path: 'src/morning.ts',
      line: 5,
      has: 'await Promise.all([',
      inferred: 'Promise.all waits for all of them',
    },
    {
      title: 'The caller sees no difference',
      text: 'The function still answers with three results.',
      change: 'same',
      path: 'src/morning.ts',
      line: 10,
      has: 'return { oven, dough, till }',
    },
  ],
}

/** A Comparison Matrix that holds: three things, and a cell of each proof. */
export const STORES_MATRIX = {
  id: 'stores',
  kind: 'comparison-matrix',
  title: 'Where a session can be kept',
  point: 'Only the database keeps sessions for several servers.',
  things: [
    {
      id: 'memory',
      label: 'MemoryStore',
      path: 'src/memory-store.ts',
      line: 3,
      endLine: 8,
      has: 'class MemoryStore',
    },
    {
      id: 'file',
      label: 'FileStore',
      path: 'src/file-store.ts',
      line: 6,
      has: 'class FileStore',
    },
    {
      id: 'database',
      label: 'DatabaseStore',
      path: 'src/database-store.ts',
      line: 9,
      has: 'class DatabaseStore',
    },
  ],
  rows: [
    {
      property: 'After a restart',
      cells: [
        {
          thing: 'memory',
          value: 'gone',
          path: 'src/memory-store.ts',
          line: 4,
          has: 'new Map()',
        },
        {
          thing: 'file',
          value: 'kept',
          path: 'src/file-store.ts',
          line: 12,
          has: 'writeFile(',
        },
        {
          thing: 'database',
          value: 'kept',
          path: 'src/database-store.ts',
          line: 15,
          has: 'insert(sessions)',
        },
      ],
    },
    {
      property: 'Old sessions',
      cells: [
        {
          thing: 'database',
          value: 'deleted',
          path: 'src/database-store.ts',
          line: 11,
          has: 'db.delete(sessions)',
          inferred: 'somebody has to call drop',
        },
        { thing: 'memory', absent: 'delete' },
        { thing: 'file', value: 'stay for ever', absent: 'unlink' },
      ],
    },
    {
      property: 'Several servers',
      cells: [
        { thing: 'memory', value: 'no', inferred: 'each process has its own' },
        { thing: 'file', value: 'no', inferred: 'each server has its disk' },
        {
          thing: 'database',
          value: 'yes',
          path: 'src/database-store.ts',
          line: 15,
          has: 'insert(sessions)',
        },
      ],
    },
  ],
}

/** A Treemap that holds: two levels, two named folders, one file left out. */
export const SHOP_TREEMAP = {
  id: 'sizes',
  kind: 'treemap',
  title: 'Where the code of the shop stands',
  point: 'Read src/checkout first.',
  root: 'src',
  measure: 'lines',
  depth: 2,
  parts: [
    {
      part: 'src/checkout',
      text: 'Prices and the order of the payment steps.',
      path: 'src/checkout/steps.ts',
      line: 4,
      has: 'export const steps',
      inferred: 'the pages only call them',
    },
    {
      part: 'src/pages/profile.tsx',
      text: 'Shows the steps.',
      path: 'src/pages/profile.tsx',
      line: 7,
      has: 'export default function Profile',
    },
  ],
  leaveOut: ['src/database-store.ts'],
}

/** One record of each kind of this family. */
export const COMPARING_RECORDS: readonly ExplainerRecord[] = [
  RECIPES_TOGGLE,
  MORNING_DIFF,
  STORES_MATRIX,
  SHOP_TREEMAP,
]
