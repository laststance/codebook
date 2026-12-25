import { WIKI_MARKDOWN_DEPTH_LIMIT } from '../constants'

import { CHECKED_MARK } from './wikiAnswerText'
import {
  wikiMarkdownSpans,
  type WikiCitationLink,
  type WikiSpan,
} from './wikiMarkdownSpans'

/** A part of an answer. The page draws these kinds and no other, each from its text. */
export type WikiBlock =
  | { kind: 'paragraph'; spans: WikiSpan[] }
  | { kind: 'heading'; level: number; spans: WikiSpan[] }
  | { kind: 'list'; start?: number; items: WikiBlock[][] }
  | { kind: 'quote'; blocks: WikiBlock[] }
  | { kind: 'code'; text: string }
  | { kind: 'table'; header: WikiSpan[][]; rows: WikiSpan[][][] }

/** What a block is read with. */
type BlockReader = {
  citationOf: (mark: string) => WikiCitationLink | undefined
  /** How many lists and quotes hold the lines. */
  depth: number
}

/** A block and the line after it. */
type ReadBlock = { block: WikiBlock; next: number }

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/
const QUOTE = /^ {0,3}> ?/
const LIST_ITEM = /^( *)([-*+]|\d{1,9}[.)])[ \t]+(?=\S)/

/** Reads a block between two fences; one whose closing fence did not come yet runs to the end. Called by {@link blockAt}. */
function codeAt(
  lines: readonly string[],
  start: number,
): ReadBlock | undefined {
  const fence = FENCE.exec(lines[start]!)?.[1]
  if (!fence) return undefined
  const end = lines.findIndex((line, index) => {
    const closing = index > start ? FENCE.exec(line)?.[1] : undefined
    return (
      closing !== undefined &&
      closing.startsWith(fence) &&
      line.trim() === closing
    )
  })
  const last = end < 0 ? lines.length : end
  return {
    // A mark inside code is no part of it.
    block: {
      kind: 'code',
      text: lines
        .slice(start + 1, last)
        .join('\n')
        .replace(CHECKED_MARK, ''),
    },
    next: last + 1,
  }
}

/** Reads a heading. Called by {@link blockAt}. */
function headingAt(
  lines: readonly string[],
  start: number,
  reader: BlockReader,
): ReadBlock | undefined {
  const [, signs, text] = HEADING.exec(lines[start]!) ?? []
  if (!signs || text === undefined) return undefined
  return {
    block: {
      kind: 'heading',
      level: signs.length,
      spans: wikiMarkdownSpans(text.trim(), reader.citationOf),
    },
    next: start + 1,
  }
}

/** Reads the lines that begin with `>`. Called by {@link blockAt}. */
function quoteAt(
  lines: readonly string[],
  start: number,
  reader: BlockReader,
): ReadBlock | undefined {
  let next = start
  while (next < lines.length && QUOTE.test(lines[next]!)) next++
  if (next === start) return undefined
  const inside = lines.slice(start, next).map((line) => line.replace(QUOTE, ''))
  return {
    block: {
      kind: 'quote',
      blocks: blocksOf(inside, { ...reader, depth: reader.depth + 1 }),
    },
    next,
  }
}

/** Reads the lines of one list item, without its sign and its indentation. Called by {@link listAt}. @returns The lines and the line after them. */
function itemLinesAt(
  lines: readonly string[],
  start: number,
  sign: string,
): { inside: string[]; next: number } {
  const inside = [lines[start]!.slice(sign.length)]
  let next = start + 1
  for (; next < lines.length; next++) {
    const line = lines[next]!
    const indentation = line.length - line.trimStart().length
    const isBlank = !line.trim()
    // A line that is not indented goes on with the item's paragraph, unless a blank line or another item ended it.
    const goesOn =
      indentation >= 2 ||
      (!LIST_ITEM.test(line) && Boolean(lines[next - 1]!.trim()))
    if (!isBlank && !goesOn) break
    if (isBlank && !/^ {2,}\S|^$/.test(lines[next + 1] ?? 'end')) break
    inside.push(line.slice(Math.min(indentation, sign.length)))
  }
  return { inside, next }
}

/** Reads a list with the lists inside its items. Called by {@link blockAt}. */
function listAt(
  lines: readonly string[],
  start: number,
  reader: BlockReader,
): ReadBlock | undefined {
  const first = LIST_ITEM.exec(lines[start]!)
  if (!first) return undefined
  const isOrdered = /\d/.test(first[2]!)
  const items: WikiBlock[][] = []
  let next = start
  while (next < lines.length) {
    const sign = LIST_ITEM.exec(lines[next]!)
    if (!sign) {
      // Blank lines between two items belong to neither.
      if (lines[next]!.trim() || !LIST_ITEM.test(lines[next + 1] ?? '')) break
      next += 1
      continue
    }
    if (/\d/.test(sign[2]!) !== isOrdered) break
    const item = itemLinesAt(lines, next, sign[0])
    items.push(blocksOf(item.inside, { ...reader, depth: reader.depth + 1 }))
    next = item.next
  }
  const start_ = isOrdered ? Number.parseInt(first[2]!, 10) : undefined
  return {
    block: {
      kind: 'list',
      ...(start_ === undefined ? {} : { start: start_ }),
      items,
    },
    next,
  }
}

