/** The operator that joins the statements Codebook may skip: the next one runs only when the one before it succeeded. */
const JOINING_OPERATOR = '&&'

/** A word that is an operator of its own, or ends in `;`, other than {@link JOINING_OPERATOR}: how many statements stand around it, and which of them keep running, cannot be read. */
const OTHER_OPERATOR_WORD = /^(?:\|\|?|&|;.*|.*;)$/

/** Shell commands that change the folder, the variables or the shell itself of the statements after them, so a start without them would not be the script's own. */
const SHELL_STATE_COMMANDS: ReadonlySet<string> = new Set([
  '.',
  'alias',
  'cd',
  'eval',
  'exec',
  'export',
  'popd',
  'pushd',
  'set',
  'source',
  'unset',
])

/** A leading `NAME=value` word of a statement. */
const ASSIGNMENT_WORD = /^[A-Za-z_][A-Za-z0-9_]*=/

/** What {@link splitSkippedStatements} read of a start script. */
type SkippedStatementsReading =
  | {
      accepted: true
      /** The words of the last statement, the one Codebook starts itself. */
      words: string[]
      /** How many statements stand before it. */
      skippedStatements: number
    }
  | { accepted: false; refused: string[] }

/**
 * Describes why a statement before the last `&&` cannot be left out, by grammar words only.
 * Called by {@link splitSkippedStatements} for each of them.
 * @param words - The statement's words.
 * @returns The refused element, or `undefined` when the statement can be skipped.
 * @example describeUnskippable(['cd', 'apps/web']) // => 'the shell command cd before &&'
 */
function describeUnskippable(words: readonly string[]): string | undefined {
  if (words.length === 0) return 'an empty statement before &&'
  const operator = words.find((word) => OTHER_OPERATOR_WORD.test(word))
  if (operator !== undefined)
    return `the operator ${operator.length > 2 ? ';' : operator} before &&`
  const command = commandWordOf(words)
  return command !== undefined && SHELL_STATE_COMMANDS.has(command)
    ? `the shell command ${command} before &&`
    : undefined
}

/** The first word of a statement that is no `NAME=value` assignment. @example commandWordOf(['A=1', 'vp', 'dev']) // => 'vp' */
function commandWordOf(words: readonly string[]): string | undefined {
  return words.find((word) => !ASSIGNMENT_WORD.test(word))
}

/**
 * Splits a start script at its last `&&` when the statement after it starts the server: that statement is what Codebook starts itself, the ones before it are preparation that Codebook skips and counts.
 *
 * Why it exists: Codebook starts the server itself and runs no script, so `node scripts/refresh.mjs && vp dev` can start as `vp dev` when the learner is told that the part before `&&` was skipped. A statement that changes what the last one runs in (`cd`, `export`) or that an unread operator holds (`&`, `|`, `;`) is refused instead. Called by {@link parseViteDevScript} and {@link parseReactScriptsStartScript}.
 * The script is read as words, never run. A quoted `&&` cannot split it wrongly: its closing quote stays in the last statement, whose own grammar refuses quotes.
 *
 * @param words - The script's words.
 * @param serverCommands - The command words that start the adapter's server (`vite`, `vp`).
 * @returns
 * - the last statement's words and `skippedStatements`
 * - the whole script and 0 when it has no `&&` or its last statement starts no such server, so the adapter's own grammar names what it refuses
 * - every refused element otherwise, by grammar word, never by the script's own text
 * @example
 * splitSkippedStatements(['node', 'prepare.mjs', '&&', 'vp', 'dev'], new Set(['vp'])) // => { accepted: true, words: ['vp', 'dev'], skippedStatements: 1 }
 * splitSkippedStatements(['cd', 'web', '&&', 'vite'], new Set(['vite'])) // => { accepted: false, refused: ['the shell command cd before &&'] }
 */
export function splitSkippedStatements(
  words: readonly string[],
  serverCommands: ReadonlySet<string>,
): SkippedStatementsReading {
  const last = words.slice(words.lastIndexOf(JOINING_OPERATOR) + 1)
  if (
    last.length === words.length ||
    !serverCommands.has(commandWordOf(last) ?? '')
  )
    return { accepted: true, words: [...words], skippedStatements: 0 }
  const skipped: string[][] = [[]]
  for (const word of words.slice(0, words.length - last.length - 1))
    if (word === JOINING_OPERATOR) skipped.push([])
    else skipped.at(-1)!.push(word)
  const refused = skipped
    .map(describeUnskippable)
    .filter((description) => description !== undefined)
  return refused.length > 0
    ? { accepted: false, refused: [...new Set(refused)] }
    : { accepted: true, words: last, skippedStatements: skipped.length }
}
