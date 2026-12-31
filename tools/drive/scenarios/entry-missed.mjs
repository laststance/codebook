// Two lines that do not run while the first page appears: what the server says when every seat is taken, and what a press does. The run
// names both, goes on, and shows the press. On both bundlers; the page's own miss takes the 20 s that a line of the page has.
export default {
  application: 'several-pages',
  name: 'Why the board does not say that it is full',
  entryPath: '/board',
  before: [{ kind: 'visible', selector: '#late' }],
  afterAll: [
    {
      kind: 'text',
      selector: '#add-seat',
      equals: 'Free now: 6, 8 shown',
    },
  ],
  operations: [{ kind: 'click', title: 'One more', selector: '#add-seat' }],
  stops: [
    {
      path: 'app/board/page.tsx',
      at: 'return <p id="full"',
      in: 'server',
      after: 0,
      see: ['free'],
    },
    {
      path: 'app/board/page.tsx',
      at: 'const free',
      in: 'server',
      after: 0,
      see: ['seats.length'],
    },
    {
      path: 'components/board.tsx',
      at: 'const more',
      in: 'browser',
      after: 0,
      see: ['shown'],
    },
    {
      path: 'components/board.tsx',
      at: 'setShown(next)',
      in: 'browser',
      after: 0,
      see: ['next'],
    },
    {
      path: 'components/board.tsx',
      at: 'setShown(more)',
      in: 'browser',
      after: 1,
      see: ['more'],
    },
  ],
  pauses: 3,
  sees: [6, 7, 8],
  misses: 2,
  outcome: 'partial',
}