/** Cuts a table's line into its cells. Called by {@link tableAt}. @example cellsOf('| a | b |') // => ['a', 'b'] */
function cellsOf(line: string): string[] {
  const cells = line.trim().split(/(?<!\\)\|/)
  if (!cells[0]) cells.shift()
  if (cells.length && !cells.at(-1)!.trim()) cells.pop()
  return cells.map((cell) => cell.replaceAll('\\|', '|').trim())
}

/** Reads a table: a line of cells, a line of dashes for each of them, and the lines of cells after it. Called by {@link blockAt}. */
function tableAt(
  lines: readonly string[],
  start: number,
  reader: BlockReader,
): ReadBlock | undefined {
  const dashes = lines[start + 1]
  if (!lines[start]!.includes('|') || !dashes?.includes('-')) return undefined
  const header = cellsOf(lines[start]!)
  const isRuled = cellsOf(dashes).every((cell) => /^:?-+:?$/.test(cell))
  if (!isRuled || cellsOf(dashes).length !== header.length) return undefined
  let next = start + 2
  while (next < lines.length && lines[next]!.includes('|')) next++
  const spansOf = (cell: string): WikiSpan[] =>
    wikiMarkdownSpans(cell, reader.citationOf)
  return {
    block: {
      kind: 'table',
      header: header.map(spansOf),
      rows: lines
        .slice(start + 2, next)
        .map((line) => cellsOf(line).slice(0, header.length).map(spansOf)),
    },
    next,
  }
}

/** Reads the block that begins on a line; `undefined` when a paragraph does. Called by {@link blocksOf}. */
function blockAt(
  lines: readonly string[],
  start: number,
  reader: BlockReader,
): ReadBlock | undefined {
  const isShallow = reader.depth < WIKI_MARKDOWN_DEPTH_LIMIT
  return (
    codeAt(lines, start) ??
    headingAt(lines, start, reader) ??
    (isShallow
      ? (quoteAt(lines, start, reader) ?? listAt(lines, start, reader))
      : undefined) ??
    tableAt(lines, start, reader)
  )
}

/** Tells whether a line ends the paragraph before it. Called by {@link blocksOf}. */
function endsParagraph(lines: readonly string[], index: number): boolean {
  const line = lines[index]!
  return (
    !line.trim() ||
    FENCE.test(line) ||
    HEADING.test(line) ||
    QUOTE.test(line) ||
    /^ *(?:[-*+]|1[.)])[ \t]+\S/.test(line)
  )
}

/** Reads the blocks of some lines. Called by {@link wikiMarkdownBlocks}, and for the lines inside a quote or a list item. */
function blocksOf(lines: readonly string[], reader: BlockReader): WikiBlock[] {
  const blocks: WikiBlock[] = []
  let index = 0
  while (index < lines.length) {
    // A line of dashes alone only parts two paragraphs.
    if (
      !lines[index]!.trim() ||
      /^ {0,3}(?:-{3,}|\*{3})\s*$/.test(lines[index]!)
    ) {
      index += 1
      continue
    }
    const read = blockAt(lines, index, reader)
    if (read) {
      blocks.push(read.block)
      index = read.next
      continue
    }
    const start = index
    index += 1
    while (index < lines.length && !endsParagraph(lines, index)) index++
    blocks.push({
      kind: 'paragraph',
      spans: wikiMarkdownSpans(
        lines
          .slice(start, index)
          .map((line) => line.trim())
          .join('\n'),
        reader.citationOf,
      ),
    })
  }
  return blocks
}

/**
 * Reads the Markdown of an answer into the closed set of blocks a Wiki's page draws: paragraphs, headings, lists, quotes, tables and code.
 *
 * Why no library: the page must never get markup from a model, so a library's HTML would need a sanitizer beside it. Here HTML, links and images are no kind of their own and stay text.
 * Called by {@link wikiTurnViewOf} for each answer the page shows, also one that is still being written.
 *
 * @param text - The model's Markdown with its checked marks.
 * @param citationOf - Gives the link of a mark; a mark without one stays text.
 * @returns The blocks in order. The time grows with the length of the text alone, whatever it repeats.
 * @example wikiMarkdownBlocks('- one\n- two', () => undefined) // => [{ kind: 'list', items: [[…], […]] }]
 */
export function wikiMarkdownBlocks(
  text: string,
  citationOf: (mark: string) => WikiCitationLink | undefined,
): WikiBlock[] {
  return blocksOf(text.split(/\r?\n/), { citationOf, depth: 0 })
}
