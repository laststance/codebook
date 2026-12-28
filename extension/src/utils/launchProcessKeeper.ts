import {
  VITE_LAUNCHER_FACTS_TIMEOUT_MS,
  VITE_LAUNCHER_MESSAGES,
} from '../constants'
import type {
  DevelopmentApp,
  DevelopmentServerStart,
} from '../developmentServerAdapter'
import type {
  ProcessKeeperOptions,
  ProcessKeeperReport,
} from '../viteLauncherProtocol'

import { buildDevelopmentServerEnvironment } from './developmentServerEnvironment'
import { launchDevelopmentServer } from './launchDevelopmentServer'

/** Tells the keeper's one report from any other message. */
const isKeeping = (message: unknown): message is ProcessKeeperReport =>
  typeof message === 'object' &&
  message !== null &&
  'type' in message &&
  message.type === VITE_LAUNCHER_MESSAGES.keeping

/**
 * Starts the process that ends PHP's web server when the editor is killed, for a run that starts no Vite.
 *
 * Why it exists: a web server lives on when its editor is gone, and only a process of the run that loses its channel to the editor notices. Beside a Vite its launcher does it; without one the same program is started for this alone, and runs nothing of the project.
 * Called by the adapter of a Laravel page ({@link createLaravelAdapter}).
 * @param request - The start: the run's Node, its folder, journal and signal.
 * @param launcherPath - The compiled launcher module.
 * @returns The process, handed to the run before; it hears from now on which group it keeps ({@link laravelViteHandleOf}).
 * @throws When the process ends or does not answer in time.
 * @example const app = await launchProcessKeeper(request, join(__dirname, 'viteLauncher.js'))
 */
export async function launchProcessKeeper(
  request: DevelopmentServerStart,
  launcherPath: string,
): Promise<DevelopmentApp> {
  const { workspace, node, record, onApp, signal } = request
  const app = launchDevelopmentServer(workspace, node, record, false, 0, {
    arguments: [
      launcherPath,
      JSON.stringify({
        keepsGroupOnly: true,
      } satisfies ProcessKeeperOptions),
    ],
    environment: buildDevelopmentServerEnvironment(),
    ipc: true,
    acceptMessage: isKeeping,
    name: "Codebook's process keeper",
  })
  onApp(app)
  await app.nextMessage(VITE_LAUNCHER_FACTS_TIMEOUT_MS, signal)
  return app
}
