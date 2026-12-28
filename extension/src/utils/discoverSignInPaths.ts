import type { Dirent } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'
import { join } from 'node:path'

import {
  LARAVEL_ADAPTER,
  NEXT_DEFAULT_PAGE_EXTENSIONS,
  SIGN_IN_PATH_CANDIDATES,
  SIGN_IN_PATH_SCAN_FILE_BYTES,
} from '../constants'
import type { DevelopmentServerAdapterName } from '../developmentServerAdapter'

import { findNextRouteFolder } from './findNextRouteFolder'
import { isFolderOfItsOwn } from './isFolderOfItsOwn'
import { isUnlinkedRegularFile } from './isUnlinkedRegularFile'

/** What the search for an app's sign-in paths found, and whether its time was over before it had read everything. */
type SignInPathSearch = { paths: string[]; isCut: boolean }

/** Where a scan for sign-in paths reads: a folder of the app and the kinds of files in it. */
type PathScan = { folder: string; files: RegExp }
/** The sources of a Vite app. */
const VITE_SOURCES: PathScan = {
  folder: 'src',
  files: /\.(?:tsx?|jsx?|vue|svelte)$/,
}
/** The route files of a Laravel application. */
const LARAVEL_ROUTES: PathScan = { folder: 'routes', files: /\.php$/ }
/** Laravel's own packages that bring an application its sign-in page at `/login`, without that path in its route files. */
const LARAVEL_SIGN_IN_PACKAGES = [
  'fortify',
  'breeze',
  'jetstream',
  'ui',
] as const

/** Says whether any default-extension page file exists at `<base>.<ext>`, links never followed; a path whose status cannot be read (permission, I/O) counts as no file. */
async function hasSourceWithExtension(
  packageRoot: string,
  base: string,
): Promise<boolean> {
  for (const extension of NEXT_DEFAULT_PAGE_EXTENSIONS)
    if (
      // Discovery only orders the offered paths, so an unreadable folder hides its route instead of failing the setup command.
      await isUnlinkedRegularFile(packageRoot, `${base}.${extension}`).catch(
        () => false,
      )
    )
      return true
  return false
}

/** Lists the top-level route groups (`(auth)`) of an App folder; none when it cannot be read. */
async function routeGroupsOf(
  packageRoot: string,
  appFolder: string,
): Promise<string[]> {
  const entries = await readdir(join(packageRoot, appFolder), {
    withFileTypes: true,
  }).catch(() => [])
  return entries
    .filter((entry) => entry.isDirectory() && /^\(.+\)$/.test(entry.name))
    .map((entry) => entry.name)
}

/** Says whether a Next app at the package root has a page for the candidate in the App Router (directly or under one route group). */
async function hasAppPage(
  packageRoot: string,
  appFolder: string | undefined,
  groups: readonly string[],
  segments: string,
): Promise<boolean> {
  if (appFolder === undefined) return false
  for (const prefix of ['', ...groups.map((group) => `${group}/`)])
    if (
      await hasSourceWithExtension(
        packageRoot,
        `${appFolder}/${prefix}${segments}/page`,
      )
    )
      return true
  return false
}

/** Says whether a Next app at the package root has a Pages Router file for the candidate (`<segments>.ext` or `<segments>/index.ext`). */
async function hasPagesFile(
  packageRoot: string,
  pagesFolder: string | undefined,
  segments: string,
): Promise<boolean> {
  if (pagesFolder === undefined) return false
  return (
    (await hasSourceWithExtension(packageRoot, `${pagesFolder}/${segments}`)) ||
    (await hasSourceWithExtension(
      packageRoot,
      `${pagesFolder}/${segments}/index`,
    ))
  )
}

/** Finds the candidates a Next app at the package root has a route for, in candidate order. */
async function discoverNextSignInPaths(packageRoot: string): Promise<string[]> {
  const appFolder = await findNextRouteFolder(packageRoot, 'app')
  const pagesFolder = await findNextRouteFolder(packageRoot, 'pages')
  const groups = appFolder ? await routeGroupsOf(packageRoot, appFolder) : []
  const found: string[] = []
  for (const candidate of SIGN_IN_PATH_CANDIDATES) {
    const segments = candidate.slice(1)
    if (
      (await hasAppPage(packageRoot, appFolder, groups, segments)) ||
      (await hasPagesFile(packageRoot, pagesFolder, segments))
    )
      found.push(candidate)
  }
  return found
}

/** Lists one folder of the scan only when a real folder stands at its own path ({@link isFolderOfItsOwn}), so a linked folder (or a junction below it) never leads the scan out of the repository; none when it cannot be read. */
async function ownFolderEntries(
  packageRoot: string,
  folder: string,
): Promise<Dirent[]> {
  const path = join(packageRoot, folder)
  // A link or a junction at the folder's own path leads elsewhere: nothing behind it is listed.
  if (!(await isFolderOfItsOwn(path).catch(() => false))) return []
  return readdir(path, { withFileTypes: true }).catch(() => [])
}

/** Tells whether the scan goes into a folder's entry: a folder that is no link, no installed packages and no hidden folder. Called by {@link scannedFiles}. */
const isScannedFolder = (entry: Dirent): boolean =>
  entry.isDirectory() &&
  entry.name !== 'node_modules' &&
  !entry.name.startsWith('.')

