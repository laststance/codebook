// The entry page is answered after 25 s: the run says what it waits for, and the wait costs it nothing.
export default {
  application: 'several-pages',
  name: 'An entry page that takes its time',
  entryPath: '/slow',
  before: [{ kind: 'visible', selector: '#more' }],
  afterAll: [{ kind: 'text', selector: '#more', equals: 'One more (2)' }],
  operations: [{ kind: 'click', title: 'One more', selector: '#more' }],
  stops: [
    {
      path: 'components/order-form.tsx',
      at: 'setCount(next)',
      in: 'browser',
      after: 1,
      see: ['next'],
    },
  ],
  sees: [2],
  tells: 'has not answered /slow yet',
}
