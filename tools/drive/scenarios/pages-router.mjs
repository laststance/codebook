// From the App Router's list into the Pages Router and back: the made-up application's old pages stand behind the same door.
export default {
  application: 'several-pages',
  // Also under TURBOPACK=1, as long as the Pages Router stands in the table of forms.
  bundler: 'webpack',
  name: 'From the home page to one old order',
  entryPath: '/',
  extra: {},
  before: [{ kind: 'visible', selector: '#to-orders' }],
  afterAll: [{ kind: 'text', selector: '#toggle', equals: 'Close' }],
  operations: [
    { kind: 'click', title: 'Orders', selector: '#to-orders' },
    {
      kind: 'text',
      title: 'Type the name',
      selector: '#name',
      text: 'Aiko',
      page: '/sign-in',
    },
    { kind: 'click', title: 'Sign in', selector: '#sign-in' },
    {
      kind: 'click',
      title: 'Old list',
      selector: '#to-legacy',
      page: '/orders',
    },
    { kind: 'click', title: 'Order two', selector: '#to-two', page: '/legacy' },
    { kind: 'click', title: 'Open', selector: '#toggle', page: '/legacy/[id]' },
  ],
  stops: [
    {
      path: 'pages/legacy/index.tsx',
      at: 'return { props',
      in: 'server',
      after: 4,
      page: '/legacy',
      see: ['orders.length'],
    },
    {
      path: 'pages/legacy/[id].tsx',
      at: 'return { props',
      in: 'server',
      after: 5,
      page: '/legacy/2',
      see: ['wanted'],
    },
    {
      path: 'pages/legacy/[id].tsx',
      at: 'const [isOpen',
      in: 'browser',
      after: 5,
      page: '/legacy/[id]',
      see: ['wanted'],
    },
    {
      path: 'pages/legacy/[id].tsx',
      at: 'setOpen(next)',
      in: 'browser',
      after: 6,
      page: '/legacy/[id]',
      see: ['next'],
    },
  ],
}
