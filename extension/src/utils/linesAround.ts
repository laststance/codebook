import type { ZeroBasedLine } from '../domainTypes'

import { indentationOf, type DeclarationSource } from './definitionLinesOf'

/** Goes from a line upwards through the lines beside it and beside each block around it, and through the parameters of those blocks when each stands on a line of its own. Called by {@link lexicalPlaceOf} and {@link ownMemberLinesOf}. */
export function* linesAround(
  { codeLines, lines }: DeclarationSource,
  useLine: number,
): Generator<{ line: ZeroBasedLine; isHead: boolean; isInList: boolean }> {
  let level = indentationOf(lines[useLine]!)
  // Whether the deeper lines above are the parameters of a block around the use, whose head ends with `}) {`.
  let isInList = false
  for (let line = useLine - 1; line >= 0; line--) {
    if (!codeLines[line]!.trim()) continue
    const indentation = indentationOf(lines[line]!)
    if (indentation > level) {
      // What is deeper belongs to a block beside the use, unless it is the head's own list.
      if (isInList) yield { line, isHead: true, isInList }
      continue
    }
    const isAround = indentation < level
    yield { line, isHead: isAround || isInList, isInList: false }
    isInList = isAround && /^\s*[)\]}]/.test(codeLines[line]!)
    level = indentation
  }
}
