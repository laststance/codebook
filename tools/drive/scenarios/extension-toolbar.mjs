/** The button of an extension without a popup, pressed over its own page: the service worker gets that very tab, stores a mark for it, and the page shows it. */
export default {
  profile: 'chrome-extension',
  name: 'Tab marker and its button',
  extensionRoot: 'extension',
  surface: { kind: 'page', path: 'marks.html' },
  clicks: [{ title: 'Press the button of Tab marker', kind: 'toolbar' }],
  stops: [
    {
      path: 'worker.js',
      at: 'const mark = {',
      context: 'service-worker',
      afterClick: 1,
    },
    {
      path: 'marks.js',
      at: 'const here = await',
      context: 'page',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 1 },
  ],
  sent: [],
  operations: [
    {
      kind: 'toolbar',
      title: 'Press the button of Tab marker',
      outcome: 'done',
      stops: [1, 2],
    },
  ],
  observe: { kind: 'text', selector: '#state' },
  before: 'No tab is marked yet',
  after: 'This tab has mark 1',
  application: 'tab-marker',
}
