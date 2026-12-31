// The learner reads the server's stop for a while (HOLD_MS=20000) while the page, whose large scripts come meanwhile, has a stop of its own.
export default {
  application: 'streamed-list',
  name: 'The list comes after the rest of the page',
  entryPath: '/',
  before: [{ kind: 'visible', selector: '#to-orders' }],
  afterAll: [{ kind: 'visible', selector: '#list' }],
  operations: [
    { kind: 'click', title: 'Open the orders', selector: '#to-orders' },
  ],
  stops: [
    {
      path: 'app/orders/page.tsx',
      at: 'return <p id="list">',
      in: 'server',
      after: 1,
      page: '/orders',
      see: ['titles.length'],
    },
    {
      path: 'components/sizes.tsx',
      at: 'return <p',
      in: 'browser',
      after: 1,
      page: '/orders',
      see: ['first'],
    },
  ],
}
