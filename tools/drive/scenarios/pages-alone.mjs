/**
 * An application with the Pages Router alone: the load of its first page on the server and in the page, a page whose data comes after an
 * await in a helper, a note that an API route answers, and a page with getStaticProps, which runs for each visit in development.
 */
export default {
  application: 'pages-alone',
  name: 'From the harbours to a note and back',
  entryPath: '/',
  before: [{ kind: 'visible', selector: '#to-harbour' }],
  afterAll: [{ kind: 'text', selector: 'h1', equals: 'About' }],
  operations: [
    { kind: 'click', title: 'Ferry pier', selector: '#to-harbour' },
    {
      kind: 'click',
      title: 'Send the note',
      selector: '#send',
      page: '/harbours/[id]',
    },
    {
      kind: 'click',
      title: 'About',
      selector: '#to-about',
      page: '/harbours/[id]',
    },
  ],
  stops: [
    {
      path: 'pages/index.tsx',
      at: 'return { props',
      in: 'server',
      after: 0,
      see: ['harbours.length'],
    },
    {
      path: 'pages/index.tsx',
      at: 'const names',
      in: 'browser',
      after: 0,
      see: ['harbours.length'],
    },
    {
      path: 'lib/harbours.ts',
      at: 'return found',
      in: 'server',
      after: 1,
      page: '/harbours/3',
      see: ['found.name'],
    },
    {
      path: 'pages/harbours/[id].tsx',
      at: 'const title',
      in: 'browser',
      after: 1,
      page: '/harbours/[id]',
      see: ['harbour.depth'],
    },
    {
      path: 'pages/api/notes.ts',
      at: 'response.status',
      in: 'server',
      after: 2,
      see: ['note'],
    },
    {
      path: 'components/note-form.tsx',
      at: 'setNote(kept',
      in: 'browser',
      after: 2,
      page: '/harbours/[id]',
      see: ['kept.note'],
    },
    {
      path: 'pages/about.tsx',
      at: 'return { props',
      in: 'server',
      after: 3,
      page: '/about',
      see: ['deepest'],
    },
  ],
  sees: [
    2,
    2,
    'Ferry pier',
    9,
    'Ferry pier: fog until noon',
    'Ferry pier: fog until noon',
    9,
  ],
}
