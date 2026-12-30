/** The button of an extension that has nothing else, neither a popup nor a page nor a content script: pressed over Codebook's own page, it may change that page. */
export default {
  profile: 'chrome-extension',
  name: 'Page marker and its button',
  extensionRoot: 'extension',
  surface: { kind: 'content-script' },
  clicks: [{ title: 'Press the button of Page marker', kind: 'toolbar' }],
  stops: [
    {
      path: 'worker.js',
      at: 'const target = {',
      context: 'service-worker',
      afterClick: 1,
    },
    {
      path: 'worker.js',
      at: 'await chrome.scripting.executeScript(',
      context: 'service-worker',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 1 },
    { stop: 2, after: 1 },
  ],
  operations: [
    {
      kind: 'toolbar',
      title: 'Press the button of Page marker',
      outcome: 'done',
      stops: [1, 2],
    },
  ],
  observe: { kind: 'text', selector: '#mark' },
  after: 'This page is marked',
  application: 'page-marker',
}
