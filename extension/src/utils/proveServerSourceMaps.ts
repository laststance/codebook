import { VITE_MAP_PROOF_FIELD } from '../constants'

/** How Vite's `fetchModule` is asked for one module ({@link https://vite.dev/guide/api-environment-runtimes | environment API}); its own module runner always holds the key `startOffset`. */
type FetchModuleOptions = { startOffset?: number }

/** What `fetchModule` answers for a module it transformed; other answers (a cached or an external module) hold no code. */
type FetchedModule = { id?: string; code?: string }

/** The part of a server environment this changes. */
type FetchingEnvironment = {
  fetchModule?: (
    url: string,
    importer?: string,
    options?: FetchModuleOptions,
  ) => Promise<FetchedModule>
  moduleGraph?: {
    getModuleById(id: string):
      | {
          transformResult?: {
            code: string
            map?: { mappings?: unknown } | null
          } | null
        }
      | undefined
  }
}

/** The three comments Vite ends a server module with: its address, Vite's own mark and the inline map. */
const VITE_MAP_COMMENTS =
  /\n\/\/# sourceURL=[^\n]*\n\/\/# sourceMappingSource=vite-generated\n(\/\/# sourceMappingURL=data:application\/json;base64,)([A-Za-z\d+/=]+)(\n?)$/

/**
 * Writes the map that belongs to a module's code once the module runner put its function around it, with the two numbers that prove it.
 * @param code - The module as Vite answered it.
 * @param mappings - The mappings of Vite's own transform, not shifted.
 * @param addedLines - The lines the runner says it puts before the code.
 * @returns The code with that map; unchanged when it does not end as Vite ends a module.
 * @example withProvenMap(code, 'AAAA', 3) // its map starts ';;;AAAA'
 */
function withProvenMap(
  code: string,
  mappings: string,
  addedLines: number,
): string {
  const comments = VITE_MAP_COMMENTS.exec(code)
  if (!comments) return code
  const [text, prefix, encoded, end] = comments
  const map = {
    ...JSON.parse(Buffer.from(encoded!, 'base64').toString('utf8')),
    mappings: ';'.repeat(addedLines) + mappings,
    [VITE_MAP_PROOF_FIELD]: {
      addedLines,
      moduleLines: code.slice(0, comments.index).split('\n').length - 1,
    },
  }
  const inlined = Buffer.from(JSON.stringify(map)).toString('base64')
  return (
    code.slice(0, comments.index) +
    text.slice(
      0,
      text.length - prefix!.length - encoded!.length - end!.length,
    ) +
    prefix +
    inlined +
    end
  )
}

/**
 * Gives a module the runner fetched the proven map, or leaves it as Vite answered it.
 * Called by {@link proveServerSourceMaps} for each answer to the module runner.
 * @param fetched - Vite's answer.
 * @param moduleGraph - The environment's modules, whose transform holds the map before any shift.
 * @param addedLines - The lines the runner says it puts before the code.
 * @returns The answer with its proven map. A module transformed anew in the meantime has a map of another text: it stays without the proof, and a stop in it is refused.
 * @example provenAnswer({ id, code }, environment.moduleGraph, 3)
 */
function provenAnswer(
  fetched: FetchedModule,
  moduleGraph: FetchingEnvironment['moduleGraph'],
  addedLines: number,
): FetchedModule {
  const { id, code } = fetched
  if (id === undefined || code === undefined) return fetched
  const transformed = moduleGraph?.getModuleById(id)?.transformResult
  const mappings = transformed?.map?.mappings
  if (transformed?.code !== code || typeof mappings !== 'string') return fetched
  return { ...fetched, code: withProvenMap(code, mappings, addedLines) }
}

/**
 * Makes the map of every module the dev server runs belong to the text it runs, and provable from that text.
 *
 * Why it exists: Vite writes a server module's map into the shared transform result at the first `fetchModule`, shifted by the lines of the function its module runner puts around the module, which only the runner names (`startOffset`). A plugin that fetches the module first (`solidjs/solid` does, to collect styles) leaves a map without that shift, and the debugger would bind a stop to another line. Here the runner gets the map of Vite's own transform with the shift it asked for, together with the shift and the module's line count, from which {@link bundleOfViteServerModule} measures the function in the text that ran. Every other caller gets what it got before. Called by the Vite launcher (`viteLauncher.ts`) before the server listens, only in a run with a server stop.
 * @param environments - The dev server's environments.
 * @example
 * proveServerSourceMaps(server.environments)
 */
export function proveServerSourceMaps(environments: object): void {
  const all: FetchingEnvironment[] = Object.values(environments)
  for (const environment of all) {
    const fetchModule = environment.fetchModule?.bind(environment)
    if (!fetchModule) continue
    environment.fetchModule = async (url, importer, options) => {
      const fetched = await fetchModule(url, importer, options)
      // The runner's request holds the key even when its evaluator adds no line.
      if (options === undefined || !('startOffset' in options)) return fetched
      return provenAnswer(
        fetched,
        environment.moduleGraph,
        options.startOffset ?? 0,
      )
    }
  }
}
