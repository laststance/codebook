import type { ExplainerRecord } from './explainerRecords'

/** The invented project the figures of the Structure family are drawn from: a reading room whose shelf is one page. The examples of `references/explainer-structure.md` cite the same lines. */
export const READING_ROOM: Record<string, string[]> = {
  'package.json': [
    '{',
    '  "name": "reading-room",',
    '  "dependencies": {',
    '    "next": "16.1.0",',
    '    "pg": "^8.16.0",',
    '    "react": "19.2.0"',
    '  },',
    '  "devDependencies": {',
    '    "vitest": "4.1.0"',
    '  }',
    '}',
  ],
  'compose.yaml': ['services:', '  books-db:', '    image: postgres:17'],
  'app/layout.tsx': [
    'export default function Layout({ children }) {',
    '  return <body>{children}</body>',
    '}',
  ],
  'app/shelf/page.tsx': [
    "import { Suspense } from 'react'",
    "import { Filter } from '../../ui/filter'",
    "import Books, { ShelfSkeleton } from '../../ui/shelf'",
    '',
    'export default async function Page({ searchParams }) {',
    "  const { word = '', page = 1 } = await searchParams",
    '  return (',
    '    <main>',
    '      <Filter word={word} />',
    '      <Suspense fallback={<ShelfSkeleton />}>',
    '        <Books word={word} page={page} />',
    '      </Suspense>',
    '    </main>',
    '  )',
    '}',
  ],
  'ui/filter.tsx': [
    "'use client'",
    "import { useRouter } from 'next/navigation'",
    '',
    'export function Filter({ word }) {',
    '  const { replace } = useRouter()',
    '  return <input defaultValue={word} onChange={(event) => replace(`?word=${event.target.value}`)} />',
    '}',
  ],
  'ui/shelf.tsx': [
    "import { findBooks } from '../lib/books'",
    "import { Cover } from './cover'",
    '',
    'export default async function Shelf({ word, page }) {',
    '  const books = await findBooks(word, page)',
    '  return (',
    '    <ul>',
    '      {books.map((book) => (',
    '        <Cover key={book.id} book={book} />',
    '      ))}',
    '    </ul>',
    '  )',
    '}',
    '',
    'export const ShelfSkeleton = () => <p>Looking …</p>',
  ],
  'ui/cover.tsx': [
    "import type { Book } from '../lib/books'",
    '',
    'export function Cover({ book }: { book: Book }) {',
    '  return (',
    '    <li>',
    '      <b>{book.title}</b>',
    "      <span>{book.isLent ? 'Lent' : 'On the shelf'}</span>",
    '    </li>',
    '  )',
    '}',
  ],
  'lib/books.ts': [
    "import { query } from './db'",
    '',
    'export type Book = { id: number; title: string; isLent: boolean }',
    'const PAGE_SIZE = 20',
    '',
    'export async function findBooks(word, page) {',
    '  const rows = await query(',
    "    'select * from books where title ilike $1 limit $2 offset $3',",
    '    [`%${word}%`, PAGE_SIZE, (page - 1) * PAGE_SIZE],',
    '  )',
    '  return rows.map(toBook)',
    '}',
    '',
    'function toBook(row): Book {',
    '  return { id: row.id, title: row.title, isLent: row.lent_at !== null }',
    '}',
  ],
  'lib/db.ts': [
    "import { Pool } from 'pg'",
    '',
    'const pool = new Pool()',
    '',
    'export async function query(text, values) {',
    '  const { rows } = await pool.query(text, values)',
    '  return rows',
    '}',
  ],
  'lib/books.test.ts': [
    "import Shelf from '../ui/shelf'",
    "import { findBooks } from './books'",
  ],
}

