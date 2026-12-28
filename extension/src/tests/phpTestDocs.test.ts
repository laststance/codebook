import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import {
  PHP_SUPERGLOBALS,
  PHP_TEST_END_FAILURE_CODES,
  PHP_TEST_FAILURE_REASONS,
} from '../constants'
import { ERROR_RECOVERY } from '../errors'
import { phpTestConfigSchema } from '../phpTestConfigSchemas'
import { phpTestHelp } from '../phpTestHelp'

/** Reads a file shipped inside the extension package (`dist/tests` -> package root). */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

const PHP_CODES = [
  'PHP_TEST_SOURCE_REFUSED',
  'PHP_TEST_NOT_CONFIRMED',
  'PHP_TEST_FAILED',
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

// Value: protects=a chat or a learner who reads the reason of a failed PHP test run finds it explained, and a saved replay keeps the same word; fails_when=the recovery texts, the README's table and the words a history keeps list different reasons, or a recovery names no section of the help; no_claim=that the run throws each reason, which its own tests show
test('the recovery texts, the README, the help and the saved replay know the same reasons of a failed PHP test run', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const rowOf = (code: string): string =>
    readme.split('\n').find((line) => line.startsWith(`| \`${code}\``)) ?? ''

  // Act
  const inRecovery = PHP_CODES.map((code) =>
    reasonWordsOf(ERROR_RECOVERY[code]),
  )
  const inReadme = PHP_CODES.map((code) => reasonWordsOf(rowOf(code)))
  const { anchors } = phpTestHelp()

  // Assert
  assert.deepEqual(inReadme, inRecovery)
  // A declined dialog is told by its code alone.
  assert.deepEqual(
    [...new Set(inRecovery.flat()), 'declined'].toSorted(),
    [...PHP_TEST_FAILURE_REASONS].toSorted(),
  )
  assert.deepEqual(PHP_CODES, PHP_TEST_END_FAILURE_CODES)
  assert.ok(rowOf('PHP_TEST_NOT_CONFIRMED').length > 0)
  assert.deepEqual(Object.keys(anchors), PHP_CODES)
  for (const code of PHP_CODES)
    assert.ok(
      anchors[code].endsWith(` See codebook://help/php-test#${code}.`),
      code,
    )
})

// Value: protects=a chat that follows the help writes a declaration the start accepts; fails_when=a required field is missing from the example, or the help forgets to have the learner told and asked; no_claim=that the example's files exist
test('the php-test help carries the declaration schema and an example that names every required field', () => {
  // Arrange
  const help = phpTestHelp()

  // Act
  const example = phpTestConfigSchema.safeParse({
    ...help.configurationExample,
    book: { bookId: 'cart', nodeId: 'total', revision: 1, anchorIndex: 0 },
    source: { ...help.configurationExample.source, hash: 'a'.repeat(64) },
  })

  // Assert
  assert.equal(example.success, true)
  assert.equal(help.sinceApi, '1.73')
  assert.equal(help.limits.runningTimeoutMs, 300_000)
  assert.equal(help.limits.stops, 8)
  assert.match(
    help.walkthrough.join(' '),
    /Read the run resource with `waitSeconds: 45`: .* do not end your turn there and do not wait with a sleep command\./,
  )
  assert.doesNotMatch(JSON.stringify(help), /php-tests\.v1|DBGP|Cycle \d/)
})

