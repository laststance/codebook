import { builtinModules } from 'node:module'
import { posix } from 'node:path'

import { indexedModuleOf } from './indexedModuleOf'

/** The files a Wiki indexes and the packages of its workspace, by the names an import uses. */
export type IndexedModules = {
  /** Every indexed path, by itself. */
  paths: ReadonlyMap<string, string>
  /** The folder of each package of the workspace, by the name in its `package.json`. */
  packages: ReadonlyMap<string, string>
  /** Every package a `package.json` of the project lists. Without it nobody knows whether `components/Button` is a package or a file of the project. */
  dependencies?: ReadonlySet<string>
}
/** Where an import leads: to an indexed file, to a package outside the project, or to a file of the project nobody can name from here. */
export type FollowedImport =
  { kind: 'file'; path: string } | { kind: 'package' } | { kind: 'lost' }

/** The signs a project writes before a path of its own; no name of a package begins with one of them and a slash. */
const ROOT_SIGN = /^[@~#]\//
/** The same signs, and those before a folder a project gave a name of its own (`$lib/data`, `@components/Button`). */
const OWN_SIGN = /^[@~#$]\/?/
/** A file that holds no code, so an import of it says nothing about modules. */
const NO_CODE =
  /\.(?:css|s[ac]ss|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|json|md|txt|html|wasm)(?:[?#].*)?$/i
/** What a tool or a runtime gives and no file of the project: `node:fs`, `https://…`, `virtual:x`, and the modules SvelteKit makes. */
const GIVEN_MODULE = /^(?:[a-z][a-z\d+.-]*:|\$(?:app|env|service-worker)\b)/i
const BUILTIN_MODULES: ReadonlySet<string> = new Set(builtinModules)

/** Lists the folders a path stands in, the nearest first and the root last. Called by {@link followedImport}. @example foldersAround('apps/web/a.ts') // => ['apps/web', 'apps', ''] */
function foldersAround(path: string): string[] {
  const parts = posix.dirname(path).split('/')
  const folders = parts.map((_part, index) =>
    parts.slice(0, parts.length - index).join('/'),
  )
  return [...folders.filter((folder) => folder !== '.'), '']
}

/** The name of the package a specifier names, whether there is such a package or not. Called by {@link followedImport} and its parts. @example packageNameOf('@acme/time/day') // => '@acme/time' */
const packageNameOf = (specifier: string): string =>
  specifier
    .split('/')
    .slice(0, specifier.startsWith('@') ? 2 : 1)
    .join('/')

/** Whether an import is known to lead out of the project: a tool or the runtime gives it, or a manifest lists its package or the types of it. Called by {@link followedImport}. @example isGiven('react', new Set(['react'])) // => true */
function isGiven(
  specifier: string,
  dependencies: ReadonlySet<string> | undefined,
): boolean {
  const name = packageNameOf(specifier)
  return (
    GIVEN_MODULE.test(specifier) ||
    BUILTIN_MODULES.has(name) ||
    dependencies?.has(name) === true ||
    dependencies?.has(`@types/${name.replace(/^@/, '').replace('/', '__')}`) ===
      true
  )
}

/**
 * Follows an import of a JavaScript or TypeScript source to the indexed file it loads.
 *
 * A path of its own a project writes with a sign in front (`@/lib/data`, `~/lib/data`, `$lib/data`) or from a folder of its configuration (`components/Button`) is looked for from the importing file's folder up, there and in `src`, because the configuration need not be indexed.
 * What a manifest lists is a package, whatever file has a similar name (`@prisma/client` and `prisma/client.ts`).
 * Called by {@link readFigureSource} and {@link thingNamed} for the figures that show which files use which, and by {@link answerDeepWikiQuestionWithPrompt} for the files a named file uses.
 *
 * @param specifier - What is imported, as written.
 * @param sourcePath - The file the import stands in.
 * @param indexed - The files and packages of the project.
 * @returns `file` with its path, `package` for one outside the project and for a file without code, and `lost` for one that leads to no indexed file and that no manifest lists.
 * @example
 * followedImport('@/lib/data', 'app/page.tsx', { paths: new Map([['lib/data.ts', 'lib/data.ts']]), packages: new Map() })
 * // => { kind: 'file', path: 'lib/data.ts' }
 */
export function followedImport(
  specifier: string,
  sourcePath: string,
  { paths, packages, dependencies }: IndexedModules,
): FollowedImport {
  const inFolder = (folder: string, rest: string): string | undefined =>
    indexedModuleOf(posix.join(folder, '_'), `./${rest}`, paths)
  const firstIn = (
    folders: readonly string[],
    rest: string,
  ): string | undefined => {
    for (const folder of folders) {
      const found =
        inFolder(folder, rest) ?? inFolder(posix.join(folder, 'src'), rest)
      if (found !== undefined) return found
    }
    return undefined
  }
  const answer = (path: string | undefined): FollowedImport => {
    if (path !== undefined) return { kind: 'file', path }
    return { kind: NO_CODE.test(specifier) ? 'package' : 'lost' }
  }

  if (specifier.startsWith('.'))
    return answer(indexedModuleOf(sourcePath, specifier, paths))
  const name = packageNameOf(specifier)
  const own = packages.get(name)
  if (own !== undefined)
    return answer(firstIn([own], specifier.slice(name.length + 1)))
  // Without the manifests only a sign tells a path of the project from a package.
  const isOutside = dependencies
    ? isGiven(specifier, dependencies)
    : !OWN_SIGN.test(specifier)
  if (isOutside) return { kind: 'package' }
  const found = firstIn(
    foldersAround(sourcePath),
    specifier.replace(OWN_SIGN, ''),
  )
  // `@acme/time` begins like a path of the project; only the manifests can tell that no package has this name.
  return found === undefined && !dependencies && !ROOT_SIGN.test(specifier)
    ? { kind: 'package' }
    : answer(found)
}
