import { posix } from 'node:path'

import type { IndexedModules } from './followedImport'

/** A file whose module holds what is asked for. */
type RustPlace = {
  path: string
  /** The module inside that file, for one no file of its own is indexed for: `ship::berth`; `''` for the file itself. */
  inside: string
}
/** A file as a module of its crate. */
type RustHome = {
  /** The folder the modules of the crate stand in, `''` or with a slash at its end. */
  folder: string
  /** The files that can be the crate's first one. */
  roots: readonly string[]
  module: readonly string[]
}

/** A program that is one file with a crate of its own: `src/bin/tool.rs`, `tests/login.rs`. */
const OWN_CRATE = /(?:^|\/)(?:src\/bin|tests|examples|benches)\/[^/]+\.rs$/

/** Finds a file's crate and its module there. Called by {@link followedRustModule}. @example homeOf('src/ship/berth.rs', paths).module // => ['ship', 'berth'] */
function homeOf(path: string, paths: IndexedModules['paths']): RustHome {
  const folderOf = (inner: string): string =>
    inner.slice(0, inner.lastIndexOf('/') + 1)
  if (OWN_CRATE.test(path))
    return { folder: folderOf(path), roots: [path], module: [] }
  const rootsIn = (folder: string): string[] =>
    ['lib.rs', 'main.rs']
      .map((name) => `${folder}${name}`)
      .filter((root) => paths.has(root))
  let folder = folderOf(path)
  while (folder && !rootsIn(folder).length)
    folder = folderOf(folder.slice(0, -1))
  // Without the first file of a crate its folder `src` tells where the crate begins.
  if (!rootsIn(folder).length)
    folder = /^(?:.*\/)?src\//.exec(path)?.[0] ?? folderOf(path)
  const roots = rootsIn(folder)
  if (roots.includes(path)) return { folder, roots: [path], module: [] }
  const parts = path.slice(folder.length).replace(/\.rs$/, '').split('/')
  return {
    folder,
    roots,
    module: parts.at(-1) === 'mod' ? parts.slice(0, -1) : parts,
  }
}
/** The module a path means that begins with `crate`, `self` or `super`; `undefined` for one that leaves the crate. Called by {@link followedRustModule}. @example moduleMeant('super::berth', ['ship', 'row']) // => ['ship', 'berth'] */
function moduleMeant(
  specifier: string,
  home: readonly string[],
): string[] | undefined {
  const [first, ...rest] = specifier.split('::')
  if (first === 'crate') return rest
  if (first === 'self') return [...home, ...rest]
  const parts = [first, ...rest]
  const up = parts.filter((part) => part === 'super').length
  return up > home.length
    ? undefined
    : [
        ...home.slice(0, home.length - up),
        ...rest.filter((part) => part !== 'super'),
      ]
}

/**
 * Follows the module path of a Rust `use` to the indexed files that can hold the module.
 *
 * Why: `use crate::user::Row` means the `Row` of `src/user.rs` and not that of any other file, so a Type Expansion opens the name only into that one.
 * A module without a file of its own stands in the file of the module around it; a crate with a `lib.rs` and a `main.rs` has two first files.
 * Called by {@link readFigureSource} for a figure of types.
 *
 * @param specifier - The path as seen from the file, beginning with `crate`, `self` or `super`.
 * @param sourcePath - The file it is written in.
 * @param paths - The indexed files.
 * @returns The files, each with the module inside it; none for a path that leads nowhere.
 * @example
 * followedRustModule('crate::user', 'src/page.rs', new Map([['src/user.rs', 'src/user.rs']]))
 * // => [{ path: 'src/user.rs', inside: '' }]
 */
export function followedRustModule(
  specifier: string,
  sourcePath: string,
  paths: IndexedModules['paths'],
): RustPlace[] {
  const { folder, roots, module: home } = homeOf(sourcePath, paths)
  const module = moduleMeant(specifier, home)
  if (!module) return []
  for (let length = module.length; length > 0; length -= 1) {
    const base = posix.join(folder, ...module.slice(0, length))
    const path = [`${base}.rs`, `${base}/mod.rs`].find((file) =>
      paths.has(file),
    )
    if (path) return [{ path, inside: module.slice(length).join('::') }]
  }
  return roots.map((path) => ({ path, inside: module.join('::') }))
}
