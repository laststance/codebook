/** A part of a word: in double quotes, in single quotes, one escaped character, or without either. */
const PARTS = /"((?:\\.|[^"\\])*)"|'([^']*)'|\\(.)|[^"'\\]+/gs
/** An escaped character of a part in double quotes, or a variable by its name. */
const REFERENCES = /\\(["\\$`])|\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)\})/g
/** What a shell would have to run or work out: `$(…)`, a backtick, `${NAME:-other}`, `$1`, `$?`. */
const SHELL_ONLY = /`|\$[({\d?$!@*#-]/

/** One word of a script as the program receives it. */
type ShellWord = {
  text: string
  /** The variables without a value (`$NAME`), which a shell replaces by nothing. */
  unset: string[]
}

/**
 * Reads one word of a script as a shell hands it to a program: without its quotes, each variable replaced by its value or by nothing.
 *
 * Why it exists: `NODE_OPTIONS="$NODE_OPTIONS --experimental-vm-modules" jest` needs no shell to be understood, and a run without that word could not load the tests.
 * Called by {@link readRunnerCommands} for every word of a command.
 *
 * @param word - The word with its quotes.
 * @param environment - The variables of the run.
 * @returns The word; `undefined` for one that only a shell can read.
 * @example readShellWord('"$PWD/a b.js"', { PWD: '/repo' }) // => { text: '/repo/a b.js', unset: [] }
 * @example readShellWord('$(date)', {}) // => undefined
 */
export function readShellWord(
  word: string,
  environment: Readonly<Record<string, string | undefined>>,
): ShellWord | undefined {
  const unset: string[] = []
  let text = ''
  for (const [part, double, single, escaped] of word.matchAll(PARTS)) {
    // Nothing is replaced in single quotes or behind a backslash.
    if (single !== undefined || escaped !== undefined) {
      text += single ?? escaped
      continue
    }
    const written = double ?? part
    if (SHELL_ONLY.test(written.replace(REFERENCES, ''))) return undefined
    text += written.replace(
      REFERENCES,
      (_reference, literal?: string, name?: string, braced?: string) => {
        if (literal !== undefined) return literal
        const variable = name ?? braced ?? ''
        const value = environment[variable]
        if (value === undefined) unset.push(`$${variable}`)
        return value ?? ''
      },
    )
  }
  return { text, unset }
}
