import { VITE_LAUNCHER_MESSAGES } from '../constants'
import type { DevelopmentApp } from '../developmentServerAdapter'
import type { NotedProcess } from '../phpRunFolder'
import type { ViteLauncherCommand } from '../viteLauncherProtocol'

/** The run's launcher as the server of PHP needs it. */
export type LaravelViteHandle = {
  /**
   * Names PHP's process group to the launcher, which ends it when the editor is killed.
   * @throws When the launcher cannot be told, or the process has no start by which it could be known again.
   */
  keepGroup(leader: NotedProcess): Promise<void>
  /** PHP is gone, and its number is nobody's any more. */
  releaseGroup(): void
  /** What Vite wrote last, for the sentence of an application that did not answer; nothing from a launcher without one. */
  outputTail(): string
}

/**
 * Lets the server of PHP speak to the run's launcher.
 *
 * Why it exists: a web server lives on when its editor is killed, and the launcher is the one process of the run that notices.
 * Called where PHP is started: by a page's run and by the server of a saved session.
 * @param app - The launcher, once Vite listens, or once it hears commands where the run needs none ({@link launchProcessKeeper}).
 * @returns The handle.
 * @example await laravelViteHandleOf(app).keepGroup({ processId: 4711, startedAt: 'ps:Mon Dec 28 …' })
 */
export function laravelViteHandleOf(
  app: Pick<DevelopmentApp, 'send' | 'outputTail'>,
): LaravelViteHandle {
  return {
    keepGroup: ({ processId, startedAt }): Promise<void> =>
      new Promise((resolve, reject) => {
        if (startedAt === undefined)
          throw new Error('The system does not say when PHP was started.')
        app.send(
          {
            type: VITE_LAUNCHER_MESSAGES.keepGroup,
            group: processId,
            startedAt,
          } satisfies ViteLauncherCommand,
          (error) => (error ? reject(error) : resolve()),
        )
      }),
    releaseGroup: (): void => {
      try {
        app.send({
          type: VITE_LAUNCHER_MESSAGES.releaseGroup,
        } satisfies ViteLauncherCommand)
      } catch {
        // A launcher that is gone keeps no group.
      }
    },
    outputTail: () => app.outputTail(),
  }
}
