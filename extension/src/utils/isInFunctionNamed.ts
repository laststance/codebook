import type { OneBasedLine } from '../domainTypes'

import {
  firstLineOf,
  isNode,
  lastLineOf,
  parsedScriptOf,
  partOf,
  partsOf,
  wordOf,
  type SyntaxNode,
} from './parsedScriptOf'

/** Gives what a statement at the top of a file declares: the function or the variables behind `export`, or the statement itself. */
const declarationsOf = (statement: SyntaxNode): readonly SyntaxNode[] => {
  const declared = partOf(statement, 'declaration') ?? statement
  return declared.type === 'VariableDeclaration'
    ? partsOf(declared, 'declarations')
    : [declared]
}

/**
 * Says whether a line of a file stands in the function of a name that the file declares at its top.
 *
 * Why it exists: Next calls some functions of a page by their name, and in another process than the one that answers the page; a stop there never pauses.
 * Called by {@link missedTurbopackStopWords}.
 * @param text - The file's text.
 * @param place - The file's path, whose extension names its dialect, and the line.
 * @param name - The function's name.
 * @returns `false` also for a file that cannot be read.
 * @example isInFunctionNamed('export async function generateStaticParams() {\n  return []\n}', { path: 'app/[id]/page.tsx', line: 2 }, 'generateStaticParams') // => true
 */
export function isInFunctionNamed(
  text: string,
  { path, line }: { path: string; line: OneBasedLine },
  name: string,
): boolean {
  const program = parsedScriptOf(text, path, 0)
  return partsOf(program, 'body')
    .flatMap(declarationsOf)
    .filter(isNode)
    .some(
      (declared) =>
        wordOf(partOf(declared, 'id'), 'name') === name &&
        firstLineOf(declared) <= line &&
        line <= lastLineOf(declared),
    )
}
