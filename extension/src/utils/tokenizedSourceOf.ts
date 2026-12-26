import type { TokenizedSource } from './functionBodiesOf'
import { lineStartsOf } from './maskedSource'
import { sourceTokensOf } from './sourceTokens'
import { textRegionsOf } from './textRegionsOf'

/**
 * Cuts a source into its tokens, with the places its lines begin at, so its readers ask one thing for both.
 * Called by {@link sourceFlowOf}, {@link sourceLevelsOf} and {@link sourceTypesOf}, once for a source.
 * @param lines - The source's lines.
 * @param path - Its path, whose extension names the language.
 * @returns The source with its tokens.
 * @example
 * tokenizedSourceOf(['run()'], 'src/a.ts').tokens.kinds // => ['word', 'open', 'close']
 */
export function tokenizedSourceOf(
  lines: readonly string[],
  path: string,
): TokenizedSource {
  const text = lines.join('\n')
  return {
    text,
    tokens: sourceTokensOf(text, textRegionsOf(text, path)),
    lineStarts: lineStartsOf(text),
  }
}
