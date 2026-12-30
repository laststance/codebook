import { linkSaver } from './shared/linkSaver.mjs'

/** What the popup and the service worker do before anybody presses anything: their first statements, and the popup's first effect behind an answer. */
export default {
  ...linkSaver,
  name: 'Link saver opening',
  stops: [
    {
      path: 'worker.js',
      at: 'const startedAt',
      context: 'service-worker',
      afterClick: 0,
    },
    { path: 'popup.js', at: 'const openedAt', context: 'page', afterClick: 0 },
    {
      path: 'popup.js',
      at: 'state.textContent = isSaved',
      context: 'page',
      afterClick: 0,
    },
    { path: 'popup.js', at: 'const link = {', context: 'page', afterClick: 1 },
  ],
  pauses: [
    { stop: 1, after: 0, sent: [] },
    { stop: 2, after: 0, sent: [] },
    {
      stop: 3,
      after: 0,
      sent: ['surface GET 127.0.0.1:4230/links answered'],
    },
    { stop: 4, after: 1, sent: [] },
  ],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  after: 'Saved as number 1',
  application: 'link-saver',
}
