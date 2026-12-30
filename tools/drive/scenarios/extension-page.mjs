import { linkSaver } from './shared/linkSaver.mjs'

/** A page of the extension that the learner opens: its first statement, and what the stored values make it draw. */
export default {
  ...linkSaver,
  name: 'Link saver list',
  surface: { kind: 'page', path: 'list.html' },
  clicks: [{ title: 'Look at the list', selector: '#list' }],
  stops: [
    { path: 'list.js', at: 'const loadedAt', context: 'page', afterClick: 0 },
    {
      path: 'list.js',
      at: 'document.body.dataset.loadedAt',
      context: 'page',
      afterClick: 0,
    },
  ],
  observe: { kind: 'text', selector: '#list' },
  pauses: [
    { stop: 1, after: 0, sent: [] },
    { stop: 2, after: 0, sent: [] },
  ],
  sent: [],
  application: 'link-saver',
}
