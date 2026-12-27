import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { bashScriptConfigSchema } from '../bashScriptConfigSchemas'
import { bashScriptHelp } from '../bashScriptHelp'
import {
  BASH_SCRIPT_END_FAILURE_CODES,
  BASH_SCRIPT_FAILURE_REASONS,
} from '../constants'
import { ERROR_RECOVERY } from '../errors'

/** Reads a file shipped inside the extension package (`dist/tests` -> package root). */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

const BASH_CODES = [
  'BASH_SCRIPT_SOURCE_REFUSED',
  'BASH_SCRIPT_NOT_CONFIRMED',
  'BASH_SCRIPT_FAILED',
] as const

/** Every `details.reason` word a text lists after `details.reason`. */
function reasonWordsOf(text: string): string[] {
  const clause = /\((?:`?details\.reason`?): ([^)]+)\)/.exec(text)?.[1] ?? ''
  return clause
    .replaceAll('`', '')
    .split(/,\s*(?:or\s+)?|\s+or\s+/)
    .map((word) => word.trim())
    .filter((word) => word !== '')
}

/** The compiled modules that throw the reasons of a `bash-script` run. */
const BASH_SCRIPT_RUN_MODULES = [
  'lldbDebugAdapter.js',
  'vscodeRustLldbDebugger.js',
  'ownedLldbRunBase.js',
  'ownedBashScriptRun.js',
  'service.js',
  'utils/planBashScriptExecution.js',
  'utils/verifyRustBinCwd.js',
  'utils/formatRustBinArgsForModal.js',
  'utils/rustRunShared.js',
]

// Protects: a chat or a learner who reads a reason of a failed Bash run finds it explained, and a saved replay keeps the same word.
test('the recovery texts, the README and the saved replay know the same reasons of a failed Bash script run, and the run produces each of them', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const modules = await Promise.all(
    BASH_SCRIPT_RUN_MODULES.map((file) => readPackaged('dist', file)),
  )
  const produced = modules.join('\n')
  const rowOf = (code: string): string =>
    readme.split('\n').find((line) => line.startsWith(`| \`${code}\``)) ?? ''

  // Act
  const inRecovery = BASH_CODES.map((code) =>
    reasonWordsOf(ERROR_RECOVERY[code]),
  )
  const inReadme = BASH_CODES.map((code) => reasonWordsOf(rowOf(code)))
  const words = [...new Set(inRecovery.flat())]
  // A declined dialog is told by its code alone.
  const recorded = [...words, 'declined']

  // Assert
  assert.deepEqual(inReadme, inRecovery)
  assert.deepEqual(
    recorded.toSorted(),
    [...BASH_SCRIPT_FAILURE_REASONS].toSorted(),
  )
  assert.deepEqual(BASH_CODES, BASH_SCRIPT_END_FAILURE_CODES)
  assert.deepEqual(
    words.filter((word) => !produced.includes(`'${word}'`)),
    [],
  )
  assert.ok(rowOf('BASH_SCRIPT_NOT_CONFIRMED').length > 0)
})

// Protects: a chat that follows the help can write a declaration the start accepts.
test('the bash-script help carries the declaration schema and an example that names every required field', () => {
  // Arrange
  const help = bashScriptHelp()

  // Act
  const example = bashScriptConfigSchema.safeParse({
    ...help.configurationExample,
    book: { bookId: 'tools', nodeId: 'check', revision: 1, anchorIndex: 0 },
    source: { ...help.configurationExample.source, hash: 'a'.repeat(64) },
  })

  // Assert
  assert.equal(example.success, true)
  assert.equal(help.sinceApi, '1.64')
  assert.equal(help.limits.runningTimeoutMs, 120_000)
  assert.equal(help.limits.stops, 8)
  assert.match(
    help.confirmation.join(' '),
    /tell the learner what this run changes/,
  )
  assert.match(
    help.walkthrough.join(' '),
    /Read the run resource with `waitSeconds: 45`: .* do not end your turn there and do not wait with a sleep command\./,
  )
  assert.doesNotMatch(
    JSON.stringify(help),
    /desktop-walkthrough|scripts\/dw|bash-scripts\.v1|Cycle \d/,
  )
})