// Value: protects=what a learner has to know before a PHP test run stands in the chat's help: what they install, what the test gets and what a look leaves out; fails_when=one of these facts leaves the help; no_claim=that a chat tells it
test('the php-test help names what the learner installs, what the test gets, and what a look does not show', () => {
  // Arrange
  const help = phpTestHelp()
  const facts: Array<[keyof typeof help, string]> = [
    ['prerequisites', "Xdebug and OPcache are the learner's to install"],
    ['prerequisites', 'a run installs nothing'],
    ['environment', "not the editor's whole environment"],
    ['environment', '`.env` files and from phpunit.xml'],
    ['environment', 'With a cached Laravel configuration'],
    ['environment', '`APP_CONFIG_CACHE` in one of these files'],
    ['confirmation', 'the run fails with `binary-changed` and nothing ran'],
    ['test', 'runs all its data sets'],
    ['test', '`phpTest.pause.dataSet` names it'],
    ['test', '(`#[Depends]`) is skipped when it runs alone'],
    ['test', '`counts borrowed books` for `it('],
    ['test', '`a closed library → it lends nothing`'],
    ['test', '`->only()`'],
    ['prerequisites', 'Pest 1, or 2.2.1 or later, installed by Composer'],
    ['stops', '`P\\\\Tests\\\\ShelfTest->{closure:12}`'],
    ['summary', 'no coverage report and no log file'],
    ['stops', 'in a process the test forked (`pcntl_fork`)'],
    ['stops', 'a line that opens a closure of several lines'],
    ['stops', 'a stop behind a `return` is not reached'],
    [
      'stops',
      'on the very line of a stop leaves the stop its first pause; a later pause there is theirs',
    ],
    ['stops', 'A PHP that leaves the process group of the test'],
    ['stops', 'code given to `php -r`'],
    ['stops', 'write no file of the project until the run has ended'],
    [
      'values',
      'One that is not set yet stands in `phpTest.pause.unavailable` alone',
    ],
    ['values', 'a property that only a hook computes'],
    ['values', 'what `__get` would give'],
    ['values', 'the program reads what the hook gives'],
    ['values', 'a lazy object the program has not initialized'],
    ['values', 'less than 1 MB left below its `memory_limit`'],
    ['values', 'With an Xdebug older than 3.3'],
    ['values', 'the one the paused code reads'],
    ['values', 'below a generator that yields from another one'],
    ['sources', '`bootstrap/cache/config.php`'],
    [
      'masking',
      'an argument of a calling closure or in the trace of an exception',
    ],
    ['masking', 'every `.env.<name>`'],
    ['masking', 'the password inside an address such as `DATABASE_URL`'],
    ['masking', 'one shorter than eight characters'],
    [
      'masking',
      'each key in `APP_KEY` and `APP_PREVIOUS_KEYS`, also as the bytes it stands for',
    ],
    [
      'masking',
      "No member of Laravel's `Encrypter` and of its session `Store` is shown.",
    ],
    ['walkthrough', 'a backslash reads doubled there'],
    ['masking', '`SESSION_DRIVER=database`, stays readable'],
    ['stopping', 'further data sets and `tearDownAfterClass` do not run'],
    ['stopping', 'get SIGTERM, and SIGKILL 2 seconds later, before the run'],
    [
      'stopping',
      'stands at a pause runs nothing more while the editor is open',
    ],
    ['limits', '`enforceTimeLimit`'],
    ['limits', 'the test goes on without that limit'],
    ['save', 'keeps the text of an executed source file as it is'],
  ]

  // Act
  const missing = facts.filter(
    ([section, fact]) => !JSON.stringify(help[section]).includes(fact),
  )
  const unnamed = PHP_SUPERGLOBALS.filter(
    (name) => !help.values.join(' ').includes(`\`$${name}\``),
  )

  // Assert
  assert.deepEqual(missing, [])
  assert.deepEqual(unnamed, [])
})

