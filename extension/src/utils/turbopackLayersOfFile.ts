import { turbopackModuleNameOf } from './turbopackModuleNameOf'
import type { TurbopackScript } from './turbopackScriptOf'

/**
 * Lists the layers for which a Turbopack script holds a file, in Turbopack's words.
 *
 * Why it exists: one file can be compiled for the data of a page, for its HTML and for the proxy, each copy in a script of its own or all in one. A breakpoint that is placed in one copy says nothing about the others.
 * Called by {@link ChunkStarts} once the debugger has placed a stop in a script.
 * @param script - The script, as it was read.
 * @param sourcePath - The file, absolute. A module's name begins at Turbopack's root, which can lie above the application, so its end is compared.
 * @returns The layers; none for a script without the file.
 * @example turbopackLayersOfFile(script, '/shop/lib/orders.ts') // => Set { 'app-rsc', 'app-ssr' }
 */
export function turbopackLayersOfFile(
  { chunk }: TurbopackScript,
  sourcePath: string,
): ReadonlySet<string> {
  const written = sourcePath.replaceAll('\\', '/')
  const layers = chunk.modules
    .flatMap(({ names }) => names)
    .flatMap((name) => {
      const parts =
        typeof name === 'string' ? turbopackModuleNameOf(name) : undefined
      return parts && written.endsWith(`/${parts.path}`)
        ? [parts.turbopackLayer]
        : []
    })
  return new Set(layers)
}
