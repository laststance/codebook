import { spawn } from 'node:child_process'

/**
 * The made-up extension that saves links, with its server, which the drive starts by itself.
 * @example export default { ...linkSaver, name: 'Opening', stops: [...], pauses: [...] }
 */
export const linkSaver = {
  profile: 'chrome-extension',
  extensionRoot: 'extension',
  surface: { kind: 'popup' },
  clicks: [{ title: 'Save the page', selector: '#save' }],
  observe: { kind: 'text', selector: '#state' },
  extra: { acknowledgedPermissions: ['http://127.0.0.1:4230/*'] },
  serve: async () => {
    const isAnswering = () =>
      fetch('http://127.0.0.1:4230/links?title=x').then(
        () => true,
        () => false,
      )
    if (await isAnswering()) throw new Error('Port 4230 is taken')
    const server = spawn('node', ['server/server.js'], { stdio: 'ignore' })
    // A drive that fails or is ended from outside leaves no server behind.
    process.on('exit', () => server.kill())
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.on(signal, () => process.exit(1))
    for (let look = 0; look < 50; look++) {
      if (await isAnswering()) return () => server.kill()
      await new Promise((go) => setTimeout(go, 100))
    }
    server.kill()
    throw new Error('The server of the link saver did not start')
  },
}

/** The same extension in a run that starts its server by itself. */
export const linkSaverWithServer = {
  ...linkSaver,
  serve: undefined,
  extra: {
    ...linkSaver.extra,
    apiServer: { packageRoot: '.', entry: 'server/server.js', port: 4230 },
  },
}

/** Whether anything listens where the server of the link saver would. */
export const isServerThere = () =>
  fetch('http://127.0.0.1:4230/links?title=x').then(
    () => true,
    () => false,
  )