// Value: protects=a learner finds in the shipped README what a PHP test run needs, does to the project, shows and hides; fails_when=a sentence that a behavior of the run rests on leaves it; no_claim=the behavior itself
test('the README describes a PHP test run, its replay and its limits', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const phrases = [
    '## Run a PHP test',
    'API 1.73 is additive: the `php-test` profile',
    'The `php-test` profile (Codebook 0.2.202.0, MCP API 1.73)',
    '- **PHP test replay**: the learning replay of a PHP test run',
    'Both are yours to install',
    'Codebook installs neither',
    'Your `php.ini` stays as it is.',
    'Codebook takes the one of the folder the test starts in (`packageRoot`)',
    '- **A run installs nothing.**',
    '- **You confirm every run.** Before the test starts',
    'Codebook writes nothing into the project; the test does what it does',
    'PHPUnit and Pest are asked for no coverage report and no log file',
    '- **Tests written with Pest.**',
    'the names it has. A test with a dataset runs all its rows',
    'No variable of a chat',
    'so the run is refused until you ran `php artisan config:clear`',
    'which `APP_CONFIG_CACHE` in `phpunit.xml` or an `.env` file names',
    'When that PHP, its files or its settings have changed by the time you answer, nothing runs',
    'When the file of a stop is written after Codebook checked it, nothing starts',
    'the pause names the set that reached the line first',
    'Codebook counts how often it was run over',
    'Your breakpoints take no stop of the chat away',
    "On the very line of a stop the first pause is the chat's, and yours come from then on.",
    'Only one of yours that is switched off or has a condition stands in the way there',
    'one that opens a closure of several lines',
    'A PHP that leaves the process group of the test is not followed',
    'A breakpoint that Xdebug does not take is shown as unverified',
    'they are asked to end, and killed 2 seconds later. If one is still there, `phpTest.cleanupUnconfirmable`',
    '`launch-failed` means PHP was not started, so nothing ran',
    'a row of frames below `vendor/` folds into one line',
    'In what the chat receives of the report, a backslash reads doubled',
    'and a password inside JSON are hidden live as well as in the replay, whatever the variable is called',
    'In a PHP stop these names have no such meaning',
    'Nothing of the program runs because you look at a value.',
    'a property that only a hook computes, what `__get` would give, and the inside of a lazy object',
    'A property with a `get` hook says so too when PHP keeps a value behind it',
    'and when a child class declares that property again',
    'the row `not listed` behind them opens the next ones',
    'A program with less than 1 MB left below its `memory_limit` is not looked at',
    'With an Xdebug older than 3.3',
    'where a generator yields from another one',
    'so do the arguments in the trace of an exception',
    'is the one that the paused code reads',
    'every `.env.<name>` in the folder PHPUnit starts in',
    'the password inside an address such as `DATABASE_URL`',
    "and as the bytes it stands for. No member of Laravel's `Encrypter` and of its session `Store` is shown.",
    'the test goes on without that limit',
    "also Laravel's `bootstrap/cache/config.php`",
    'Every value of eight characters or more of the project',
    'what the program itself marks with `#[\\SensitiveParameter]`',
    '`SESSION_DRIVER=database`, stays readable',
    'Codebook gives no verdict',
    'a program that the test put into a session of its own runs on',
    'so further data sets and `tearDownAfterClass` do not run',
    '- **When the editor is closed by force,** PHP goes on without its debugger',
    'in a project that sets `enforceTimeLimit`',
    '(`#[Depends]`) is skipped when it runs alone',
    'The record keeps the text of an executed source file as it is, on your machine',
    '`Recorded by a newer Codebook; update Codebook to open it.`',
    '- **PHP tests.** A PHP test run also hides',
  ]

  // Act
  const missing = phrases.filter((phrase) => !readme.includes(phrase))

  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=a chat asked about PHP code takes the php-test route, runs neither PHPUnit nor Composer itself and gives no verdict; fails_when=the skill's table or its reference loses one of these rules; no_claim=that a chat model follows them
test('the bundled skill sends a question about PHP code to its profile and tells the chat to let the learner confirm', async () => {
  // Arrange
  const entry = await readPackaged('skills', 'codebook', 'SKILL.md')
  const reference = await readPackaged(
    'skills',
    'codebook',
    'references',
    'test-extension-script-runs.md',
  )
  const paragraphs = [
    '**PHP test runs (API 1.73, macOS and Linux).**',
    'they install it, Codebook does not',
    '`adapters` of that profile in `codebook_status` lists `pest`',
    'the title as the file writes it, or the name a refusal lists',
    'Do not run PHPUnit, Pest, `php` or Composer yourself, and never edit a test or a `php.ini` to make it pause.',
    'tell the learner which test runs, with all its data sets, what it changes',
    'Then read the run with `waitSeconds: 45`, again and again: at `confirming` ask them to answer the dialog, which the chat cannot, and keep reading in the same turn; `PHP_TEST_NOT_CONFIRMED`',
    'and the `dataSet` when it has one',
    'Codebook gives no verdict: quote what',
    'each backslash of it reads doubled there',
    'A path in `phpTest.pause.unavailable` that this reason does not name was not set',
    '**Saving a PHP test run.**',
    'with the `phpTest` fields',
  ]

  // Act
  const missing = paragraphs.filter((text) => !reference.includes(text))

  // Assert
  assert.ok(
    entry.includes(
      '| What PHP code does, through one of its tests (PHPUnit or Pest) | `php-test` | `references/test-extension-script-runs.md` |',
    ),
  )
  assert.deepEqual(missing, [])
})
