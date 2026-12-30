import { linkSaver } from './shared/linkSaver.mjs'

/** A stop that names the opening although its line runs at the click: the run goes on and says why the stop was not reached. */
export default {
  ...linkSaver,
  name: 'Link saver with a stop at the wrong operation',
  stops: [
    {
      path: 'popup.js',
      at: 'state.textContent = isSaved',
      context: 'page',
      afterClick: 0,
    },
    { path: 'popup.js', at: 'const link = {', context: 'page', afterClick: 0 },
    {
      path: 'worker.js',
      at: 'const reply = await response.json()',
      context: 'service-worker',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 0, sent: ['surface GET 127.0.0.1:4230/links answered'] },
    {
      stop: 3,
      after: 1,
      sent: ['service-worker POST 127.0.0.1:4230/links answered'],
    },
  ],
  missed: [{ stop: 2, reason: 'ran-after-its-operation' }],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  after: 'Saved as number 1',
  application: 'link-saver',
}
