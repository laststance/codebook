import { basename, isAbsolute } from 'node:path'

/** The Bash a script's first line names. */
type BashFirstLine = {
  /** An absolute path, or `bash` alone, which `env` looks up on the `PATH` of the run. */
  interpreter: string
  /** The options after it, as `-e` in `#!/bin/bash -e`. */
  options: string[]
}

/** Single-letter options that leave the debugger's trap, the output and the script's text as they are. */
const PLAIN_OPTIONS = /^-[aefhkmuBCEH]+$/
/** The long names of the same options, after `-o`. */
const PLAIN_OPTION_NAMES: ReadonlySet<string> = new Set([
  'allexport',
  'braceexpand',
  'errexit',
  'errtrace',
  'hashall',
  'monitor',
  'noclobber',
  'noglob',
  'nounset',
  'pipefail',
])

/** Splits `/usr/bin/env -S bash -e` into Bash and its options; the words as they are for any other program. */
function wordsAfterEnv(words: string[]): string[] {
  if (basename(words[0] ?? '') !== 'env') return words
  return words.slice(words[1] === '-S' ? 2 : 1)
}

/** The first option Codebook cannot run a script with. */
function refusedOption(options: readonly string[]): string | undefined {
  return options.find((option, index) => {
    if (option === '-o')
      return !PLAIN_OPTION_NAMES.has(options[index + 1] ?? '')
    if (options[index - 1] === '-o') return false
    return !PLAIN_OPTIONS.test(option)
  })
}

/**
 * Reads which Bash a script asks for, from its first line.
 *
 * Why it exists: Codebook starts the script as the system would, but only Bash 3.2 and later has the trap the debugger stands on, and `sh`, `--posix` and `-p` ignore the file it is loaded through.
 * Called by {@link planBashScriptExecution} before the learner is asked.
 *
 * @param firstLine - The script's first line.
 * @returns The interpreter and its options, or `refusal`: the end of a sentence that begins with the file.
 * @example readBashFirstLine('#!/usr/bin/env bash') // => { interpreter: 'bash', options: [] }
 * @example readBashFirstLine('#!/bin/sh') // => { refusal: 'starts with "#!/bin/sh", which names sh. …' }
 */
export function readBashFirstLine(
  firstLine: string,
): BashFirstLine | { refusal: string } {
  const line = firstLine.trim()
  if (!line.startsWith('#!'))
    return {
      refusal:
        'has no first line that names Bash, such as "#!/bin/bash". Codebook runs a script with the Bash its first line names',
    }
  const [interpreter = '', ...options] = wordsAfterEnv(
    line.slice(2).trim().split(/\s+/),
  )
  const isFound = interpreter === 'bash' || isAbsolute(interpreter)
  if (basename(interpreter) !== 'bash' || !isFound)
    return {
      refusal: `starts with "${line}", which names ${basename(interpreter) || 'no program'}. Codebook pauses scripts of Bash 3.2 or later only, named by a path or by env`,
    }
  const refused = refusedOption(options)
  if (refused !== undefined)
    return {
      refusal: `starts with "${line}". Codebook cannot pause a script that Bash runs with "${refused}"`,
    }
  return { interpreter, options }
}
