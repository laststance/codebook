// What runs while the first page appears: code that runs once as the server loads its file (in the request Codebook makes itself), the
// page and its metadata, a file of the page as it is loaded, the first drawing of a component and its effect, and a part of the page
// that the server sends once the effect has run. The server runs that part for Codebook's own request too, which was given up long
// before: a run that takes it for the page reads `nothing` where the page's reads `document`. The press comes after all of them.
// With TURBOPACK=1: a run on webpack passes the first run of a file in an application with a Pages folder, and takes the server's stops
// before the page's.
export default {
  application: 'several-pages',
  name: 'What happens while the board appears',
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
      path: 'lib/seats.ts',
      at: 'const NUMBERED',
      more: 2,
      in: 'server',
      after: 0,
      see: ['TABLES.length'],
    },
    {
      path: 'app/board/page.tsx',
      at: 'const title',
      in: 'server',
      after: 0,
      see: ['seats.length'],
    },
    {
      path: 'app/board/page.tsx',
      at: 'const free',
      in: 'server',
      after: 0,
      see: ['seats.length'],
    },
    {
      path: 'app/board/page.tsx',
      at: "const seats = seatsOf('door')",
      in: 'server',
      after: 0,
      see: ['asked'],
    },
    {
      path: 'components/board.tsx',
      at: 'const GREETING',
      in: 'browser',
      after: 0,
      see: ['WORDS.length'],
    },
    {
      path: 'components/board.tsx',
      at: 'const label',
      in: 'browser',
      after: 0,
      see: ['free'],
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
  // In the order in which they ran: the page and its metadata read the same, and the late part comes behind the component.
  sees: [3, 6, 6, 2, 6, 7, 'document', 8],
}
