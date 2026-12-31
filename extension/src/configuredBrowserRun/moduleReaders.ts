import { ChunkStarts } from './chunkStarts'
import { ModuleStarts } from './moduleStarts'
import type { PageStopsHost } from './pageStopsHost'
import type { PausedModules } from './pausedModules'
import type { ScriptStarts } from './scriptStarts'
import { TurbopackModules } from './turbopackModules'
import { TurbopackScripts } from './turbopackScripts'
import { WebpackModules } from './webpackModules'

/** What differs between the bundlers for a stop that waits for its page. Made by {@link moduleReadersOf}. */
export type ModuleReaders = {
  /** Which file, layer and bundle a paused script is. */
  modules: PausedModules
  /** Holds a runtime until the stops in a script are placed. */
  starts: ScriptStarts
  /** Whether a stop that names no page waits for one too: nothing of it can be sealed before the browser opens. */
  waitsForEntryPage: boolean
  /** The same two for a stop in a route handler; absent where the script's address says which module it is, so that the run needs neither. */
  handlers?: { modules: TurbopackModules; starts: ChunkStarts }
}

/**
 * Gives the readers of a run's bundler; nothing behind it asks for the bundler again.
 * Called by {@link PageStops}: once as it is made, for the runs whose bundler is not chosen, and again when it collects the stops of a Next run.
 * @param host - The run.
 * @param bundler - The bundler Next starts with.
 * @example moduleReadersOf(host, 'turbopack').waitsForEntryPage // => true
 */
export function moduleReadersOf(
  host: PageStopsHost,
  bundler: PageStopsHost['bundler'],
): ModuleReaders {
  if (bundler === 'webpack')
    return {
      modules: new WebpackModules(host),
      starts: new ModuleStarts(host),
      waitsForEntryPage: false,
    }
  const scripts = new TurbopackScripts(host)
  const starts = new ChunkStarts(host, scripts)
  const modules = new TurbopackModules(host, scripts, starts)
  return {
    modules,
    starts,
    waitsForEntryPage: true,
    handlers: { modules, starts },
  }
}
