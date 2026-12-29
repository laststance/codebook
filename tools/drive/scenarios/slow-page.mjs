// A page the server answers after 25 s, as a large application's first compile of a page takes.
export default {
  application: 'several-pages',
  name: 'A page that takes its time',
  entryPath: '/',
  before: [{ kind: 'visible', selector: '#to-orders' }],
  afterAll: [{ kind: 'text', selector: '#more', equals: 'One more (2)' }],
  operations: [
    { kind: 'click', title: 'Slow page', selector: '#to-slow' },
    { kind: 'click', title: 'One more', selector: '#more', page: '/slow' },
  ],
  stops: [
    {
      path: 'components/order-form.tsx',
      at: 'const [count',
      more: 4,
      in: 'browser',
      after: 1,
      page: '/slow',
      see: ['START_COUNT'],
    },
    {
      path: 'components/order-form.tsx',
      at: 'setCount(next)',
      in: 'browser',
      after: 2,
      page: '/slow',
      see: ['next'],
    },
  ],
}