/** Walks the scan's folder breadth-first without following any link, not even a folder that is one, until the signal ends it; skips `node_modules` and dot folders. */
async function* scannedFiles(
  packageRoot: string,
  scan: PathScan,
  signal: AbortSignal,
): AsyncGenerator<string> {
  const queue = [scan.folder]
  while (queue.length > 0 && !signal.aborted) {
    const folder = queue.shift() ?? ''
    for (const entry of await ownFolderEntries(packageRoot, folder)) {
      const relative = `${folder}/${entry.name}`
      if (isScannedFolder(entry)) queue.push(relative)
      else if (entry.isFile() && scan.files.test(entry.name)) yield relative
    }
  }
}

/** Reads at most the byte limit of a regular, unlinked file as text; empty when it cannot be read. */
async function boundedText(
  packageRoot: string,
  relative: string,
): Promise<string> {
  const path = join(packageRoot, relative)
  const status = await lstat(path).catch(() => undefined)
  if (!status?.isFile()) return ''
  const handle = await open(path, 'r').catch(() => undefined)
  if (!handle) return ''
  try {
    const buffer = Buffer.alloc(SIGN_IN_PATH_SCAN_FILE_BYTES)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * Finds the candidates that the files of a scan name as a quoted literal, until the signal ends it.
 * Called by {@link discoverViteSignInPaths} and {@link discoverLaravelSignInPaths}.
 * @param spellingsOf - How a path may be written in these files.
 * @returns The candidates found, in no order.
 */
async function namedCandidates(
  packageRoot: string,
  scan: PathScan,
  spellingsOf: (candidate: string) => readonly string[],
  signal: AbortSignal,
): Promise<Set<string>> {
  const remaining = new Set<string>(SIGN_IN_PATH_CANDIDATES)
  const found = new Set<string>()
  for await (const relative of scannedFiles(packageRoot, scan, signal)) {
    if (signal.aborted) break
    const text = await boundedText(packageRoot, relative)
    for (const candidate of remaining)
      if (
        spellingsOf(candidate)
          .flatMap((path) => [`'${path}'`, `"${path}"`, `\`${path}\``])
          .some((literal) => text.includes(literal))
      ) {
        found.add(candidate)
        remaining.delete(candidate)
      }
  }
  return found
}

/** Finds the candidates a Vite app's `src/` names, in candidate order, and whether every file was read. */
async function discoverViteSignInPaths(
  packageRoot: string,
  signal: AbortSignal,
): Promise<SignInPathSearch> {
  const found = await namedCandidates(
    packageRoot,
    VITE_SOURCES,
    (candidate) => [candidate],
    signal,
  )
  return {
    paths: SIGN_IN_PATH_CANDIDATES.filter((candidate) => found.has(candidate)),
    isCut: signal.aborted,
  }
}

/** Finds the candidates a Laravel application has a route for, in candidate order, and whether every route file was read: those its route files name, with or without the leading slash, and `/login` where a package brings the page. */
async function discoverLaravelSignInPaths(
  packageRoot: string,
  signal: AbortSignal,
): Promise<SignInPathSearch> {
  const found = await namedCandidates(
    packageRoot,
    LARAVEL_ROUTES,
    (candidate) => [candidate, candidate.slice(1)],
    signal,
  )
  const packages = await Promise.all(
    LARAVEL_SIGN_IN_PACKAGES.map((name) =>
      isFolderOfItsOwn(join(packageRoot, 'vendor/laravel', name)).catch(
        () => false,
      ),
    ),
  )
  if (packages.includes(true)) found.add('/login')
  return {
    paths: SIGN_IN_PATH_CANDIDATES.filter((candidate) => found.has(candidate)),
    isCut: signal.aborted,
  }
}

/**
 * Finds which of the usual sign-in paths the app at the package root has, so the setup offers the app's own route first.
 * Called by the Set Up Saved Session command before it asks where the app signs in (DX-14).
 * Next: a page file at the path in the App Router (directly or under one top-level route group) or the Pages Router; links are never followed. Vite has no route files, so a scan of `src/` looks for the path as a quoted literal until the signal ends it; a `src` that is a link (or any folder below it that leads elsewhere) is not read. Laravel: the same scan of the files in `routes/`, and `/login` for an application whose sign-in page comes from a package of Laravel's own (Fortify, Breeze, Jetstream, `laravel/ui`). A folder or file that cannot be read counts as having no route, so discovery never fails the setup.
 * @param packageRoot - The root of the app whose routes are read: the package root (D11). Saved-session setup runs for the root app, so its caller passes the repository root, which is the package root of a root run; a package below the root has no saved session in this version.
 * @param adapter - The repository's development server adapter.
 * @param signal - Ends the scan, which then answers with what it has found.
 * @returns The paths found, in the order of {@link SIGN_IN_PATH_CANDIDATES}, and whether the scan ended before it had read every file.
 * @example
 * await discoverSignInPaths('/repo', 'next-dev-webpack', signal) // => { paths: ['/login', '/sign-in'], isCut: false } with app/login/page.tsx and app/(auth)/sign-in/page.tsx
 */
export async function discoverSignInPaths(
  packageRoot: string,
  adapter: DevelopmentServerAdapterName,
  signal: AbortSignal,
): Promise<SignInPathSearch> {
  if (adapter === LARAVEL_ADAPTER)
    return discoverLaravelSignInPaths(packageRoot, signal)
  return adapter === 'vite-dev'
    ? discoverViteSignInPaths(packageRoot, signal)
    : { paths: await discoverNextSignInPaths(packageRoot), isCut: false }
}
