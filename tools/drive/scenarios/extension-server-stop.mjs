import { access, rm } from 'node:fs/promises'

import { isServerThere, linkSaverWithServer } from './shared/linkSaver.mjs'

await rm('saved-links.json', { force: true })

/** Stop while the route stands before it saves: it never runs on, and the server is gone. */
export default {
  ...linkSaverWithServer,
  name: 'Link saver, stopped at the route',
  stops: [
    {
      path: 'server/server.js',
      at: 'links.push(',
      context: 'api-server',
      afterClick: 1,
    },
  ],
  stopAt: 1,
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
    [1, 'service-worker POST 127.0.0.1:4230/links failed'],
  ],
  isLeftAsWritten: async () => {
    // A route that ran on would have written its file by now.
    await new Promise((go) => setTimeout(go, 2_000))
    const isSaved = await access('saved-links.json').then(
      () => true,
      () => false,
    )
    return !isSaved && !(await isServerThere())
  },
  application: 'link-saver',
}
