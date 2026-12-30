/**
 * An extension whose popup alone is built, from a package of its own below the manifest, whose worker runs as it stands, and whose
 * server runs through ts-node and counts in a worker thread. The popup asks the server every second: the stop in what answers that is shown once and stops nothing
 * afterwards, and the run still comes to its result.
 */
export default {
  profile: 'chrome-extension',
  name: 'Note keeper',
  adapter: 'project-build',
  extensionRoot: 'popup',
  surface: { kind: 'popup' },
  clicks: [
    {
      title: 'Keep a note',
      selector: '#keep',
      inputs: [{ selector: '#note', text: 'Buy tea' }],
    },
  ],
  stops: [
    {
      path: 'server/src/notes.ts',
      at: 'const count = await',
      context: 'api-server',
      afterClick: 0,
    },
    { path: 'src/main.ts', at: 'const text =', context: 'page', afterClick: 1 },
    {
      path: 'server/src/notes.ts',
      at: 'notes.push(note)',
      context: 'api-server',
      afterClick: 1,
    },
    {
      path: '../worker.js',
      at: 'const last =',
      context: 'service-worker',
      afterClick: 1,
    },
  ],
  pauses: [
    { stop: 1, after: 0, serves: 'surface GET /notes' },
    { stop: 2, after: 1 },
    { stop: 3, after: 1, serves: 'surface POST /notes' },
    { stop: 4, after: 1 },
  ],
  observe: { kind: 'text', selector: '#state' },
  after: 'Kept as number 1',
  extra: {
    acknowledgedPermissions: ['http://127.0.0.1:4240/*'],
    build: { folder: '..', script: 'build' },
    apiServer: {
      packageRoot: 'server',
      entry: 'src/index.ts',
      loader: 'ts-node',
      port: 4240,
    },
  },
  application: 'note-keeper',
}
