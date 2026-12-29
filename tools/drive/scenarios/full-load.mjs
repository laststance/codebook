// A plain link loads the next page anew: Next draws the form on the server first.
export default {
  application: 'several-pages',
  name: 'The form behind a plain link',
  entryPath: '/sign-in',
  before: [{ kind: 'visible', selector: '#name' }],
  afterAll: [{ kind: 'text', selector: '#more', equals: 'One more (2)' }],
  operations: [
    { kind: 'text', title: 'Type the name', selector: '#name', text: 'Aiko' },
    { kind: 'click', title: 'Sign in', selector: '#sign-in' },
    {
      kind: 'click',
      title: 'Load the form',
      selector: '#load-new',
      page: '/orders',
    },
    {
      kind: 'click',
      title: 'One more',
      selector: '#more',
      page: '/orders/new',
    },
  ],
  stops: [
    {
      path: 'components/order-form.tsx',
      at: 'const [count',
      in: 'browser',
      after: 3,
      page: '/orders/new',
      see: ['START_COUNT'],
    },
    {
      path: 'components/order-form.tsx',
      at: 'const next',
      in: 'browser',
      after: 4,
      page: '/orders/new',
      see: ['count'],
    },
  ],
}
