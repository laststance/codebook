import { stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

import {
  LARAVEL_SEARCH_ENTRY_LIMIT,
  LARAVEL_SEARCH_FILE_LIMIT,
  LARAVEL_SEARCH_FILE_LIMIT_BYTES,
  LARAVEL_VITE_PLUGIN_PACKAGE,
} from '../constants'

import { filesBelow, type FoundEntry } from './filesBelow'
import { findViteConfigFileName } from './findViteConfigFileName'
import { manifestDeclaresPackage } from './manifestDeclaresPackage'
import { isBladeTemplate } from './phpBlockOfTemplate'
import { readLaravelManifest } from './readLaravelManifest'
import { readTextUpTo } from './readTextUpTo'
import { withoutPhpComments } from './withoutPhpComments'

/** How a template or a class of the project takes its scripts from Vite: the directives, Laravel's class for it, and the theme of an admin panel. `@@vite` shows the directive's name and runs none. */
const USE_OF_VITE =
  /(?<![\w@])@vite(?:ReactRefresh)?\b|\bVite::|\\Vite\b|\bviteTheme\(/

/** What Blade leaves out of a page, and the mark that ends it. */
const BLADE_COMMENT = { part: /\{\{--[\s\S]*?--\}\}/g, end: '--}}' }
/** The beginning of PHP in a template. */
const PHP_TAG = /<\?(?:php\b|=)/i
/** What Blade puts between the tags of PHP. The directive with a bracket is one statement and has no end. */
const PHP_BLOCK = {
  part: /(?<!@)@php\b(?![ \t]*\()([\s\S]*?)@endphp/g,
  end: '@endphp',
}

/** What is not the project's own code, or no code of its pages. */
const FOREIGN_FOLDERS: ReadonlySet<string> = new Set([
  'storage',
  'public',
  'tests',
  'bootstrap/cache',
])

/** Skips what is not the project's own, also in a module of the project that has such a folder itself. Below `views` a folder `vendor` holds no packages: `vendor:publish` puts their templates there for the project to change, and a shop can have pages about its vendors. */
function isForeign(path: string): boolean {
  const name = basename(path)
  if (name === 'vendor') return !dirname(path).split('/').includes('views')
  return (
    FOREIGN_FOLDERS.has(path) || name.startsWith('.') || name === 'node_modules'
  )
}

/**
 * Tells whether the project can have a Vite with laravel-vite-plugin, by which `@vite` finds its files.
 * Called by {@link usesLaravelVite}.
 * @returns `true` when its `package.json` names the plugin or cannot be read, and for every Vite config of its own: one can take the plugin from a file that several applications share.
 */
async function canHavePlugin(folder: string): Promise<boolean> {
  const manifest = await readLaravelManifest(folder)
  return (
    manifest === null ||
    manifestDeclaresPackage(manifest, LARAVEL_VITE_PLUGIN_PACKAGE) ||
    findViteConfigFileName(folder, undefined) !== undefined
  )
}

/** Tells whether a link leads to a folder. */
const isFolder = (path: string): Promise<boolean> =>
  stat(path).then(
    (entry) => entry.isDirectory(),
    () => false,
  )

/** Replaces the parts of a template that have an end. Behind the last end no part can end, and looking for one from every beginning there would take long. */
function replaceParts(
  code: string,
  { part, end }: { part: RegExp; end: string },
  replacement: string,
): string {
  const lastEnd = code.lastIndexOf(end) + end.length
  return code.slice(0, lastEnd).replace(part, replacement) + code.slice(lastEnd)
}

/** Leaves out what never runs: the comments of PHP, and those of Blade in a template. */
function withoutComments(path: string, code: string): string {
  if (!isBladeTemplate(path)) return withoutPhpComments(code)
  const shown = replaceParts(
    replaceParts(code, BLADE_COMMENT, ''),
    PHP_BLOCK,
    '<?php$1?>',
  )
  // A template without PHP of its own is no PHP: an address in it would read as a comment.
  return PHP_TAG.test(shown) ? withoutPhpComments(shown) : shown
}

/** Tells whether a file of PHP names Vite in what runs; also for one that is longer than is read or that cannot be read. */
async function namesVite(folder: string, path: string): Promise<boolean> {
  const code = await readTextUpTo(
    join(folder, path),
    LARAVEL_SEARCH_FILE_LIMIT_BYTES,
  )
  if (code === undefined) return true
  // Most files name it nowhere, and are not taken apart for that.
  return USE_OF_VITE.test(code) && USE_OF_VITE.test(withoutComments(path, code))
}

/** Tells whether a file or a link of the project names Vite, or may for all that can be read of it. Called by {@link usesLaravelVite}. */
async function mayUseVite(
  folder: string,
  { path, isLink }: FoundEntry,
): Promise<boolean> {
  // A linked folder, such as one of templates, is not searched, so nobody knows; a file of another kind says nothing.
  if (!path.endsWith('.php'))
    return isLink && !isForeign(path) && isFolder(join(folder, path))
  return isLink || namesVite(folder, path)
}

/**
 * Tells whether the pages of a Laravel application take their scripts from Vite.
 *
 * Why it exists: every new Laravel application has Vite in its `package.json`, and many never use it: plain pages, Livewire, an API. Such an application needs no Vite for a run, and nothing should speak of one. In doubt it counts as using it: a file that cannot be read, a link, a project of more PHP files, or of more files and folders in all, than are looked at. Whether Codebook can start that Vite is asked later ({@link chooseLaravelScripts}).
 * Called by {@link chooseLaravelScripts} for a run and by {@link readLaravelApplication} for the status. It reads files alone.
 * @param folder - The application's folder.
 * @param options.signal - Ends the search with its reason.
 * @param options.entryLimit - How many files and folders are looked at; {@link LARAVEL_SEARCH_ENTRY_LIMIT} unless a test names its own.
 * @returns `true` when the project can have laravel-vite-plugin and one of its own templates or classes names Vite.
 * @example await usesLaravelVite('/repo') // => false for pages without `@vite`
 */
export async function usesLaravelVite(
  folder: string,
  {
    signal,
    entryLimit = LARAVEL_SEARCH_ENTRY_LIMIT,
  }: { signal?: AbortSignal; entryLimit?: number } = {},
): Promise<boolean> {
  if (!(await canHavePlugin(folder))) return false
  let entries = 0
  let phpFiles = 0
  for await (const entry of filesBelow(folder, isForeign, signal)) {
    entries += 1
    if (entry.path.endsWith('.php')) phpFiles += 1
    if (entries > entryLimit || phpFiles > LARAVEL_SEARCH_FILE_LIMIT)
      return true
    if (!entry.isFolder && (await mayUseVite(folder, entry))) return true
  }
  return false
}
