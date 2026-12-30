import { linkSaver } from './shared/linkSaver.mjs'

/** A press in the popup, answered by the service worker: what an extension run could show before it could stop at the opening. */
export default {
  ...linkSaver,
  name: 'Link saver press',
  stops: [
    { path: 'popup.js', at: 'const link = {', context: 'page' },
    { path: 'worker.js', at: 'const reply = await', context: 'service-worker' },
  ],
  pauses: [
    { stop: 1, after: 1, sent: [] },
    {
      stop: 2,
      after: 1,
      sent: ['service-worker POST 127.0.0.1:4230/links answered'],
    },
  ],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  after: 'Saved as number 1',
  application: 'link-saver',
}
