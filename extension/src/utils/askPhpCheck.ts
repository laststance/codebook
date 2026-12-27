import type { z } from 'zod'

import {
  PHP_CHECK_MAX_ANSWER_BYTES,
  PHP_CHECK_MEMORY_LIMIT,
  PHP_CHECK_TIMEOUT_MS,
} from '../constants'
import { PHP_CHECK_SCRIPT } from '../phpCheckScriptPath'

import { runRustCommand } from './runRustCommand'

/** A PHP that answers questions before a test runs. */
export type PhpChecker = {
  /** The `php` that starts the test too. */
  php: string
  environment: Readonly<Record<string, string>>
  /** Where the test will start: a version manager's `php` picks the version by the folder it is started in. */
  folder: string
  signal: AbortSignal
  /** How long one answer may take; {@link PHP_CHECK_TIMEOUT_MS} unless a test names its own. */
  timeoutMs?: number
}

/** What stands before the script's one line of JSON; an extension of the learner's may print lines of its own. */
const ANSWER_MARKER = 'codebook-php-check:'

/** Settings under which nothing but the script runs: no file of the learner's or the project's before it, no debugger that connects to an editor. */
const CHECK_SETTINGS = [
  'auto_prepend_file=',
  'auto_append_file=',
  'opcache.enable_cli=0',
  'opcache.preload=',
  'xdebug.mode=off',
  'display_errors=stderr',
  `memory_limit=${PHP_CHECK_MEMORY_LIMIT}`,
].flatMap((setting) => ['-d', setting])

/**
 * Asks one question of `codebook-php-check.php` in a process of its own, bounded in time and output. PHP reads files for it and runs nothing of them.
 *
 * Why it exists: only PHP itself says for certain which settings it reads, how it reads a file, and what a configuration holds; an own reading in TypeScript would differ in the cases that matter for a secret.
 * Called by {@link readPhpInstallation}, {@link readPhpunitSettings}, {@link readPhpTestFile} and {@link findPhpunit}, all before the learner is asked.
 *
 * @param checker - The PHP, its environment and its folder.
 * @param question - What is asked, with the files it is about; `phpArguments` stand before the script, such as `-n`.
 * @param schema - The answer's shape.
 * @returns
 * - `{ answer }`
 * - `{ failure: 'timeout' }` when PHP did not end in its time
 * - `{ failure: 'no-answer', said }` when it ended without one, with the last lines it wrote to its error output
 * @throws The signal's reason when the run was stopped.
 * @example await askPhpCheck(checker, { ask: 'installation' }, schema) // => { answer: { version: '8.5.13', … } }
 */
export async function askPhpCheck<Answer>(
  checker: PhpChecker,
  question: {
    ask: 'installation' | 'settings' | 'test-file' | 'phpunit-script'
    files?: readonly string[]
    phpArguments?: readonly string[]
  },
  schema: z.ZodType<Answer>,
): Promise<
  | { answer: Answer }
  | { failure: 'timeout' }
  | { failure: 'no-answer'; said: string }
> {
  const lines: string[] = []
  const end = await runRustCommand({
    executable: checker.php,
    arguments: [
      ...(question.phpArguments ?? []),
      ...CHECK_SETTINGS,
      PHP_CHECK_SCRIPT,
      question.ask,
      ...(question.files ?? []),
    ],
    cwd: checker.folder,
    environment: checker.environment,
    timeoutMs: checker.timeoutMs ?? PHP_CHECK_TIMEOUT_MS,
    signal: checker.signal,
    maxLineBytes: PHP_CHECK_MAX_ANSWER_BYTES,
    maxStdoutBytes: PHP_CHECK_MAX_ANSWER_BYTES,
    onStdoutLine: (line) => lines.push(line),
  })
  checker.signal.throwIfAborted()
  if (end.ending === 'timeout') return { failure: 'timeout' }
  const line = lines.find((text) => text.startsWith(ANSWER_MARKER))
  const answer = schema.safeParse(answerOf(line))
  return answer.success
    ? { answer: answer.data }
    : { failure: 'no-answer', said: [...lines, ...end.stderrTail].join('\n') }
}

/** Reads the JSON behind the marker; `undefined` for no line and for one that was cut. */
function answerOf(line: string | undefined): unknown {
  try {
    return line && JSON.parse(line.slice(ANSWER_MARKER.length))
  } catch {
    return undefined
  }
}
