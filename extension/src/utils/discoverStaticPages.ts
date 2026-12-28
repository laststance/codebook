import { realpath } from 'node:fs/promises'
import { join, posix } from 'node:path'

import { z } from 'zod'

import {
  NEXT_PACKAGE_DISCOVERY_APP_LIMIT,
  NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
  NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
  REPOSITORY_GIT_TIMEOUT_MS,
  STATIC_PAGE_FILE_LIMIT_BYTES,
} from '../constants'

import { listRepositoryFiles } from './listRepositoryFiles'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { readStaticPageHtml } from './readStaticPageHtml'
import {
  hasScript,
  otherAdapterOfManifest,
  readStaticPageReadiness,
  type StaticPageAppReadiness,
  type StaticPagePackageReadiness,
} from './readStaticPageReadiness'
import { readJsonInside } from './resolveNextPackage'
import type {
  NextPackageTruncationReason,
  ScanNextPackagesOptions,
} from './scanNextPackages'

/** What {@link discoverStaticPages} lists. */
type StaticPageDiscovery = {
  /** Whether the opened root itself holds a plain page and is no other adapter's app. */
  rootIsApp: boolean
  packages: StaticPagePackageReadiness[]
  packagesTruncated: boolean
  packagesTruncatedReason?: NextPackageTruncationReason
} & Partial<StaticPageAppReadiness>

/** The page a server answers a folder's address with. */
const INDEX_PAGE = 'index.html'
/** What a whole page has and a template or a fragment of one lacks. */
const WHOLE_PAGE_PATTERN = /<!doctype\s+html|<html[\s>]/i
/** A page without it holds no script, whatever else stands in it; only a page with it is read as HTML. */
const SCRIPT_TAG = /<script/i

/** Says that the time for the list is over or the start was cancelled, and remembers that it was asked in time. */
type StopSign = () => boolean

/** Whether a page has a script; a page without a script tag is not parsed for it, because a folder of documentation can hold thousands. Called by {@link entryPageOf}. @example holdsScript('<!doctype html><script src="a.js"></script>') // => true */
const holdsScript = (html: string): boolean =>
  SCRIPT_TAG.test(html) && hasScript(readStaticPageHtml(html))

/**
 * Chooses the page a folder is listed with: its `index.html`, else the first whole page by name; a page without a script only when none has one.
 * Called by {@link readPageFolder}.
 * @param root - The repository's real root.
 * @param folder - The repository-relative folder, `.` for the root.
 * @param names - The folder's `.html` files in name order.
 * @param isOver - Asked before each file, so that one folder with many pages does not outlast the time for all of them.
 * @returns The file's name; `undefined` for a folder of templates and fragments alone, and when the time was over first.
 * @example await entryPageOf('/repo', 'demo', ['part.html', 'slider.html'], () => false) // => 'slider.html', where part.html is a fragment
 */
async function entryPageOf(
  root: string,
  folder: string,
  names: readonly string[],
  isOver: StopSign,
): Promise<string | undefined> {
  const indexFirst = names.toSorted(
    (first, second) =>
      Number(second === INDEX_PAGE) - Number(first === INDEX_PAGE),
  )
  let withoutScript: string | undefined
  for (const name of indexFirst) {
    if (isOver()) return undefined
    // An unreadable or oversized file is no page a run could serve.
    const text = await readRepositoryBuildText(
      root,
      posix.join(folder, name),
      STATIC_PAGE_FILE_LIMIT_BYTES,
    ).catch(() => '')
    // The index is the folder's page whatever it holds; another file has to be a whole page.
    if (name !== INDEX_PAGE && !WHOLE_PAGE_PATTERN.test(text)) continue
    if (holdsScript(text)) return name
    withoutScript ??= name
  }
  return withoutScript
}

/** A folder with `.html` files, as the listing names them. */
type PageFolder = { folder: string; pages: string[]; hasManifest: boolean }

/** Groups listed paths by folder, keeping the order in which the folders come; a folder without a page is left out. */
function pageFoldersOf(paths: readonly string[]): PageFolder[] {
  const byFolder = new Map<string, PageFolder>()
  for (const path of paths) {
    const folder = posix.dirname(path)
    const entry = byFolder.get(folder) ?? {
      folder,
      pages: [],
      hasManifest: false,
    }
    byFolder.set(folder, entry)
    if (path.endsWith('.html')) entry.pages.push(posix.basename(path))
    else entry.hasManifest = true
  }
  return [...byFolder.values()].filter(({ pages }) => pages.length > 0)
}

