import { z } from 'zod'

import {
  API_VERSION,
  CONFIGURED_OBSERVATION_LIMIT,
  OPEN_SAVED_REPLAY_HELP,
  PHP_MINIMUM_VERSION,
  PHP_READ_PAGE_MEMBERS,
  PHP_READ_TEXT_LIMIT_BYTES,
  PHP_REPLAY_TOP_FRAMES,
  PHP_SUPERGLOBALS,
  PHP_TEST_API,
  PHP_TEST_PROFILE,
  PHP_TEST_RUN_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  SOURCE_RANGE_MAX_LINES,
  XDEBUG_INSTALL_PAGE,
} from './constants'
import { ERROR_RECOVERY } from './errors'
import { phpTestConfigSchema } from './phpTestConfigSchemas'
import { citableEventsHelp } from './utils/citableEventsHelp'
import { PHP_STOP_NOT_REACHED_NOTE } from './utils/describePhpTestEnd'
import { sourceLimitBytesOf } from './utils/isShellSource'

/** Builds the `save` section: what is recorded, when a replay is complete, and how the chat saves its explanation. */
function phpTestSaveHelp() {
  return {
    summary:
      'A confirmed php-test run is saved as a PHP test replay: recording starts after the learner confirmed, the history seals when PHPUnit ends, the run fails or is stopped, the chat saves its explanation through codebook_explain_node_history, and the learner keeps it with Save learning replay. Opening the replay runs nothing.',
    requires: `codebook_status reports API ${PHP_TEST_API} or later.`,
    recorded: [
      "The test's file, class and method, the folder PHPUnit started in, the expected exit code, and the versions of PHP, Xdebug and PHPUnit.",
      "PHPUnit's output on both channels, with secrets masked and private folders hidden.",
      `At each declared stop: the executed source, the data set, what the article asks for, \`$this\` and the other locals of the paused function, and the call stack: its first ${PHP_REPLAY_TOP_FRAMES} frames, and below them those of the project's own code. A caller keeps its name, file and line, no values.`,
      'The end: the exit code beside the expected one; or that the run failed, or that the learner or Codebook stopped it.',
      'The journal keeps the text of an executed source file as it is, on this machine. A secret that somebody wrote into the project’s code stands there as it stands in the project.',
    ],
    complete:
      'A replay is complete when every declared stop was reached with its source and values, PHPUnit ended by itself, and phpTest.captureMissing is empty. An exit code other than the expected one is an observed result.',
    route: [
      'Explain each stop in the chat while the run is paused there.',
      'Once the run reads ended, stopped or failed, read phpTest.history: unavailable or failed saves nothing.',
      citableEventsHelp('phpTest.historyUri', 'every stop and the end'),
      'Call codebook_explain_node_history with expectedRevision 0 (or the current revision), citing every explained stop (with its sourceHash), the end, and any output you rely on (with its channel).',
      "Say that the replay is saved only when phpTest.learningCoverage is complete and phpTest.captureMissing is empty; else name each missing part. Never mark the learner's understanding.",
      `Tell the learner that Save learning replay in the status bar keeps the replay. ${OPEN_SAVED_REPLAY_HELP}`,
    ],
  }
}

/**
 * Builds the `codebook://help/php-test` resource.
 * Called by `readResource`.
 * @returns The help as data.
 * @example phpTestHelp().profile // => 'php-test'
 */
