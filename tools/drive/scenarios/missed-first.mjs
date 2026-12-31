// Three stops of one press, declared against the order in which they run: the first one never runs, and costs the others nothing.
export default {
  application: 'several-pages',
  name: 'A press whose first stop never runs',
  entryPath: '/sign-in',
  before: [{ kind: 'visible', selector: '#name' }],
  afterAll: [{ kind: 'text', selector: '#more', equals: 'One more (2)' }],
  operations: [
    { kind: 'text', title: 'Type the name', selector: '#name', text: 'Aiko' },
    { kind: 'click', title: 'Sign in', selector: '#sign-in' },
    {
      kind: 'click',
      title: 'Open the form',
      selector: '#to-new',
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
      path: 'app/orders/new/actions.ts',
      at: 'const order = addOrder',
      in: 'server',
      after: 4,
      page: '/orders/new',
      see: ['title'],
    },
    {
      path: 'components/order-form.tsx',
      at: 'return (',
      more: 1,
      in: 'browser',
      after: 4,
      page: '/orders/new',
      see: ['count'],
    },
    {
      path: 'components/order-form.tsx',
      at: 'setCount(next)',
      in: 'browser',
      after: 4,
      page: '/orders/new',
      see: ['next'],
    },
  ],
  pauses: 2,
  // In the order in which the code runs: the press computes 2, then the form is drawn with it.
  sees: [2, 2],
  misses: 1,
  outcome: 'partial',
}
