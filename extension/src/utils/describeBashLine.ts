import type { OneBasedLine } from '../domainTypes'

import type { BashLine } from './scanBashLines'

/** What to declare instead when no single line can be named. */
const USE_ANOTHER_LINE = 'Use a line that holds a command'

/** Why a line without a command cannot hold a stop, and what to declare instead. */
const NO_COMMAND: Readonly<
  Record<Extract<BashLine, { kind: 'none' }>['reason'], string>
> = {
  blank: `is empty. ${USE_ANOTHER_LINE}`,
  comment: `is a comment. ${USE_ANOTHER_LINE}`,
  keyword: `holds only a keyword such as fi, done, else or a bracket, which Bash does not run as a command. ${USE_ANOTHER_LINE}`,
  'function-name':
    'only names a function. Use the first command inside the function',
  'case-pattern':
    'holds only a case pattern. Use the first command below the pattern',
}

/** Why a line inside another command cannot hold a stop; `{first}` is that command's line. */
const INSIDE: Readonly<
  Record<Extract<BashLine, { kind: 'inside' }>['part'], string>
> = {
  command: 'is part of the command that begins on line {first}',
  'here-document':
    'is text of the here-document that the command on line {first} reads',
  substitution:
    'stands inside the $( … ) or <( … ) of several lines that begins with the command on line {first}, where Bash gives wrong line numbers',
}

/** What to declare instead of a line inside a command; `{first}` is that command's line, when it can hold a stop itself. */
function useInstead(
  part: Extract<BashLine, { kind: 'inside' }>['part'],
  isFirstPausing: boolean,
): string {
  // The here-document of `done <<E` belongs to a loop that began above.
  if (!isFirstPausing) return USE_ANOTHER_LINE
  return part === 'substitution'
    ? 'Use line {first}, or a line of a function that is called there'
    : 'Use line {first}'
}

/**
 * Says why Codebook cannot pause on a line of a Bash file, with the line to use instead.
 * Called by {@link planBashScriptExecution} for a declared stop, and by {@link BashDebugServer} for a breakpoint of the learner.
 * @param line - The line's number, from 1.
 * @param lines - What {@link scanBashLines} says about the file's lines.
 * @returns The end of a sentence that begins with the line, or `undefined` when a command begins there.
 * @example describeBashLine(1, [{ kind: 'none', reason: 'comment' }]) // => 'line 1 is a comment. Use a line that holds a command'
 */
export function describeBashLine(
  line: OneBasedLine,
  lines: readonly BashLine[],
): string | undefined {
  const scanned = lines[line - 1]
  if (!scanned) return `line ${line} is past the end of the file`
  if (scanned.kind === 'command') return undefined
  if (scanned.kind === 'none')
    return `line ${line} ${NO_COMMAND[scanned.reason]}`
  const { part, firstLine } = scanned
  const isFirstPausing = lines[firstLine - 1]?.kind === 'command'
  const sentences = `${INSIDE[part]}. ${useInstead(part, isFirstPausing)}`
  return `line ${line} ${sentences.replaceAll('{first}', String(firstLine))}`
}
