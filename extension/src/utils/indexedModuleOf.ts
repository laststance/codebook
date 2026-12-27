import { posix } from 'node:path'

import { COMPONENT_SOURCE_EXTENSIONS } from './componentScriptLines'

/** The files a folder is imported by, in the order they are looked for. */
const JS_LOCAL_INDEX_FILES = [
  'index.ts',
  'index.tsx',
  'index.mts',
  'index.cts',
  'index.js',
  'index.jsx',
  'index.mjs',
  'index.cjs',
  'index.svelte',
  'index.vue',
  'index.astro',
] as const

/** What an import may leave out behind the name of a file or a folder. */
const JS_LOCAL_IMPORT_SUFFIXES = [
  '',
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  ...COMPONENT_SOURCE_EXTENSIONS,
  ...JS_LOCAL_INDEX_FILES.map((file) => `/${file}`),
] as const

/** The extensions an import may write for the TypeScript file it means. */
const ESM_JS_TO_TS_FALLBACKS: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
}

/** Normalized local JS/TS/SFC module target and whether the specifier explicitly targeted a directory (`.`, `..`, or trailing `/`). */
interface NormalizedLocalJsModule {
  modulePath: string
  directoryOnly: boolean
}

/** Tells whether a stripped specifier explicitly targets a directory (`.` / `..` / trailing `/`). Called by {@link resolveLocalJsModulePath}. */
const isDirectoryOnlySpecifier = (specifier: string): boolean =>
  specifier === '.' || specifier === '..' || specifier.endsWith('/')

/** Normalizes an `@/` root-alias import specifier into a repository-relative module path, rejecting empty, leading-slash (`@//...`), or escaping paths. Called by {@link resolveLocalJsModulePath}. */
function normalizeAliasImportPath(specifier: string): string | undefined {
  const normalized = posix.normalize(specifier.slice(2)).replace(/\/+$/, '')
  const invalid =
    !normalized ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('/') ||
    normalized.startsWith('../')
  return invalid ? undefined : normalized
}

/** Tells whether a stripped specifier is a local relative path (`.`, `..`, `./…`, `../…`). Called by {@link resolveLocalJsModulePath}. */
const isRelativeImportSpecifier = (specifier: string): boolean =>
  specifier === '.' ||
  specifier === '..' ||
  specifier.startsWith('./') ||
  specifier.startsWith('../')

/**
 * Normalizes one local JS/TS/SFC import specifier (relative `.`, `..`, `./`, `../`, or `@/`, stripping `?query`/`#hash` suffixes) into a repository-relative module path without trailing slashes (`""` for the repository root directory) and records directory-only intent for `.`, `..`, and trailing `/`.
 * Called by {@link indexedModuleOf}.
 */
function resolveLocalJsModulePath(
  sourcePath: string,
  rawSpecifier: string,
): NormalizedLocalJsModule | undefined {
  const specifier = rawSpecifier.replace(/[?#].*$/, '')
  const directoryOnly = isDirectoryOnlySpecifier(specifier)
  if (specifier.startsWith('@/')) {
    const modulePath = normalizeAliasImportPath(specifier)
    return modulePath === undefined ? undefined : { modulePath, directoryOnly }
  }
  if (!isRelativeImportSpecifier(specifier)) return undefined
  const joined = posix
    .normalize(posix.join(posix.dirname(sourcePath), specifier))
    .replace(/\/+$/, '')
  if (joined === '..' || joined.startsWith('../')) return undefined
  return { modulePath: joined === '.' ? '' : joined, directoryOnly }
}

/** Finds the first indexed candidate matching any path in `paths`. Called by {@link resolveLocalJsCandidate} and {@link resolveEsmJsFallbackCandidate}. */
function firstIndexedCandidate<Source>(
  paths: readonly string[],
  indexed: ReadonlyMap<string, Source>,
): Source | undefined {
  for (const path of paths) {
    const candidate = indexed.get(path)
    if (candidate) return candidate
  }
  return undefined
}

/** Resolves ESM TypeScript `.js`/`.jsx`/`.mjs`/`.cjs` import specifiers to their `.ts`/`.tsx`/`.mts`/`.cts` source files. Called by {@link resolveLocalJsCandidate}. */
function resolveEsmJsFallbackCandidate<Source>(
  modulePath: string,
  indexed: ReadonlyMap<string, Source>,
): Source | undefined {
  const entry = Object.entries(ESM_JS_TO_TS_FALLBACKS).find(([jsExt]) =>
    modulePath.endsWith(jsExt),
  )
  if (!entry) return undefined
  const [jsExt, tsExts] = entry
  const stem = modulePath.slice(0, -jsExt.length)
  return firstIndexedCandidate(
    tsExts.map((tsExt) => `${stem}${tsExt}`),
    indexed,
  )
}

/**
 * Resolves one normalized local module path against indexed Wiki candidates, resolving directory-only specifiers (`.`, `..`, trailing `/`) strictly against index files and file specifiers against exact paths (such as `./Card.svelte` or `./Layout.astro`), extensionless JS/TS/SFC suffixes, directory index files, and ESM `.js`/`.jsx`/`.mjs`/`.cjs` -> `.ts`/`.tsx`/`.mts`/`.cts` mappings.
 * Called by {@link indexedModuleOf}.
 *
 * @param resolved - Normalized repository-relative module path and directory-only flag.
 * @param indexed - Hash-verified Wiki candidates keyed by repository path.
 * @returns Matched indexed candidate, or `undefined` when absent.
 */
function resolveLocalJsCandidate<Source>(
  resolved: NormalizedLocalJsModule,
  indexed: ReadonlyMap<string, Source>,
): Source | undefined {
  const { modulePath, directoryOnly } = resolved
  if (modulePath === '')
    return firstIndexedCandidate(JS_LOCAL_INDEX_FILES, indexed)
  if (directoryOnly)
    return firstIndexedCandidate(
      JS_LOCAL_INDEX_FILES.map((file) => `${modulePath}/${file}`),
      indexed,
    )
  const direct = firstIndexedCandidate(
    JS_LOCAL_IMPORT_SUFFIXES.map((suffix) => `${modulePath}${suffix}`),
    indexed,
  )
  return direct ?? resolveEsmJsFallbackCandidate(modulePath, indexed)
}

/**
 * Finds the indexed file an import of a JavaScript or TypeScript source leads to, by a relative path or from the root (`@/`).
 *
 * Why it is a file of its own: the answers to a Wiki question and the figures of a Wiki page follow the same imports.
 * Called by `answerDeepWikiQuestion.ts` for the sources a named file uses, and by {@link followedImport}.
 *
 * @param sourcePath - The file the import stands in.
 * @param specifier - What it imports, as written.
 * @param indexed - The indexed files by their paths.
 * @returns The file as the index holds it, or `undefined` for a package and for a file outside the index.
 * @example
 * indexedModuleOf('app/ui/table.tsx', '../lib/data', new Map([['app/lib/data.ts', source]])) // => source
 */
export function indexedModuleOf<Source>(
  sourcePath: string,
  specifier: string,
  indexed: ReadonlyMap<string, Source>,
): Source | undefined {
  const resolved = resolveLocalJsModulePath(sourcePath, specifier)
  return resolved && resolveLocalJsCandidate(resolved, indexed)
}
