/** A script in the page that connects to the service worker again each time that one ends: the page itself is what the learner looks at. */
export default {
  profile: 'chrome-extension',
  name: 'Page reader in the page',
  extensionRoot: 'extension',
  surface: { kind: 'content-script', pagePath: 'pages/article.html' },
  clicks: [{ title: 'Load the page again', kind: 'reload' }],
  stops: [
    {
      path: 'content.js',
      at: 'line.onDisconnect.addListener(connect)',
      context: 'content-script',
    },
    {
      path: 'worker.js',
      at: 'const tabId = line.sender.tab.id',
      context: 'service-worker',
    },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 1 },
  ],
  observe: { kind: 'text', selector: 'h1' },
  extra: { acknowledgedPermissions: ['http://127.0.0.1/*'] },
  after: 'How bread rises',
  application: 'page-reader',
}