/** An Annotated File Tree: a folder with a role, files with their lines. */
export const FILE_TREE: ExplainerRecord = {
  id: 'where-to-read',
  kind: 'annotated-file-tree',
  title: 'Where the shelf is made',
  point: 'Begin with page.tsx; it names every other file you need.',
  files: [
    {
      path: 'app/shelf/page.tsx',
      role: 'Reads the word from the address and puts the page together',
      line: 5,
      has: 'function Page',
    },
    {
      path: 'ui/',
      role: 'What a visitor sees',
      inferred: 'every file here returns elements',
    },
    {
      path: 'ui/filter.tsx',
      role: 'The field a word is typed into; runs in the browser',
      line: 1,
      has: 'use client',
    },
    {
      path: 'ui/shelf.tsx',
      role: 'Asks for the books and lists them',
      line: 5,
      has: 'findBooks(word, page)',
    },
    {
      path: 'lib/books.ts',
      role: 'Turns a word into a question to the database',
      line: 7,
      has: 'await query(',
    },
  ],
}

/** A Component Tree: a page a framework puts into its layout, a component of a library, one that is imported under another name, and two props. */
export const COMPONENT_TREE: ExplainerRecord = {
  id: 'shelf-parts',
  kind: 'component-tree',
  title: 'What the shelf page draws',
  point:
    'The word in the address reaches the list as a prop; no component keeps it.',
  components: [
    {
      id: 'layout',
      name: 'Layout',
      path: 'app/layout.tsx',
      line: 1,
      has: 'function Layout',
    },
    {
      id: 'page',
      name: 'Page',
      in: 'layout',
      path: 'app/shelf/page.tsx',
      line: 5,
      has: 'function Page',
      inferred: 'Next.js puts a page into the layout above it',
    },
    {
      id: 'filter',
      name: 'Filter',
      in: 'page',
      path: 'ui/filter.tsx',
      line: 4,
      has: 'function Filter',
    },
    {
      id: 'wait',
      name: 'Suspense',
      in: 'page',
      text: 'Shows the skeleton until the books are there',
    },
    {
      id: 'shelf',
      name: 'Shelf',
      in: 'wait',
      path: 'ui/shelf.tsx',
      line: 4,
      has: 'function Shelf',
    },
    {
      id: 'cover',
      name: 'Cover',
      in: 'shelf',
      path: 'ui/cover.tsx',
      line: 3,
      has: 'function Cover',
    },
  ],
  props: ['word', 'book'],
}

/** A Call Tree: a function of a library, and one that is handed on instead of called. */
export const CALL_TREE: ExplainerRecord = {
  id: 'books-calls',
  kind: 'call-tree',
  title: 'What asking for the books does',
  point: 'One question goes to the database, whatever the word is.',
  calls: [
    {
      id: 'shelf',
      name: 'Shelf',
      path: 'ui/shelf.tsx',
      line: 4,
      has: 'function Shelf',
    },
    {
      id: 'find',
      name: 'findBooks',
      in: 'shelf',
      path: 'lib/books.ts',
      line: 6,
      has: 'function findBooks',
      text: 'Gives at most 20 books',
    },
    {
      id: 'query',
      name: 'query',
      in: 'find',
      path: 'lib/db.ts',
      line: 5,
      has: 'function query',
    },
    {
      id: 'pool',
      name: 'pool.query',
      in: 'query',
    },
    {
      id: 'to-book',
      name: 'toBook',
      in: 'find',
      path: 'lib/books.ts',
      line: 14,
      has: 'function toBook',
    },
  ],
}

/** A Stack Diagram: three places, a manifest and a file of containers, two arrows. */
export const STACK: ExplainerRecord = {
  id: 'made-with',
  kind: 'stack-diagram',
  title: 'What the reading room runs on',
  point: 'One server asks one database; the browser never does.',
  places: [
    {
      id: 'browser',
      label: 'Browser',
    },
    {
      id: 'server',
      label: 'Server',
    },
    {
      id: 'box',
      label: 'Container',
    },
  ],
  parts: [
    {
      id: 'react',
      name: 'React',
      in: 'browser',
      path: 'package.json',
      line: 6,
      has: '"react"',
    },
    {
      id: 'next',
      name: 'Next.js',
      in: 'server',
      path: 'package.json',
      line: 4,
      has: '"next"',
      role: 'Pages and their data',
    },
    {
      id: 'db',
      name: 'PostgreSQL',
      in: 'box',
      path: 'compose.yaml',
      line: 3,
      has: 'postgres:17',
    },
  ],
  links: [
    {
      from: 'react',
      to: 'next',
      label: 'HTTP',
      path: 'ui/filter.tsx',
      line: 6,
      has: 'replace(',
    },
    {
      from: 'next',
      to: 'db',
      label: 'SQL',
      path: 'lib/db.ts',
      line: 6,
      has: 'pool.query(',
    },
  ],
}

