/** The popup that the extension sets itself for a page, whose script connects to the service worker again each time that one ends. */
export default {
  profile: 'chrome-extension',
  name: 'Page reader over a page it can read',
  extensionRoot: 'extension',
  surface: { kind: 'popup', path: 'reader.html' },
  clicks: [],
  stops: [
    {
      path: 'worker.js',
      at: 'const tabId = line.sender.tab.id',
      context: 'service-worker',
      afterClick: 0,
    },
    {
      path: 'reader.js',
      at: 'heading.textContent =',
      context: 'page',
      afterClick: 0,
    },
  ],
  pauses: [
    { stop: 1, after: 0, sent: [] },
    { stop: 2, after: 0, sent: [] },
  ],
  sent: [],
  observe: { kind: 'text', selector: '#title' },
  extra: {
    acknowledgedPermissions: ['http://127.0.0.1/*'],
    tab: { pagePath: 'pages/article.html' },
  },
  after: 'Reading: How bread rises',
  application: 'page-reader',
}
