// Next 16 keeps the page before in the document, hidden (Cache Components): its button and its text match the same selectors.
export default {
  application: 'kept-pages',
  name: 'The page before stays hidden',
  entryPath: '/',
  before: [{ kind: 'visible', selector: 'button[type=submit]' }],
  afterAll: [{ kind: 'text', selector: 'p.note', equals: 'Sent' }],
  operations: [
    { kind: 'click', title: 'Next', selector: 'button[type=submit]' },
    {
      kind: 'click',
      title: 'Send',
      selector: 'button[type=submit]',
      page: '/second',
    },
  ],
  stops: [
    {
      path: 'components/second-form.tsx',
      at: 'setNote(sent)',
      in: 'browser',
      after: 2,
      page: '/second',
      see: ['sent'],
    },
  ],
}