// Protects: a learner finds what a Bash run does to their project, where it pauses and what it cannot do, in the README the package ships.
test('the README describes a Bash script run, its replay and its limits', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const phrases = [
    '## Run a Bash script',
    'API 1.64 is additive: the `bash-script` profile',
    'The `bash-script` profile (Codebook 0.2.195.0, MCP API 1.64)',
    'and a password inside the JSON of an answer are hidden live as well as in the replay',
    '`beforeContinuing` stands at the stops of these runs as well.',
    'The bundled skill (since 1.1.12) sends a question about a Bash script to this profile and opens no Study pane for it.',
    'The script starts under the name your project uses for it (its `$0`), as you would type it: `./check.sh` when it lies in the folder of the run, else its path from there. The name may be a link; if it leads to another file, or the file was written, after you were asked, nothing starts.',
    '- **Bash script replay**: the learning replay of a Bash script run',
    '- **You confirm every run.** Before the script starts',
    'it may change files, databases or remote services',
    'Codebook writes nothing into your repository',
    'Codebook never asks the shell for its value',
    'Step Over, Step Into, Step Out and Continue work at every pause.',
    'your steps end with that subshell, and the script runs on to its next breakpoint',
    "the Debug Console why, also when the step runs on to the script's end",
    'Stop, at a pause or while the script runs, ends it as `kill` from a terminal ends the script and everything it started',
    "is up to the script's own traps",
    'A paused script that goes on does so half a second after Stop.',
    "In a handler that runs at a pause, a few things are the debugger's and not the script's: `${PIPESTATUS[@]}`, descriptor 210, in Bash 3.2 `$LINENO`, and in rare cases on Linux the `$?` that a `TERM` trap finds; also `$_` and descriptors 211 and 212 when another signal than a Stop's runs it, when the script has a function named `exec`, or when the connection a Stop needs cannot be opened.",
    'What is left after 5 seconds is killed',
    'After `unset LINENO` or, in a function, `unset FUNCNAME` nobody knows which line runs',
    'Pause and commands in the Debug Console answer with a sentence',
    'A script that another one starts as its own process is not paused',
    'A background job that still runs when the script ends is ended with it, so its later lines never run; when that happens during a step of yours, the Debug Console says so.',
    'sets a `DEBUG`, `RETURN` or `CHLD` trap, turns on `set -x`, or reads `$-`',
    '`set -k`, `extdebug`, POSIX mode, `enable -n`, a limit of fewer than 213 open files (`ulimit -n 128`)',
    'Codebook then says that nobody knows how far its `EXIT` trap came',
    'when the script read two files or two versions of one under the same name (`. ./env.sh` in two folders) or may have done so',
    'A text that only mentions such a command, as in `echo "use set -x"`, is refused too, and the refusal shows that text.',
    'Outside a function **Script variables** stands open instead of the locals',
    '**Shell** also shows `$0`, `BASH_SOURCE`, `FUNCNAME`, `BASH_LINENO` and `LINENO` as the script itself reads them at that line',
    'A name reference (`local -n item=files`) shows as `refers to files`; Codebook does not follow it',
    'the chat reads the run with `waitSeconds: 45` and goes on as soon as you answered and the script pauses or ends',
    "Codebook pauses at a line only when two things are certain: the command is that line's command, and the file holds the text Bash read.",
    '**Known limits:** nobody sees which files a trap handler reads.',
    'Once the script has set a handler for a signal or an error (`trap … INT`, `trap … ERR`), it is therefore not paused in a file it sources by a relative name (`. ./lib.sh`)',
    'A handler for `EXIT` alone does not count, because it runs last',
    'A calling function whose file or line is not proven shows its name and line without a file.',
    'can show a stop in the wrong file, and so can a script that swaps its own files while it runs',
    "Stop in the debugger's toolbar ends the run as stopped by you (`bashScript.stoppedBy`), never as the script's own exit",
    'they are asked to end, and killed 2 seconds later. The run reads as ended only after that.',
    '`bashScript.cleanupUnconfirmable` names its process group',
  ]

  // Act
  const missing = phrases.filter((phrase) => !readme.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
})

// Protects: a chat asked about a script takes the bash-script route, never runs or edits the script itself, and the skill entry stays small enough to load and to deploy.
test('the bundled skill sends a Bash script to its profile and tells the chat to let the learner confirm', async () => {
  // Arrange
  const entry = await readPackaged('skills', 'codebook', 'SKILL.md')
  const reference = await readPackaged(
    'skills',
    'codebook',
    'references',
    'test-extension-script-runs.md',
  )
  const paragraphs = [
    '**Bash script runs (API 1.64, macOS and Linux).**',
    'reads a long one only with `startLine` and `endLine`',
    'Never run the script yourself, and never edit it to make it pause.',
    'tell the learner what the script changes with these arguments, and that the editor will ask them to confirm',
    'explain it from source, as not observed',
    '**Saving a Bash script run.**',
    'Then read the run with `waitSeconds: 45`, again and again: at `confirming` ask them to answer the dialog, which the chat cannot, and keep reading in the same turn; `BASH_SCRIPT_NOT_CONFIRMED`',
  ]

  // Act
  const missing = paragraphs.filter((text) => !reference.includes(text))

  // Assert
  assert.ok(
    entry.includes(
      '| What a Bash script of the repository does | `bash-script` | `references/test-extension-script-runs.md` |',
    ),
  )
  assert.ok(Buffer.byteLength(entry) < 9_000)
  assert.deepEqual(missing, [])
})

// Protects: a learner can click a breakpoint in a Bash or a PHP file; the editor offers the gutter only for the languages an installed extension names.
test('the extension contributes breakpoints in shell and PHP files and its own debug types', async () => {
  // Act
  const { contributes } = JSON.parse(await readPackaged('package.json'))

  // Assert
  assert.deepEqual(contributes.breakpoints, [
    { language: 'shellscript' },
    { language: 'php' },
  ])
  assert.deepEqual(
    contributes.debuggers.map(({ type }: { type: string }) => type),
    ['codebook-replay', 'codebook-lldb', 'codebook-bash', 'codebook-php'],
  )
})
