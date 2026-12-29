// A plain link loads the second document of a Vite application in the middle of the path.
export default {
  application: 'two-documents',
  name: 'A plain link loads the second document',
  adapter: 'vite-dev',
  entryPath: '/',
  before: [{ kind: 'visible', selector: '#to-pay' }],
  afterAll: [{ kind: 'text', selector: '#state', equals: 'Paid 750' }],
  operations: [
    { kind: 'click', title: 'Pay', selector: '#to-pay' },
    {
      kind: 'click',
      title: 'Confirm',
      selector: '#confirm',
      page: '/pay.html',
    },
  ],
  stops: [
    {
      path: 'src/pay.ts',
      at: 'const state =',
      in: 'browser',
      after: 2,
      see: ['paid', 'total'],
    },
  ],
}
