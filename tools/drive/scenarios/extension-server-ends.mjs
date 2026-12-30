import { isServerThere, linkSaverWithServer } from './shared/linkSaver.mjs'

/** The server ends while the extension waits for its answer: the run goes on and says so. */
export default {
  ...linkSaverWithServer,
  name: 'Link saver, whose server ends',
  clicks: [{ title: 'End the server', selector: '#quit' }],
  stops: [
    {
      path: 'server/server.js',
      at: "if (pathname === '/quit')",
      context: 'api-server',
      afterClick: 1,
    },
    {
      path: 'server/server.js',
      at: 'links.push(',
      context: 'api-server',
      afterClick: 1,
    },
  ],
  pauses: [
    {
      stop: 1,
      after: 1,
      sent: ['surface GET 127.0.0.1:4230/quit unanswered'],
      serves: 'surface GET /quit',
    },
  ],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'surface GET 127.0.0.1:4230/quit failed'],
  ],
  missed: [{ stop: 2, reason: 'server-ended' }],
  after: 'The server is gone',
  isLeftAsWritten: async () => !(await isServerThere()),
  application: 'link-saver',
}
