import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { createLaravelServer } from '../../createLaravelServer'
import { createPhpRunSecrets } from '../../createPhpRunSecrets'
import type {
  DevelopmentApp,
  DevelopmentServerAdapter,
  DevelopmentServerStart,
} from '../../developmentServerAdapter'
import { createLaravelAdapter } from '../../laravelDevAdapter'
import type { LaravelScripts, LaravelServer } from '../../laravelRunTypes'
import { buildPhpEnvironment } from '../../utils/buildPhpEnvironment'
import { laravelViteHandleOf } from '../../utils/laravelViteHandle'
import { planLaravelRun } from '../../utils/planLaravelRun'
import { readPhpCodeLines } from '../../utils/readPhpCodeLines'
import { resolveLaravelPackage } from '../../utils/resolveLaravelPackage'

import { LARAVEL_PROJECT } from './laravelProject'

/** A web root whose pages say where PHP thinks they are, fail, end PHP, or take their time. */
const INDEX = `<?php
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
if ($path === '/boom') {
    http_response_code(500);
    echo json_encode(['message' => 'no such table: orders', 'exception' => 'PDOException']);
    return;
}
if ($path === '/slow') {
    file_put_contents(__DIR__.'/../storage/slow', 'began');
    sleep(4);
    file_put_contents(__DIR__.'/../storage/slow', 'done');
}
file_put_contents('php://stderr', 'asked for '.$path."\\n");
echo getenv('APP_URL'), ' ', getenv('PHP_CLI_SERVER_WORKERS'), ' ', getenv('XDEBUG_MODE');
`

/** Writes a small Laravel application into the folder of a stand-in Vite. */
export async function writeLaravelApplication(root: string): Promise<void> {
  const files = {
    ...LARAVEL_PROJECT,
    'public/index.php': INDEX,
    'storage/.gitkeep': '',
  }
  for (const [name, text] of Object.entries(files)) {
    // The stand-in Vite that starts is installed already.
    if (name.startsWith('node_modules/')) continue
    await mkdir(dirname(join(root, name)), { recursive: true })
    await writeFile(join(root, name), text)
  }
}

/** What a run hands to the adapter for an application in this folder. @example await laravelStartRequest(root, context.signal, (given) => (app = given)) */
export const laravelStartRequest = async (
  root: string,
  signal: AbortSignal,
  onApp: (app: DevelopmentApp) => void,
): Promise<DevelopmentServerStart> => ({
  workspace: root,
  vitePackage: await resolveLaravelPackage(root, undefined),
  node: process.execPath,
  record: () => undefined,
  inspectServer: false,
  signal,
  alive: (): void => signal.throwIfAborted(),
  assertPortFree: async () => undefined,
  onDeclaredPort: () => undefined,
  onApp,
  onStep: () => undefined,
})

/**
 * Starts what stands beside PHP as a run or a saved session's setup does: the application's Vite, or the process that ends PHP when the editor is gone.
 * @param root - The application's folder.
 * @param signal - Ends the start.
 * @param onApp - Gets the process the moment it exists, as the run's cleanup does.
 * @param scripts - Where the page's scripts come from; a Vite unless the test says otherwise.
 * @example const { app, port, page } = await startLaravelVite(root, context.signal, (given) => (app = given))
 */
export async function startLaravelVite(
  root: string,
  signal: AbortSignal,
  onApp: (app: DevelopmentApp) => void,
  scripts: LaravelScripts = { from: 'dev-server', publicStopFiles: [] },
): ReturnType<DevelopmentServerAdapter['start']> {
  return createLaravelAdapter(() => scripts).start(
    await laravelStartRequest(root, signal, onApp),
  )
}

/**
 * Starts both servers of a page as a run does: the plan, the adapter's Vite where the pages use one, and this machine's PHP beside it.
 * @param root - The application's folder.
 * @param signal - Ends the start.
 * @param onApp - Gets Vite the moment it exists, as the run's cleanup does.
 */
export async function startBothServers(
  root: string,
  signal: AbortSignal,
  onApp: (app: DevelopmentApp) => void,
): Promise<{ server: LaravelServer; app: DevelopmentApp; vitePort: number }> {
  const secrets = createPhpRunSecrets()
  const plan = await planLaravelRun({
    workspace: root,
    package: await resolveLaravelPackage(root, undefined),
    environment: buildPhpEnvironment(),
    secrets,
    readCodeLines: readPhpCodeLines,
    node: process.execPath,
    signal,
  })
  const { app, port, page } = await startLaravelVite(
    root,
    signal,
    onApp,
    plan.scripts,
  )
  const server = createLaravelServer({
    runId: 'laravel-real-run',
    plan,
    origin: page!.origin,
    secrets,
    vite: laravelViteHandleOf(app),
    events: {
      isOfPage: () => false,
      judgeHit: async () => ({ action: 'pass', reason: 'unknown-request' }),
      onHitDropped: () => undefined,
      onSecrets: () => undefined,
      onPause: () => undefined,
      onOutput: () => undefined,
      onForeignMove: () => undefined,
    },
    citedSources: [],
  })
  await server.start(signal)
  return { server, app, vitePort: port }
}
