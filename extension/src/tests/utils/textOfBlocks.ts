import type { WikiBlock } from '../../utils/wikiMarkdownBlocks'
import type { WikiSpan } from '../../utils/wikiMarkdownSpans'

/** The text of a line, with a citation's label where its link stands. */
const textOfSpans = (spans: readonly WikiSpan[]): string =>
  spans
    .map((span) =>
      'citation' in span ? `‹${span.citation.label}›` : span.text,
    )
    .join('')

/**
 * Reads the blocks of an answer as a learner reads them, one line for each paragraph, item, row or block of code.
 * @param blocks - The blocks of a turn's view.
 * @returns The text; a citation as `‹a.ts:3›`.
 * @example textOfBlocks([{ kind: 'paragraph', spans: [{ text: 'Yes.' }] }]) // => 'Yes.'
 */
export function textOfBlocks(blocks: readonly WikiBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case 'paragraph':
        case 'heading':
          return textOfSpans(block.spans)
        case 'list':
          return block.items.map(textOfBlocks).join('\n')
        case 'quote':
          return textOfBlocks(block.blocks)
        case 'code':
          return block.text
        case 'table':
          return [block.header, ...block.rows]
            .map((cells) => cells.map(textOfSpans).join(' | '))
            .join('\n')
      }
    })
    .join('\n')
}
