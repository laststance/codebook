import { startBothServers } from './laravelRealRun'

/** A process that stands for an editor window: it starts the servers of a page and lives until somebody kills it. The test that starts it names the application's folder. */
async function run(): Promise<void> {
  const { server, app, vitePort } = await startBothServers(
    process.argv[2] ?? '',
    new AbortController().signal,
    () => undefined,
  )
  process.send?.({ origin: server.origin, vitePort, viteProcess: app.pid })
  setInterval(() => undefined, 1_000)
}

void run()
