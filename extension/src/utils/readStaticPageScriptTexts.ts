import { realpath } from 'node:fs/promises'
import { posix } from 'node:path'

import { STATIC_PAGE_SCRIPTS_LIMIT_BYTES } from '../constants'

import { readRepositoryBuildText } from './readRepositoryBuildText'
import { readStaticPageHtml } from './readStaticPageHtml'
import { resolveStaticPageScriptPath } from './resolveStaticPageScriptPath'

/** The texts of a page's own scripts, and the scripts that were not read. */
type StaticPageScriptTexts = Readonly<{
  texts: readonly string[]
  /** The scripts left out, by their path in the page folder: they lie past {@link STATIC_PAGE_SCRIPTS_LIMIT_BYTES}, are reached through a link, or cannot be read. */
  unread: readonly string[]
}>

/**
 * Reads script files of a page folder, as many as fit {@link STATIC_PAGE_SCRIPTS_LIMIT_BYTES} together.
 *
 * Why it exists: whether a page needs a bundler, and whether it takes the declared library from a CDN, stands in its own scripts as well as in its text; both questions read the same scripts. Called by {@link judgeStaticPage} and {@link readStaticPageScriptTexts}.
 * @param root - The page folder's real path.
 * @param files - The scripts, by their path in the folder, in document order.
 * @returns The texts in that order, and the scripts that were not read; a later script that still fits is read.
 * @example await readScriptFiles('/repo/examples/page', ['app.js']) // => { texts: ['import …'], unread: [] }
 */
export async function readScriptFiles(
  root: string,
  files: readonly string[],
): Promise<StaticPageScriptTexts> {
  const texts: string[] = []
  const unread: string[] = []
  let bytesLeft = STATIC_PAGE_SCRIPTS_LIMIT_BYTES
  for (const file of new Set(files)) {
    const text = await readRepositoryBuildText(root, file, bytesLeft).catch(
      () => undefined,
    )
    if (text === undefined) unread.push(file)
    else {
      texts.push(text)
      bytesLeft -= Buffer.byteLength(text)
    }
  }
  return { texts, unread }
}

/**
 * Reads the texts of the same-origin script files an entry page names (one level, as readiness does).
 *
 * Why it exists: a page whose `app.js` imports the library from a CDN names no CDN address in its own text, so the library seal must read the scripts too. Called by the `static-page` adapter's library seal and by the run's note about published copies.
 * @param folder - The page folder's path.
 * @param entry - The entry file relative to the folder, forward slashes.
 * @param html - The entry page's text.
 * @returns The texts and the scripts not read ({@link readScriptFiles}); a remote script is in neither.
 * @example await readStaticPageScriptTexts('/repo/examples/page', 'index.html', '<script src="app.js"></script>') // => { texts: ['import …'], unread: [] }
 */
export async function readStaticPageScriptTexts(
  folder: string,
  entry: string,
  html: string,
): Promise<StaticPageScriptTexts> {
  const entryFolder = posix.dirname(entry)
  const { scriptSources, baseHref } = readStaticPageHtml(html)
  const files = scriptSources.flatMap(
    (source) =>
      resolveStaticPageScriptPath(source, entryFolder, baseHref) ?? [],
  )
  return readScriptFiles(await realpath(folder), files)
}
