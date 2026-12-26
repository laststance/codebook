/** The small model an ordinary chat wrote from plain words for a page about page numbers (Cursor, Grok 4.6, in the trial of Cycle 0198), as it was published: the text of its bars is a formula without braces. */
export const PAGE_NUMBERS_MODEL = {
  id: 'invoice-pages',
  kind: 'reactive-document',
  title: '全ページ数と今のページで出る番号',
  point:
    '7ページ以下は番号が全部出る。多いときは今のページが先頭3・末尾3・真ん中のどれかで、…の位置が変わる。',
  sources: [
    {
      path: 'app/lib/utils.ts',
      line: 45,
      has: 'totalPages <= 7',
    },
    {
      path: 'app/lib/utils.ts',
      line: 46,
      has: 'Array.from({ length: totalPages }',
    },
    {
      path: 'app/lib/utils.ts',
      line: 51,
      has: 'currentPage <= 3',
    },
    {
      path: 'app/lib/utils.ts',
      line: 52,
      has: "'...', totalPages - 1, totalPages",
    },
    {
      path: 'app/lib/utils.ts',
      line: 57,
      has: 'currentPage >= totalPages - 2',
    },
    {
      path: 'app/lib/utils.ts',
      line: 58,
      has: "'...', totalPages - 2, totalPages - 1, totalPages",
    },
    {
      path: 'app/lib/utils.ts',
      line: 67,
      has: 'currentPage - 1',
    },
    {
      path: 'app/lib/utils.ts',
      line: 71,
      has: 'totalPages,',
    },
  ],
  simplifies:
    'Pagination の JSX は generatePagination を呼んでいないので、これは関数の戻り値。currentPage が totalPages を超えても源と同じく末尾3枚の枝。スライダーは 1 以上。',
  inputs: [
    {
      type: 'number',
      id: 'totalPages',
      label: '全ページ数',
      min: 1,
      max: 20,
      step: 1,
      start: 12,
    },
    {
      type: 'number',
      id: 'currentPage',
      label: '今のページ',
      min: 1,
      max: 20,
      step: 1,
      start: 1,
    },
  ],
  values: {
    allPages: 'range(1, totalPages)',
    startPages: '[1, 2, 3, -1, totalPages - 1, totalPages]',
    endPages: '[1, 2, -1, totalPages - 2, totalPages - 1, totalPages]',
    midPages:
      '[1, -1, currentPage - 1, currentPage, currentPage + 1, -1, totalPages]',
    chosen:
      'totalPages <= 7 ? allPages : currentPage <= 3 ? startPages : currentPage >= totalPages - 2 ? endPages : midPages',
    compact: 'totalPages <= 7',
    nearStart: 'currentPage <= 3',
    nearEnd: 'currentPage >= totalPages - 2',
    shown: "join(each(chosen, it == -1 ? '...' : text(it)), ',')",
  },
  show: [
    {
      type: 'prose',
      text: '全ページは {totalPages}、今のページは {currentPage}。',
    },
    {
      type: 'bars',
      rows: 'chosen',
      label: 'Shown',
      size: '1',
      text: "it == -1 ? '…' : text(it)",
      tone: "it == currentPage ? 'hot' : it == -1 ? 'dim' : ''",
    },
  ],
  say: [
    {
      when: 'compact',
      text: '7ページ以下なので番号は全部出ます: {shown}。',
    },
    {
      when: 'nearStart',
      text: '今のページが先頭3枚以内なので、1 2 3 … と最後の2枚です: {shown}。',
    },
    {
      when: 'nearEnd',
      text: '今のページが末尾3枚以内なので、最初の2枚と … と最後の3枚です: {shown}。',
    },
    {
      text: '今のページの前後と、最初と最後です: {shown}。',
    },
  ],
  expect: [
    {
      with: {
        currentPage: 3,
        totalPages: 7,
      },
      is: "shown == '1,2,3,4,5,6,7'",
    },
    {
      with: {
        currentPage: 2,
        totalPages: 12,
      },
      is: "shown == '1,2,3,...,11,12'",
    },
    {
      with: {
        currentPage: 6,
        totalPages: 12,
      },
      is: "shown == '1,...,5,6,7,...,12'",
    },
    {
      with: {
        currentPage: 11,
        totalPages: 12,
      },
      is: "shown == '1,2,...,10,11,12'",
    },
    {
      with: {
        currentPage: 1,
        totalPages: 1,
      },
      is: "shown == '1'",
    },
    {
      with: {
        currentPage: 20,
        totalPages: 20,
      },
      is: "shown == '1,2,...,18,19,20'",
    },
    {
      with: {
        currentPage: 10,
        totalPages: 20,
      },
      is: "shown == '1,...,9,10,11,...,20'",
    },
  ],
}

/** The cited lines of the function that lists the page numbers, by their numbers. */
const PAGE_NUMBER_LINES: Record<number, string> = {
  '45': 'totalPages <= 7',
  '46': 'Array.from({ length: totalPages }',
  '51': 'currentPage <= 3',
  '52': "'...', totalPages - 1, totalPages",
  '57': 'currentPage >= totalPages - 2',
  '58': "'...', totalPages - 2, totalPages - 1, totalPages",
  '67': 'currentPage - 1',
  '71': 'totalPages,',
}

/** The lines that model cites, each at its place; the other lines of the file are empty. */
export const PAGE_NUMBERS_SOURCES: Record<string, string[]> = {
  'app/lib/utils.ts': Array.from(
    { length: 74 },
    (_line, index) => PAGE_NUMBER_LINES[index + 1] ?? '',
  ),
}
