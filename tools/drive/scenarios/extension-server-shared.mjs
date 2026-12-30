import { rm } from 'node:fs/promises'

import { isServerThere, linkSaverWithServer } from './shared/linkSaver.mjs'

await rm('saved-links.json', { force: true })

/** A file that the popup and the server both load. Each side pauses at its own stop there, and runs over the other side's. */
export default {
  ...linkSaverWithServer,
  name: 'Link saver, a file of both sides',
  stops: [
    {
      path: 'extension/names.js',
      at: 'const name = tab',
      context: 'api-server',
      afterClick: 1,
    },
    { path: 'names.js', at: 'return name', context: 'page', afterClick: 1 },
  ],
  pauses: [
    {
      stop: 1,
      after: 1,
      sent: ['service-worker POST 127.0.0.1:4230/links unanswered'],
      serves: 'service-worker POST /links',
    },
  ],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  missed: [{ stop: 2, reason: 'ran-before-its-operation' }],
  after: 'Saved as number 1',
  isLeftAsWritten: async () => !(await isServerThere()),
  application: 'link-saver',
}
