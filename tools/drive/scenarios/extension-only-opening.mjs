import { linkSaver } from './shared/linkSaver.mjs'

/** A question about the opening alone: no action is declared, and the run reads by itself what the opening left. */
export default {
  ...linkSaver,
  name: 'Link saver opening alone',
  clicks: [],
  stops: [
    { path: 'popup.js', at: 'const openedAt', context: 'page', afterClick: 0 },
    {
      path: 'popup.js',
      at: 'state.textContent = isSaved',
      context: 'page',
      afterClick: 0,
    },
  ],
  pauses: [
    { stop: 1, after: 0, sent: [] },
    { stop: 2, after: 0, sent: ['surface GET 127.0.0.1:4230/links answered'] },
  ],
  sent: [[0, 'surface GET 127.0.0.1:4230/links answered']],
  after: 'Not saved yet',
  application: 'link-saver',
}