/** A Dependency Structure Matrix of three folders without a circle. */
export const MATRIX: ExplainerRecord = {
  id: 'who-imports',
  kind: 'dependency-structure-matrix',
  title: 'Which part imports which',
  point:
    'Pages use the interface, the interface uses the data; nothing leads back.',
  modules: [
    {
      label: 'pages',
      paths: ['app/'],
    },
    {
      label: 'interface',
      paths: ['ui/'],
    },
    {
      label: 'data',
      paths: ['lib/'],
    },
  ],
}

/** A UI → Code Map: an area with two in it, side by side. */
export const CODE_MAP: ExplainerRecord = {
  id: 'shelf-screen',
  kind: 'ui-to-code-map',
  title: 'Which line draws what on the shelf',
  point: 'Each book is one Cover; its state is decided there.',
  areas: [
    {
      id: 'field',
      label: 'Search field',
      path: 'ui/filter.tsx',
      line: 6,
      has: '<input',
    },
    {
      id: 'list',
      label: 'List of books',
      path: 'ui/shelf.tsx',
      line: 7,
      endLine: 11,
      has: '<ul>',
    },
    {
      id: 'title',
      label: 'Title',
      in: 'list',
      path: 'ui/cover.tsx',
      line: 6,
      has: 'book.title',
    },
    {
      id: 'state',
      label: 'Lent or not',
      in: 'list',
      beside: true,
      path: 'ui/cover.tsx',
      line: 7,
      has: 'book.isLent',
      text: 'Change both words here.',
    },
  ],
}

/** A Semantic Zoom of three levels that ends in code. */
export const ZOOM: ExplainerRecord = {
  id: 'from-far',
  kind: 'semantic-zoom',
  title: 'The reading room from far to near',
  point: 'Every visit ends in one question to the database.',
  levels: [
    {
      label: 'Use',
      boxes: [
        {
          id: 'visitor',
          label: 'Visitor',
          inferred: 'the page asks for no account',
        },
        {
          id: 'room',
          label: 'Reading room',
          opens: true,
          path: 'package.json',
          line: 2,
          has: 'reading-room',
        },
      ],
      arrows: [
        {
          from: 'visitor',
          to: 'room',
          label: 'looks for a book',
          path: 'ui/filter.tsx',
          line: 6,
          has: '?word=',
        },
      ],
    },
    {
      label: 'Running parts',
      boxes: [
        {
          id: 'server',
          label: 'Next.js server',
          opens: true,
          path: 'lib/books.ts',
          line: 6,
          has: 'findBooks',
        },
        {
          id: 'db',
          label: 'PostgreSQL',
          path: 'compose.yaml',
          line: 3,
          has: 'postgres:17',
        },
      ],
      arrows: [
        {
          from: 'server',
          to: 'db',
          label: 'SQL',
          path: 'lib/db.ts',
          line: 6,
          has: 'pool.query(',
        },
      ],
    },
    {
      label: 'Code',
      code: {
        path: 'lib/books.ts',
        line: 6,
        endLine: 12,
      },
    },
  ],
}

/** One record of each kind of the Structure family. */
export const STRUCTURE_RECORDS: readonly ExplainerRecord[] = [
  FILE_TREE,
  COMPONENT_TREE,
  CALL_TREE,
  STACK,
  MATRIX,
  CODE_MAP,
  ZOOM,
]
