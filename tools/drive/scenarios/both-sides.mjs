// One line that the server and the page both run, with a stop for each side, on a path over several pages: refused before anything starts.
export default {
  application: 'several-pages',
  name: 'The form is drawn on both sides',
  entryPath: '/sign-in',
  before: [{ kind: 'visible', selector: '#name' }],
  afterAll: [{ kind: 'visible', selector: '#more' }],
  operations: [
    { kind: 'text', title: 'Type the name', selector: '#name', text: 'Aiko' },
    { kind: 'click', title: 'Sign in', selector: '#sign-in' },
    {
      kind: 'click',
      title: 'Load the form',
      selector: '#load-new',
      page: '/orders',
    },
  ],
  stops: ['server', 'browser'].map((side) => ({
    path: 'components/order-form.tsx',
    at: 'const [count',
    in: side,
    after: 3,
    page: '/orders/new',
    see: ['START_COUNT'],
  })),
  pauses: 0,
  endsWith: 'One place takes one stop for each operation.',
}
