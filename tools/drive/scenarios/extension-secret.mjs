import { rm } from 'node:fs/promises'

import { isServerThere, linkSaverWithServer } from './shared/linkSaver.mjs'

await rm('saved-links.json', { force: true })

/** A token that the learner types: run it with TYPE=<text>, then search the machine for that text with ~/qa/scripts/search-secrets.py. */
export default {
  ...linkSaverWithServer,
  name: 'Link saver with a typed token',
  extra: { ...linkSaverWithServer.extra, seed: { secrets: ['token'] } },
  stops: [
    {
      path: 'worker.js',
      at: "const response = await fetch('http",
      context: 'service-worker',
      afterClick: 1,
    },
    {
      path: 'server/server.js',
      at: 'const { pathname, searchParams }',
      context: 'api-server',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 1, sent: [] },
    {
      stop: 2,
      after: 1,
      sent: ['service-worker POST 127.0.0.1:4230/links unanswered'],
      serves: 'service-worker POST /links',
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