/**
 * Judges one folder that holds `.html` files.
 * Called by {@link discoverStaticPages} for each folder.
 * @param root - The repository's real root.
 * @param candidate - The folder with its pages.
 * @param isOver - Whether the time for the list is over.
 * @returns The readiness of the folder's page; `undefined` when the folder belongs to an application (another adapter's, or one whose build fills the page), or when it holds no whole page.
 * @example await readPageFolder('/repo', { folder: 'docs', pages: ['index.html'], hasManifest: false }, () => false) // => { packageRoot: 'docs', ready: true, missing: [], entry: 'index.html' }
 */
async function readPageFolder(
  root: string,
  { folder, pages, hasManifest }: PageFolder,
  isOver: StopSign,
): Promise<StaticPagePackageReadiness | undefined> {
  const absolute = join(root, folder)
  if (hasManifest) {
    const manifest = await readJsonInside(absolute, 'package.json', z.unknown())
    if ((await otherAdapterOfManifest(manifest, absolute)) !== undefined)
      return undefined
  }
  const entry = await entryPageOf(root, folder, pages, isOver)
  if (entry === undefined) return undefined
  const readiness = await readStaticPageReadiness(
    absolute,
    `/${encodeURI(entry)}`,
    root,
  )
  // Git still names a page that was deleted from the working tree, and the file an application's build fills is part of that application.
  if (
    readiness.missing.includes('no-entry-page') ||
    readiness.missing.includes('not-a-static-page')
  )
    return undefined
  return { packageRoot: folder, ...readiness }
}

/**
 * Lists the plain pages of a repository, one per folder that holds one, nearest to the root first, each with the readiness a start with its `packageRoot` decides.
 *
 * Why it exists: `codebook_status` lists the pages the chat can choose from, as it lists the apps of the other adapters; a plain page has no manifest, so its `.html` file is what is looked for ({@link listRepositoryFiles}), wherever the project keeps it. Called by {@link readStatusAdapterReadiness}.
 * @param repositoryRoot - The opened repository's root.
 * @param options - The clock, the time and the cancellation.
 * @returns Whether the root is a page (with its readiness and its entry), the pages below it, and why the list is incomplete when it is.
 * @example
 * await discoverStaticPages('/repo') // => { rootIsApp: false, packages: [{ packageRoot: 'docs', ready: true, missing: [], entry: 'index.html' }], packagesTruncated: false }
 */
export async function discoverStaticPages(
  repositoryRoot: string,
  options: Pick<ScanNextPackagesOptions, 'now' | 'timeoutMs' | 'signal'> = {},
): Promise<StaticPageDiscovery> {
  const {
    now = Date.now,
    timeoutMs = REPOSITORY_GIT_TIMEOUT_MS,
    signal,
  } = options
  const deadlineAt = now() + timeoutMs
  const isPastDeadline = (): boolean => now() >= deadlineAt
  const root = await realpath(repositoryRoot).catch(() => repositoryRoot)
  // The manifests come with the pages: only a folder that has one can be another adapter's app.
  const listed = await listRepositoryFiles(root, ['*.html', 'package.json'], {
    timeoutMs: Math.max(1, timeoutMs),
    maxBuffer: NEXT_PACKAGE_DISCOVERY_GIT_BYTES,
    signal,
    isPastDeadline,
  })
  const folders = pageFoldersOf(listed.paths)
  const found: StaticPagePackageReadiness[] = []
  let reason: NextPackageTruncationReason | undefined = listed.cut
  const isOver: StopSign = () => {
    if (!signal?.aborted && !isPastDeadline()) return false
    reason = 'deadline'
    return true
  }
  for (
    let start = 0;
    start < folders.length;
    start += NEXT_PACKAGE_DISCOVERY_CONCURRENCY
  ) {
    if (isOver()) break
    const chunk = folders.slice(
      start,
      start + NEXT_PACKAGE_DISCOVERY_CONCURRENCY,
    )
    const pages = await Promise.all(
      chunk.map((folder) => readPageFolder(root, folder, isOver)),
    )
    found.push(...pages.filter((page) => page !== undefined))
    if (found.length > NEXT_PACKAGE_DISCOVERY_APP_LIMIT) {
      reason = 'limit'
      break
    }
  }
  const { packageRoot: _root, ...rootPage } =
    found.find(({ packageRoot }) => packageRoot === '.') ?? {}
  return {
    rootIsApp: 'entry' in rootPage,
    ...rootPage,
    packages: found
      .filter(({ packageRoot }) => packageRoot !== '.')
      .slice(0, NEXT_PACKAGE_DISCOVERY_APP_LIMIT),
    packagesTruncated: reason !== undefined,
    ...(reason ? { packagesTruncatedReason: reason } : {}),
  }
}
