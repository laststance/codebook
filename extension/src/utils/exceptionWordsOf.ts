import type * as Parse5 from 'parse5' with { 'resolution-mode': 'import' }

import { ERROR_PAGE_WORDS_MAX_CHARS } from '../constants'

import { cutToSavedTextLimit } from './cutToSavedTextLimit'
import {
  databaseStateOf,
  quotesDatabase,
  withoutQueryValues,
} from './withoutQueryValues'

// Node24 can load this ESM package synchronously; the VSIX build bundles it as CJS.
const { parse }: typeof Parse5 = require('parse5')

type PageNode = Parse5.DefaultTreeAdapterMap['node']

/** Lists a page's nodes in document order. @example [...nodesOf(parse('<h1>a</h1>'))].length // => 6 */
function* nodesOf(node: PageNode): Generator<PageNode> {
  yield node
  if ('childNodes' in node)
    for (const child of node.childNodes) yield* nodesOf(child)
}

/** Lists the texts of an element, each as long as nothing else of the page stands in it. */
function textsOf(element: PageNode): string[] {
  return [...nodesOf(element)].flatMap((node) =>
    node.nodeName === '#text' && 'value' in node ? [node.value] : [],
  )
}

/** Gives what may be told of an element's texts. A secret is looked for in all of them together, however the page's elements part it. Called by {@link exceptionWordsOf}. */
function toldOf(
  texts: readonly string[],
  mask: (text: string) => string,
): string {
  const whole = texts.join('')
  // Laravel's own page has the message in one text. The blanks beside it go along, since a secret can end in one.
  if (texts.filter((text) => text.trim() !== '').length === 1)
    return withoutQueryValues(whole, mask)
  // A page that lays a database's words out in elements can put the row anywhere.
  if (quotesDatabase(whole)) return databaseStateOf(whole)
  const hidden = mask(whole)
  // Where nothing is hidden, words that the page's elements part stay apart.
  return hidden === whole ? texts.join(' ') : hidden
}

/**
 * Reads what an error page of the application says happened: its first heading, and the first paragraph after it.
 *
 * Why it exists: Codebook keeps no picture of such a page, so the learner has to read here what it would have shown. Laravel's own page names the exception's class in the heading and its message in the paragraph (read in 13.41); a page of the project says its own words there. Of a database's words the line is told that says what failed ({@link withoutQueryValues}), and nothing of a paragraph behind them. Called by {@link ErrorPages} and {@link EntryDocument}.
 * @param html - The answer's body.
 * @param mask - Hides the run's secrets. It sees each text whole, before anything else happens to it: the half of a secret, or one whose blanks were put together, looks like none.
 * @returns The two texts, hidden, each on one line and cut at {@link ERROR_PAGE_WORDS_MAX_CHARS} characters; an empty list for a page without a heading, such as the one of `dd()`.
 * @example exceptionWordsOf('<h1>RuntimeException</h1><p>No order.</p>', mask) // => ['RuntimeException', 'No order.']
 */
export function exceptionWordsOf(
  html: string,
  mask: (text: string) => string,
): string[] {
  const nodes = [...nodesOf(parse(html))]
  const headingAt = nodes.findIndex(({ nodeName }) => nodeName === 'h1')
  if (headingAt === -1) return []
  const paragraph = nodes
    .slice(headingAt)
    .find(({ nodeName }) => nodeName === 'p')
  const elements = [nodes[headingAt]!, ...(paragraph ? [paragraph] : [])].map(
    textsOf,
  )
  const databaseAt = elements.findIndex((texts) =>
    quotesDatabase(texts.join('')),
  )
  // Behind a database's words the row can go on that it quotes.
  const readable =
    databaseAt === -1 ? elements : elements.slice(0, databaseAt + 1)
  return readable
    .map((texts) => toldOf(texts, mask).replaceAll(/\s+/g, ' ').trim())
    .map((text) =>
      cutToSavedTextLimit(mask(text), ERROR_PAGE_WORDS_MAX_CHARS, ''),
    )
    .filter((text) => text !== '')
}
