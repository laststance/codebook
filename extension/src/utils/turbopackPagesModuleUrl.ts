import { relative, sep } from 'node:path'

import { filePathsOfSource } from './filePathsOfSource'
import type { GeneratedPlace } from './placedText'
import { realPathOf } from './realPathOf'
import { turbopackMapSectionAt } from './turbopackMapSectionAt'
import type { TurbopackScript } from './turbopackScriptOf'

/**
 * Names the module of the Pages Router that a place of a server script stands in, as webpack writes its address.
 *
 * Why it exists: behind an `await` only the frames of a page's own module tell whose data function runs. On webpack the address of the frame's script names that module; a script of Turbopack's holds many, so the frame's place tells.
 * Called by {@link TurbopackModules} for the frames that {@link pagesDataFunctionHitVerdictOf} asks about.
 * @param script - The script, with its map.
 * @param place - Where the frame stands in it.
 * @param folders - The folder Next builds into and the application's, both absolute.
 * @returns The address; an empty one for a place that comes from no file of the application.
 * @example turbopackPagesModuleUrl(script, { line: 9, column: 4 }, { buildFolder: '/shop/.next/dev', packageRoot: '/shop' })
 * // => '(pages-dir-node)/./pages/orders/[id].tsx'
 */
export function turbopackPagesModuleUrl(
  { map }: Pick<TurbopackScript, 'map'>,
  place: GeneratedPlace,
  { buildFolder, packageRoot }: { buildFolder: string; packageRoot: string },
): string {
  const part = turbopackMapSectionAt(map, place)
  if (part.kind === 'refused') return ''
  const root = realPathOf(packageRoot) ?? packageRoot
  const [file] = filePathsOfSource(
    part.section.map.sources[0],
    buildFolder,
  ).filter((path) => path.startsWith(root + sep))
  return file === undefined
    ? ''
    : `(pages-dir-node)/./${relative(root, file).split(sep).join('/')}`
}
