import { textRegionsOf } from './textRegionsOf'

/** Code inside a text: `${name}` of a template, `\(name)` of Swift; or any other character of the line. */
const CODE_IN_TEXT = /\$\{([^{}\n]*)\}|\\\(([^()\n]*)\)|[^\n]/g

/** Keeps of a text only the code it holds. @example codeInText('${ROWS} rows') // => ' ROWS ' and blanks */
function codeInText(text: string): string {
  return text.replace(
    CODE_IN_TEXT,
    (_character, template?: string, swift?: string) =>
      ` ${template ?? swift ?? ''} `,
  )
}

/**
 * Gives a source's lines without their comments and texts in quotes, so a name in them is taken for no code. The quotes stay, and so does the code inside a text (`${VISIBLE_ROWS}`).
 * Called by {@link quotedNamesOf} and {@link declarationSourceOf}, which look for the names a line of code uses.
 * @param lines - The source's lines.
 * @param path - Its path, which names the language.
 * @returns As many lines, each at its own index; places within a line are not kept.
 * @example
 * codeOnlyLines(["run('a') // LIMIT", 'say(`${ROWS} rows`)'], 'src/a.ts') // => ["run('  ')  ", 'say(` ROWS  `)'] up to blanks
 */
export function codeOnlyLines(
  lines: readonly string[],
  path: string,
): string[] {
  const text = lines.join('\n')
  const pieces: string[] = []
  let copiedUpTo = 0
  for (const { start, end, kind } of textRegionsOf(text, path)) {
    if (kind === 'regex') continue
    pieces.push(
      text.slice(copiedUpTo, start),
      kind === 'comment'
        ? text.slice(start, end).replace(/[^\n]+/g, ' ')
        : `"${codeInText(text.slice(start + 1, end - 1))}"`,
    )
    copiedUpTo = end
  }
  pieces.push(text.slice(copiedUpTo))
  return pieces.join('').split('\n')
}
