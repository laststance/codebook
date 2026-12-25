import { VITE_FOREIGN_SERVER_RUNTIMES } from '../constants'

/** The part of one Vite environment the description reads. */
type ViteEnvironmentLike = { config?: { consumer?: string } }

/** Which environments of a dev server run server code, and whether Vite runs them in its own process. */
export type ViteServerRuntimeFacts = {
  environments: { name: string; inProcess: boolean }[]
  /** The names ({@link VITE_FOREIGN_SERVER_RUNTIMES}) of the known tools that run server code elsewhere, found among the config's plugins. */
  foreignRuntimes: string[]
}

/**
 * Describes where a Vite dev server runs its server code.
 *
 * Why it exists: Codebook debugs the Vite process only, so a stop in code that another process or a worker thread runs must be refused before anything listens. Vite itself says which environment it can run ({@link https://vite.dev/guide/api-environment-instances | isRunnableDevEnvironment}). Called by the Vite launcher for a run with a server stop; judged by {@link viteServerCodeRefusal}.
 * @param environments - The dev server's environments by name.
 * @param pluginNames - The names of the resolved config's plugins.
 * @param isRunnable - The app's own Vite's `isRunnableDevEnvironment`; absent in a Vite that does not export it, which then proves nothing.
 * @returns Every environment that serves the server, and the known foreign tools.
 * @example
 * describeViteServerRuntime({ client, ssr }, ['vite:json'], vite.isRunnableDevEnvironment) // => { environments: [{ name: 'ssr', inProcess: true }], foreignRuntimes: [] }
 */
export function describeViteServerRuntime(
  environments: object,
  pluginNames: readonly string[],
  isRunnable: ((environment: unknown) => boolean) | undefined,
): ViteServerRuntimeFacts {
  const named: [string, ViteEnvironmentLike][] = Object.entries(environments)
  return {
    environments: named
      .filter(([, environment]) => environment.config?.consumer !== 'client')
      .map(([name, environment]) => ({
        name,
        inProcess: isRunnable?.(environment) === true,
      })),
    foreignRuntimes: VITE_FOREIGN_SERVER_RUNTIMES.filter(({ pluginPrefix }) =>
      pluginNames.some((name) => name.startsWith(pluginPrefix)),
    ).map(({ name }) => name),
  }
}
