import { PACKAGE_CDNS } from '../constants'

import { escapeRegExp } from './escapeRegExp'
import { matchCdnPackageUrl } from './matchCdnPackageUrl'
import { readStaticPageHtml } from './readStaticPageHtml'

/** An address on one of {@link PACKAGE_CDNS} inside a script text, quoted or bare. */
const CDN_ADDRESS = new RegExp(
  `https://(?:${[...new Set(PACKAGE_CDNS.map(({ host }) => escapeRegExp(host)))].join('|')})/[^\\s'"\`)<>]+`,
  'g',
)

/**
 * Lists every CDN address a page names, in document order: its `<script src>` values, its import map targets and the addresses inside its inline scripts.
 * Called by {@link findCdnPackageAddresses} and by the run, which tells the learner that a page without `library` loads a published copy.
 * @param html - The entry page's text.
 * @param scriptTexts - The texts of the same-origin script files the page loads (one level), scanned after the page.
 * @returns The distinct addresses.
 * @example findCdnAddresses('<script src="https://unpkg.com/x@1/a.js"></script>') // => ['https://unpkg.com/x@1/a.js']
 * @example findCdnAddresses('<script src="app.js"></script>', ['import "https://unpkg.com/x@1/a.js"']) // => ['https://unpkg.com/x@1/a.js']
 */
export function findCdnAddresses(
  html: string,
  scriptTexts: readonly string[] = [],
): string[] {
  const page = readStaticPageHtml(html)
  const addresses = [
    ...page.scriptSources.filter((source) =>
      new RegExp(CDN_ADDRESS.source).test(source),
    ),
    // An import map may point a bare specifier straight at the CDN copy.
    ...page.importMapTargets.filter((target) =>
      new RegExp(CDN_ADDRESS.source).test(target),
    ),
    ...page.inlineScripts.flatMap((script) =>
      [...script.text.matchAll(CDN_ADDRESS)].map((match) => match[0]),
    ),
    ...scriptTexts.flatMap((text) =>
      [...text.matchAll(CDN_ADDRESS)].map((match) => match[0]),
    ),
  ]
  return [...new Set(addresses)]
}

/**
 * Lists the addresses by which a page takes the declared library from a CDN, in document order.
 *
 * Why it exists: the library stop is sealed before the page runs, so the seal needs to know which packed files the page will load in place of the CDN's; it reads them from the page and its own scripts. Called by the library seal.
 * @param html - The entry page's text.
 * @param packageName - The library's package name.
 * @param scriptTexts - The texts of the same-origin script files the page loads (one level), so an `app.js` that imports the library from a CDN counts.
 * @returns Each distinct address.
 * @example
 * findCdnPackageAddresses('<script type="module">import {a} from "https://esm.sh/lib"</script>', 'lib') // => ['https://esm.sh/lib']
 */
export function findCdnPackageAddresses(
  html: string,
  packageName: string,
  scriptTexts: readonly string[] = [],
): string[] {
  return findCdnAddresses(html, scriptTexts).filter(
    (url) => matchCdnPackageUrl(url, packageName) !== undefined,
  )
}