export function phpTestHelp() {
  return {
    apiVersion: API_VERSION,
    sinceApi: PHP_TEST_API,
    profile: PHP_TEST_PROFILE,
    adapter: 'phpunit',
    configurationSchema: z.toJSONSchema(phpTestConfigSchema, { io: 'input' }),
    summary:
      "Runs one PHPUnit test of the repository, named by its file and method, with the project's own PHPUnit and the learner's PHP. After the learner confirms, Codebook's own `codebook-php` debugger pauses it through Xdebug at the declared lines: in the test, and in the code of this repository that it calls. PHPUnit's report and exit code stay as they are without the debugger; Codebook only asks for no coverage report and no log file, since one of a single test would replace the project's, and for the reason of a skipped test. Codebook writes nothing into the project and changes no php.ini; the test does whatever it does.",
    prerequisites: [
      `macOS or Linux, with \`php\` ${PHP_MINIMUM_VERSION} or later on PATH, and its Xdebug 3 and OPcache. Windows, and a \`php\` that runs in a container, are not supported in this version. A start asks the \`php\` that is found in \`packageRoot\`, where a version manager can name another one than in the root, which is the one \`codebook_status\` asks.`,
      `Xdebug and OPcache are the learner's to install: Codebook installs neither (${XDEBUG_INSTALL_PAGE}). Xdebug need not be switched on: Codebook loads the one PHP has already, the xdebug.so in PHP's extension folder, or the one Laravel Herd ships for that PHP, for this run alone.`,
      "The project's packages, installed: a run installs nothing, so `vendor/bin/phpunit` has to be there, or Symfony's own PHPUnit where `./phpunit` calls simple-phpunit. The refusal quotes the project's command (`composer install`, `./phpunit install`). A PHPUnit in another folder (Composer's `bin-dir`) or as a phar is not started in this version.",
      'A trusted workspace. No editor extension is needed.',
    ],
    test: [
      'Name the test by `testFile`, repository-relative, and `testName`, the method alone. PHPUnit runs the class whose name the file has. A test the class inherits counts too.',
      "`packageRoot` is the folder that holds `vendor/bin/phpunit` or `./phpunit`: `.`, or a folder such as `apps/api`. PHPUnit starts there and reads the project's own configuration.",
      'A test with a data provider runs all its data sets. Each stop pauses in the first set that reaches it, and `phpTest.pause.dataSet` names it: `"one tea"` or `#0`. To see another set, stop on a line only that one reaches.',
      'A test that depends on another one (`#[Depends]`) is skipped when it runs alone, because the other one does not run: choose the test it depends on, or one that stands alone.',
      'Not supported in this version: Pest, parallel runs, a test in a container, and code that no test reaches. Say so, and explain it from source as not observed.',
    ],
    sources: [
      `A .php file can be cited, also one of ${sourceLimitBytesOf('test.php')} bytes. codebook_source answers a file of more than ${REPOSITORY_SOURCE_LIMIT_BYTES} bytes only in ranges: find the method with your own search, then pass startLine and endLine (at most ${SOURCE_RANGE_MAX_LINES} lines).`,
      "A stop stands in a file the repository tracks, never below `vendor/`: explain such a line from source, or ask the learner to set a breakpoint of their own there. In the repository of a framework itself its `src/` is the project's code: stop there.",
      "A PHP file is refused as `sensitive-name` when its name, or that of a folder above it, ends with Secret, Secrets, Credentials or PrivateKey, also when it only holds a class (Symfony's `Passport/Credentials/`), and so is Laravel's `bootstrap/cache/config.php`. Cite the code that uses such a class.",
    ],
    environment: [
      "The test gets a short list of variables (PATH, HOME, the language, the folder for temporary files, certificate files, and where the learner's PHP settings lie), not the editor's whole environment. No variable of a chat's agent and none with a password is passed on. The test reads its database and its keys from its own `.env` files and from phpunit.xml. With a cached Laravel configuration it would read neither, so that is refused with `config-cached`, also when `APP_CONFIG_CACHE` in one of these files names another place for the cache.",
      "A test that needs a variable of the learner's shell therefore fails or is skipped here: PHPUnit's report says so. Tell the learner which one.",
    ],
    confirmation: [
      'Before the test starts, the learner is asked in an editor dialog that names the test, its folder, the PHP and the Xdebug. The run reads `confirming`; tell the learner to answer there. The chat cannot answer it, and another start is refused with `BUSY` meanwhile. When `php` has become another one by the time of the answer, the run fails with `binary-changed` and nothing ran.',
      'A test can write logs, cache files and rows of the database it is set up for, and Codebook does not judge that: read it first, look which database phpunit.xml and .env.testing name, and tell the learner what this run changes.',
      'A declined or unanswered dialog fails the run with `PHP_TEST_NOT_CONFIRMED`; nothing was run or recorded.',
    ],
    stops: [
      'Put a stop on a line where a statement begins. PHP cannot pause at an empty line, a comment, the bracket that ends a loop or an `if`, a line that only declares a function or a class, or a later line of a long statement: before anything runs the refusal names the nearest lines where it can. A stop is never moved by itself.',
      'PHP cannot pause at a line that opens a closure of several lines either, as in `return $query->where(function ($row) {`: stop inside the closure or at the statement before it. The closing line of a function or a closure is taken, but it runs only when nothing returned before it: a stop behind a `return` is not reached.',
      'Each stop pauses once, the first time the chosen test reaches its line, also in `setUp` and `tearDown`. The stops pause in the order the test runs: read `phpTest.pause.stopIndex`.',
      'A line that runs outside the chosen test does not pause: in a bootstrap file, in a data provider, in a process the test forked (`pcntl_fork`) or in another PHP program it started. A test that PHPUnit runs in a process of its own does. `phpTest.stopsPassedNote` counts the lines that were run over so. A PHP that leaves the process group of the test (`posix_setsid`) is not followed: the Debug Console names it, and `phpTest.isEndUnseen` is set.',
      'A stop is shown only in the text the article cites. When its file is written after the check, the run is refused with `SOURCE_CHANGED` and nothing starts; when it is written while the test runs and PHP loads it later, the stop stays unreached. So write no file of the project until the run has ended.',
      PHP_STOP_NOT_REACHED_NOTE,
      'A failing assertion ends the test before the lines behind it: stop above it.',
    ],
    values: [
      "Values are read before the stop's line runs, so require a variable that is set above it. One that is not set yet stands in `phpTest.pause.unavailable` alone; when a value is there but Codebook cannot read it, `phpTest.pause.unavailableReason` says why. Require a number, a text or a member: an array reads as its size and an object as its class. `$this`, the arguments and the locals of the paused function are there; a calling function shows `$this` and its arguments.",
      "Inspect `$sum`, `$this->total`, `$data['title']` or `$lines[0]->name`: a variable, then up to three members, private ones too. A path is looked up and never run: no call, no getter, no static member.",
      `Nothing of the program runs because of a look, so a look does not show: a property that only a hook computes, what \`__get\` would give, and the inside of a lazy object the program has not initialized. A property with a \`get\` hook is not shown either when PHP keeps a value behind it, because the program reads what the hook gives: inspect the variable that takes it. A property that PHP itself computes, and an object PHP tells nothing about (a \`WeakMap\`), say so too. Where two classes of one object have a private property of the same name, a path gives the one the paused code reads. A text of more than ${PHP_READ_TEXT_LIMIT_BYTES} bytes shows its size only.`,
      `An array or an object lists ${PHP_READ_PAGE_MEMBERS} members, and the row "not listed" opens the next ones for the learner. A program with less than 1 MB left below its \`memory_limit\` is not looked at, because a look would end it: a declared stop does not pause there, and the Debug Console says so. A calling function whose place in PHP's own list of calls is in doubt, below a generator that yields from another one, shows a sentence and no arguments. With an Xdebug older than 3.3, the arguments below a call that \`__call\` stands in for are not told.`,
      `Never read: ${PHP_SUPERGLOBALS.map((name) => `\`$${name}\``).join(', ')}. Take the value from the variable the function holds it in.`,
      "Step Over, Step Into, Step Out and Continue are the learner's, at any pause: the run then reads `learner-paused` where a step ended, with nothing captured there, and a step that reaches a declared stop reads `paused` at that stop. Pause and the Debug Console answer with a sentence and change nothing. A breakpoint added while PHP runs counts from its next pause on.",
    ],
    masking: [
      "Hidden in values, output, errors, the dialog and the history: every value of eight characters or more of the project's `.env` files (every `.env.<name>` of the folder PHPUnit starts in and of the repository's root) and of phpunit.xml, also as PHP writes it in JSON or HTML, the password inside an address such as `DATABASE_URL`, every variable, property or key whose name says that it is secret, what a name beside it calls secret, what the program marks with `#[\\SensitiveParameter]`, an argument of a calling closure or in the trace of an exception, for which PHP has no name, and texts of a known credential shape. They read [masked].",
      'A setting that only chooses a driver, such as `SESSION_DRIVER=database`, stays readable, and so does `APP_NAME`.',
      'Not recognized: a secret the program has changed (a hash, a decoded APP_KEY, a part of it) and one shorter than eight characters. Do not repeat such a text in the chat.',
    ],
    walkthrough: [
      "1. Read the test and the code the question is about, and publish an article that cites every stop's lines.",
      '2. Call `codebook_start` with `profile: "php-test"` and a configuration like the example. Tell the learner first which test runs and what it changes.',
      '3. Read the run resource with `waitSeconds: 45`: it answers as soon as the editor asks the learner, the test pauses, or the run ends. At `confirming` ask the learner to answer the dialog and read again the same way; do not end your turn there and do not wait with a sleep command.',
      '4. At each `paused` stop read `phpTest.pause` and explain it in the chat, then call `codebook_continue` with `phpTest.continueArguments` (`answer: "next"`).',
      '5. At `learner-paused` ask the learner to continue in the debugger, then read the run again.',
      "6. At `ended` read `phpTest.result` (`exitCode` beside `expectedExitCode`: PHPUnit ends with 0, with 1 for a failed test, 2 for an error, 255 for a fatal error of PHP) and quote what PHPUnit's report in `phpTest.outputTail` says of the test; a backslash reads doubled there, so `Shop\\\\Tests\\\\CartTest` is the class `Shop\\Tests\\CartTest`. Name each stop in `phpTest.stopsNotReached` as not observed, with `phpTest.stopsNotReachedNote` and `phpTest.stopsPassedNote`.",
      '7. Save the explanation (section save), then call `codebook_stop`. The output stays in its terminal until the next run or a replay takes the column.',
    ],
    stopping:
      '`codebook_stop`, at a pause or while the test runs, ends PHP and every program of its process group; `tearDown` and what else the test cleans up do not run then. Stop in the debugger does the same, and the run reads `stopped` with `stoppedBy: "learner"`: its exit code is no result. Programs that the test leaves running in its process group when PHP ends get SIGTERM, and SIGKILL 2 seconds later, before the run reads `ended`. When one is left all the same, `phpTest.cleanupConfirmed` is false and `phpTest.cleanupUnconfirmable` names the process group: tell the learner to look for it and end it. A PHP among them that stands at a pause runs nothing more while the editor is open. When the editor is closed by force, PHP goes on without its debugger and does not pause any more; it ends when PHPUnit writes the next time, because nobody reads it: further data sets and `tearDownAfterClass` do not run then. `phpTest.isEndUnseen` says that PHP was killed or crashed before it could tell its end, or that a PHP process of the test could not be followed. When Xdebug\'s connection breaks while PHP goes on, Codebook ends the test, and the run fails with `connection-lost`; what was recorded until then stays.',
    save: phpTestSaveHelp(),
    configurationExample: {
      version: 1,
      adapter: 'phpunit',
      book: {
        bookId: '<bookId>',
        nodeId: '<nodeId>',
        revision: 1,
        anchorIndex: 0,
      },
      packageRoot: '.',
      testFile: 'tests/CartTest.php',
      testName: 'testTotalOfTwoItems',
      expectedExitCode: 0,
      source: {
        path: 'src/Cart.php',
        hash: '<64-hex-sha256>',
        line: 18,
        column: 9,
      },
      inspections: [
        { path: '$this->currency', mode: 'value', required: true },
        { path: "$item['price']", mode: 'value', required: false },
      ],
    },
    limits: {
      runningTimeoutMs: PHP_TEST_RUN_TIMEOUT_MS,
      runTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
      stops: CONFIGURED_OBSERVATION_LIMIT,
      debuggerCost:
        "Under the debugger a test takes about two to two and a half times its own time. A pause counts as the test's time for PHPUnit alone: a project that sets `enforceTimeLimit` can report a paused test as too slow, which then says nothing about the test. When the alarm of that limit, or another signal of the program, arrives during a pause, its handler runs with the next look at a value: an error it throws ends the look, a sentence names the signal in place of the value, and the test goes on without that limit.",
    },
    anchors: {
      PHP_TEST_SOURCE_REFUSED: ERROR_RECOVERY.PHP_TEST_SOURCE_REFUSED,
      PHP_TEST_NOT_CONFIRMED: ERROR_RECOVERY.PHP_TEST_NOT_CONFIRMED,
      PHP_TEST_FAILED: ERROR_RECOVERY.PHP_TEST_FAILED,
    },
  }
}
