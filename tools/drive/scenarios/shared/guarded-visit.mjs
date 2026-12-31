/**
 * The path of a visitor whom the project's proxy sends to the sign-in page: by an opened address, by a followed link, and in after the
 * sign-in, whose action leads to the page without a request of the browser. Used by the guarded-*.mjs scenarios.
 * The third pause at `const known` has to read [masked]: only Next's server holds the new cookie then.
 */
export const guardedVisit = (guard) => ({
  // Also under TURBOPACK=1, as long as the proxy and middleware stand in the table of forms.
  bundler: 'webpack',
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
