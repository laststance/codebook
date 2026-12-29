// The visitor is not signed in: the door leads to the sign-in page instead of the list.
export default {
  application: 'several-pages',
  name: 'The list that never comes',
  pauses: 0,
  endsWith: 'The browser shows /sign-in.',
  entryPath: '/',
  before: [{ kind: 'visible', selector: '#to-orders' }],
  afterAll: [{ kind: 'visible', selector: '#total' }],
  operations: [
    { kind: 'click', title: 'Orders', selector: '#to-orders' },
    { kind: 'click', title: 'New order', selector: '#to-new', page: '/orders' },
  ],
  stops: [
    {
      path: 'app/orders/page.tsx',
      at: 'const orders',
      more: 4,
      in: 'server',
      after: 1,
      page: '/orders',
      see: ['total'],
    },
  ],
}
