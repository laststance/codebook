import { codeOnlyLines } from './codeOnlyLines'
import {
  componentScriptLines,
  isComponentSourcePath,
} from './componentScriptLines'
import { declarationOnLine } from './declarationOnLine'

/**
 * Lists the functions, methods and types a source declares, so the request that chooses files can offer the model names no Wiki page mentions.
 * Why: the editor's model has no tools and sees only the request, so a function that no page names could never be chosen.
 * Called by {@link declaredNamesLineOf} for each source the request offers.
 * The rule reads line by line ({@link declarationOnLine}), so of a line with two declarations only the first counts. Of a `.svelte`, `.vue` or `.astro` component only the scripts are read, never the template or the styles.
 * @param lines - The source's lines.
 * @param path - The source's path, which names its language.
 * @returns The declared names in source order, each once, with their case kept.
 * @example
 * declaredNamesOf(['class Cart:', '    def add(self, item):', '        rows = 5'], 'cart.py') // => ['Cart', 'add']
 */
export function declaredNamesOf(
  lines: readonly string[],
  path: string,
): string[] {
  const codeLines = isComponentSourcePath(path)
    ? componentScriptLines(lines, path).map(({ text }) => text)
    : codeOnlyLines(lines, path)
  const names = codeLines.flatMap((line, index) => {
    const declared = declarationOnLine(line, path, codeLines[index + 1])
    return declared?.isUnit ? [declared.name] : []
  })
  return [...new Set(names)]
}
