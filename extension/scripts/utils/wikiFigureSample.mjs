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
