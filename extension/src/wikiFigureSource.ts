import { createHiddenTextCheck } from './utils/createHiddenTextCheck'
import { lineStartsOf } from './utils/maskedSource'
import {
  maskSecretSourceValues,
  secretRangesOf,
} from './utils/maskSecretSourceValues'
import { rangesByLine } from './utils/rangesByLine'
import {
  sourceDecisionsOf,
  type SourceDecision,
} from './utils/sourceDecisionsOf'
import { sourceFlowOf, type SourceFlow } from './utils/sourceFlowOf'
import { sourceTokensOf } from './utils/sourceTokens'
import { textRegionsOf } from './utils/textRegionsOf'

/** A source file as a figure of the Wiki reads it. */
export type FigureSource = {
  /** The lines as the file has them; no figure and no refusal shows them. */
  raw: readonly string[]
  /** The lines as they may be shown, possible secrets hidden: each line that hides something carries the mask, also one that is hidden whole. */
  shown: readonly string[]
  /** Whether words written about the file repeat something it hides. */
  repeatsHidden: (written: string) => boolean
  /** The number of the first line whose hidden part such words repeat. */
  hiddenLineOf: (written: string) => number | undefined
  /** What the lines do to the function they stand in; read once, when a figure asks. */
  flow: () => SourceFlow
  /** Where the lines decide what happens next, for the publisher's second look. */
  decisions: () => SourceDecision[]
}

/**
 * Reads a source file for the figures of a Wiki page: what may be shown of it, what no word may repeat, and how its lines run.
 *
 * Why it is a file of its own: the Wiki's publisher (`skills/codebook/render-wiki.mjs`) runs in the learner's Node and loads this module's bundle, `dist/wikiFigureSource.js`, so figures hide exactly what a Wiki question hides, from one source.
 * Called by the publisher for every file a page's figures cite.
 *
 * @param lines - The file's lines.
 * @param path - Its path, whose extension names the language.
 * @returns The reading.
 * @example
 * const source = readFigureSource(["const token = 'low-entropy'"], 'src/a.ts')
 * source.shown                                // => ['const token = [masked]']
 * source.repeatsHidden('It is low-entropy.')  // => true
 * source.hiddenLineOf('It is low-entropy.')   // => 1
 */
export function readFigureSource(
  lines: readonly string[],
  path: string,
): FigureSource {
  const text = lines.join('\n')
  // Line by line, so a value over several lines leaves no line that looks empty.
  const hidden = rangesByLine(text, secretRangesOf(lines, path))
  const shown = maskSecretSourceValues(lines, path, hidden)
  const hiddenLineOf = createHiddenTextCheck(text, path, hidden, shown)
  let flow: SourceFlow | undefined
  return {
    raw: lines,
    shown,
    repeatsHidden: (written) => hiddenLineOf(written) !== undefined,
    hiddenLineOf,
    flow: () => (flow ??= sourceFlowOf(lines, path)),
    decisions: () =>
      sourceDecisionsOf(
        {
          text,
          tokens: sourceTokensOf(text, textRegionsOf(text, path)),
          lineStarts: lineStartsOf(text),
        },
        path,
      ),
  }
}
