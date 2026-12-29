import { linkSaver } from './shared/linkSaver.mjs'

/** The popup over a page of the repository: it asks which tab it is on and names that page. */
export default {
  ...linkSaver,
  name: 'Link saver over a page',
  stops: [
    {
      path: 'popup.js',
      at: 'const answer = await fetch(',
      context: 'page',
      afterClick: 0,
    },
  ],
  pauses: [{ stop: 1, after: 0, sent: [] }],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  observe: { kind: 'text', selector: '#title' },
  extra: { ...linkSaver.extra, tab: { pagePath: 'pages/article.html' } },
  after: 'How bread rises',
  application: 'link-saver',
}
