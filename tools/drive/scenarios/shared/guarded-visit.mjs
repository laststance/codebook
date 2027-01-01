/**
 * The first page of a run passes the project's proxy as well: a line that runs once as its file is loaded, in the request Codebook makes
 * itself, then the visit of the page with a visitor nobody knows, and after the sign-in the page that the action leads to. The pauses of the
 * proxy for Codebook's own request go on. With TURBOPACK=1 alone: a run on webpack refuses a stop in the proxy at the first page.
 */
export const guardedEntry = (guard) => ({
  name: `Who may see the sign-in (${guard})`,
  entryPath: '/sign-in',
  before: [{ kind: 'visible', selector: '#sign-in' }],
  afterAll: [{ kind: 'text', selector: 'h1', equals: 'Orders' }],
  operations: [{ kind: 'click', title: 'Sign in', selector: '#sign-in' }],
  stops: [
    {
      path: 'lib/session.ts',
      at: 'const SHORTEST',
      in: 'server',
      runsIn: 'proxy',
      after: 0,
      see: ['LENGTHS.length'],
    },
    {
      path: 'lib/session.ts',
      at: 'return isKnown',
      in: 'server',
      runsIn: 'proxy',
      after: 0,
      see: ['isKnown'],
    },
    {
      path: guard,
      at: 'if (known)',
      in: 'server',
      runsIn: 'proxy',
      after: 0,
      see: ['known'],
    },
    {
      path: guard,
      at: 'if (known)',
      in: 'server',
      after: 1,
      page: '/orders',
      see: ['known'],
    },
  ],
  sees: [2, false, false, true],
})

/**
 * The path of a visitor whom the project's proxy sends to the sign-in page: by an opened address, by a followed link, and in after the
 * sign-in, whose action leads to the page without a request of the browser. Used by the guarded-*.mjs scenarios.
 * The third pause at `const known` has to read [masked]: only Next's server holds the new cookie then.
 */
export const guardedVisit = (guard) => ({
  name: `Who may see the orders (${guard})`,
  entryPath: '/',
  before: [{ kind: 'visible', selector: '#to-orders' }],
  afterAll: [{ kind: 'text', selector: 'h1', equals: 'Orders' }],
  operations: [
    { kind: 'open', title: 'Open the orders', path: '/orders' },
    { kind: 'open', title: 'Go home', path: '/' },
    {
      kind: 'click',
      title: 'Follow the link',
      selector: '#to-orders',
      page: '/',
    },
    {
      kind: 'click',
      title: 'Sign in',
      selector: '#sign-in',
      page: '/sign-in',
    },
    { kind: 'open', title: 'Load the orders again', path: '/orders' },
  ],
  stops: [
    {
      path: guard,
      at: 'const known',
      in: 'server',
      after: 1,
      page: '/orders',
      see: ['visitor'],
    },
    {
      path: 'lib/session.ts',
      at: 'return isKnown',
      in: 'server',
      runsIn: 'proxy',
      after: 1,
      page: '/orders',
      see: ['isKnown'],
    },
    {
      path: guard,
      at: 'const target',
      in: 'server',
      after: 1,
      page: '/orders',
      see: ['known'],
    },
    {
      path: guard,
      at: 'const known',
      in: 'server',
      after: 3,
      page: '/orders',
      see: ['visitor'],
    },
    {
      path: guard,
      at: 'const known',
      in: 'server',
      after: 4,
      page: '/orders',
      see: ['visitor'],
    },
    {
      path: guard,
      at: 'if (known)',
      in: 'server',
      after: 5,
      page: '/orders',
      see: ['known', 'visitor'],
    },
  ],
})
