import { linkSaver } from './shared/linkSaver.mjs'

/** The opening of an extension that a bundler builds: the first statements stand in TypeScript sources, which the debugger finds through source maps. */
export default {
  ...linkSaver,
  name: 'Link saver built',
  adapter: 'project-build',
  extensionRoot: '.',
  stops: [
    {
      path: 'src/worker.ts',
      at: 'const startedAt',
      context: 'service-worker',
      afterClick: 0,
    },
    {
      path: 'src/popup.ts',
      at: 'const openedAt',
      context: 'page',
      afterClick: 0,
    },
    {
      path: 'src/worker.ts',
      at: 'const response = await',
      context: 'service-worker',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 0, sent: [] },
    { stop: 2, after: 0, sent: [] },
    { stop: 3, after: 1, sent: [] },
  ],
  sent: [
    [0, 'surface GET 127.0.0.1:4230/links answered'],
    [1, 'service-worker POST 127.0.0.1:4230/links answered'],
  ],
  after: 'Saved as number 1',
  extra: { ...linkSaver.extra, build: { folder: 'dist', script: 'build' } },
  application: 'link-saver-built',
}
