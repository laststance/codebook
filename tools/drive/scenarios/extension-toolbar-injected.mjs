/** A stop in a script that only the worker brings into the page, which no manifest entry lists: the start is refused and no Chrome opens. */
export default {
  profile: 'chrome-extension',
  name: 'Page marker and a stop in what it brings into the page',
  extensionRoot: 'extension',
  surface: { kind: 'content-script' },
  clicks: [{ title: 'Press the button of Page marker', kind: 'toolbar' }],
  stops: [
    {
      path: 'mark.js',
      at: 'document.body.prepend(mark)',
      context: 'content-script',
      afterClick: 1,
    },
  ],
  observe: { kind: 'text', selector: '#mark' },
  refused:
    'The manifest declares no content script that matches a local loopback page',
  application: 'page-marker',
}
