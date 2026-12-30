import { rm } from 'node:fs/promises'

import { isServerThere, linkSaverWithServer } from './shared/linkSaver.mjs'

await rm('saved-links.json', { force: true })

/** One press, from the popup over the service worker to the server's route and back. The server is asked at the opening too, by a request that no stop belongs to. */
export default {
  ...linkSaverWithServer,
  name: 'Link saver with its server',
  stops: [
    { path: 'popup.js', at: 'const link = {', context: 'page', afterClick: 1 },
    {
      path: 'worker.js',
      at: "const response = await fetch('http",
      context: 'service-worker',
      afterClick: 1,
    },
    {
      path: 'server/server.js',
      at: 'links.push(',
      context: 'api-server',
      afterClick: 1,
    },
    {
      path: 'worker.js',
      at: 'return reply',
      context: 'service-worker',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 1, sent: [] },
    { stop: 2, after: 1, sent: [] },
    {
      stop: 3,
      after: 1,
      sent: ['service-worker POST 127.0.0.1:4230/links unanswered'],
      serves: 'service-worker POST /links',
    },
    {
      stop: 4,
      after: 1,
      sent: ['service-worker POST 127.0.0.1:4230/links answered'],
    },
  ],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  after: 'Saved as number 1',
  isLeftAsWritten: async () => !(await isServerThere()),
  application: 'link-saver',
}
