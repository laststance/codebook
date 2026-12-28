import type { OneBasedLine } from './domainTypes'
import type { PhpRequestJudge } from './laravelRunTypes'
import type { PhpPassedStop, PhpRunMask } from './phpTestRuntimeTypes'

/** One call of a stack: the function's name as PHP or Xdebug writes it (`App\Cart->total`, `{main}`), and a line. */
export type PhpCall = { where: string; line: OneBasedLine }

/** One paused PHP process, for Codebook's reader of values. */
export interface PhpEvaluator {
  /** The call stack as Xdebug names it, the paused call first; PHP's own list of the calls can be longer. */
  readonly stack: readonly PhpCall[]
  /**
   * Evaluates one expression of Codebook's own in the paused frame. Nothing a declaration or a learner wrote is ever part of it as code.
   * @returns The text the expression gave.
   * @throws When PHP reports an error, or the process does not stand at this pause any more; that is known at once when it goes on, not at its next answer.
   */
  evaluate(expression: string): Promise<string>
}

/** A value of a paused PHP as Codebook shows it, in the editor, the chat and the replay alike. */
export type ShownPhpVariable = {
  /** `$sum`, `['title']`, `[0]` or `total`; a property that is not public says so: `total:protected`, `total:private`, `total:App\Base:private` for one of a parent class. */
  name: string
  /** As PHP writes it: `null`, `true`, `'tea'`, `2.0`, `array(2)`, `App\Models\Order`, `App\Suit::Hearts`, `uninitialized`; or what stands for it. */
  value: string
  /** `null`, `bool`, `int`, `float`, `string`, `array`, `resource`, `uninitialized`, or the class of an object. */
  type: string
  /** Reads its members; absent for a value that has none, or whose members are not shown. */
  open?: () => Promise<ShownPhpVariable[]>
}

/** A part of the Variables view: `Locals` for the paused frame, `Arguments` for a calling one. */
export type PhpScope = {
  name: 'Locals' | 'Arguments'
  read(): Promise<ShownPhpVariable[]>
}

/** What a declared path gives: the variable, or why there is none, as the end of a sentence that names the path. */
export type PhpInspection = { variable: ShownPhpVariable } | { missing: string }

/** The test PHPUnit runs in a paused process. */
export type PhpRunningTest = {
  /** The class of the object PHPUnit runs, with its namespace; a test it inherits is written in another one. */
  testClass: string
  testName: string
  /** `"one tea"` or `#0`, for a test of Pest as its report has it, `dataset "one tea"` or `(4, 8)`; absent for a test without a data provider. */
  dataSet?: string
}

/** Reads the values of one pause; nothing of the program runs because of it. A reader of an earlier pause gives nothing. */
export interface PhpStopReader {
  /** The test on the stack; `undefined` in a bootstrap file, a data provider or another PHP program. */
  runningTest(): Promise<PhpRunningTest | undefined>
  /** The texts that the program's objects keep as secrets and that no name beside them tells: the token and the id of Laravel's session. Empty for every other program, and where they cannot be read. */
  keptSecrets(): Promise<string[]>
  /** @param level - The frame, 0 being the paused one. */
  scopes(level: number): Promise<PhpScope[]>
  /** @param path - A declared path, as `$data['title']`. */
  at(path: string): Promise<PhpInspection>
}

/** One frame of a paused PHP, the paused one first. */
export type PhpFrame = {
  level: number
  /** `Shop\Cart->total`, `include`, `{main}`; a closure by its line: `App\Cart->{closure:12}`. */
  name: string
  /** The file's real path; absent for code without a file. */
  path?: string
  line: OneBasedLine
  /** Whether its file is not the project's own: below `vendor/` or `.phpunit/`, or outside of the project. */
  isDependency: boolean
}

/**
 * Which part of a run a PHP process is, told by its connection and never by its class or method, which a forked process has as well.
 * - `runner`: the process PHPUnit runs in: the first one of the run that connected before its first statement, or the next one when that one was only asked something by a wrapper of `php`
 * - `isolated-test`: a process that connected before its first statement and whose stack begins with PHPUnit's `__phpunit_run_isolated_test`
 * - `other`: a fork, which connects in the middle of its stack, and every other PHP program the test starts
 */
export type PhpProcessRole = 'runner' | 'isolated-test' | 'other'

/** One PHP process of a run. */
export type PhpProcess = { processId: number; role: PhpProcessRole }

/** A paused process of the run, for whoever reads a stop from it. */
export type PausedPhp = {
  /** Counts the pauses of the run; an answer that belongs to an earlier one is dropped. */
  generation: number
  /** Which process of a test it is; absent for a request of a web server, whose workers are all alike. */
  process?: PhpProcess
  frames: readonly PhpFrame[]
  reader: PhpStopReader
  /** The test that process runs; absent for a pause outside of one, which only the learner's own breakpoint or step gives. */
  runningTest?: PhpRunningTest
}

/** The PHP and the extensions Codebook asks which lines hold code; it reads none of the learner's settings but those that change how PHP reads a file. */
export type PhpCompiler = {
  php: string
  environment: Readonly<Record<string, string>>
  xdebugFile: string
  /** Absent for a PHP with OPcache built in. */
  opcacheFile?: string
  /** `short_open_tag` and its like, as the learner's PHP has them. */
  readingSettings: Readonly<Record<string, string>>
}

/** Which of the asked lines hold code, or PHP's own sentence about a file it cannot parse. */
type PhpCodeLines = { codeLines: number[] } | { syntaxError: string }

/**
 * Asks PHP which lines of a file it can pause on. PHP compiles the file and runs none of it, with or without a debugger that answers.
 * @throws When this PHP does not answer, or not for a file of Codebook's own whose lines are known.
 */
export type ReadPhpCodeLines = (
  compiler: PhpCompiler,
  file: { realPath: string; lines: readonly number[] },
  signal: AbortSignal,
) => Promise<PhpCodeLines>

/**
 * How one run of a test ended. There is one outcome, settled before the debug session or the history hears of an end.
 * - `ended`: PHP ended by itself, with whatever code; `isEndUnseen` when it told no end, or when a PHP process of the run could not be followed
 * - `stopped`: the learner or Codebook asked for the end; `exitCode` is absent when PHP had not been started
 * - `not-started`: PHP's settings could not be written, or the system did not start it; nothing ran, and `reason` is the system's sentence
 * - `no-contact`: PHP ended, or {@link PHP_CONTACT_TIMEOUT_MS} passed, before Xdebug connected; `firstLines` is what PHP wrote until then, and `exitCode` is there when it ended by itself before that time
 * - `connection-lost`: the connection of the runner or of an isolated test closed without a word, and its process lived on
 *
 * `leftGroup` is the process group while a program is left in it that outlived `SIGKILL`.
 */
export type PhpRunOutcome = { leftGroup?: number } & (
  | { kind: 'ended'; exitCode: number; isEndUnseen?: true }
  | { kind: 'stopped'; exitCode?: number }
  | { kind: 'not-started'; reason: string }
  | { kind: 'no-contact'; firstLines: string; exitCode?: number }
  | { kind: 'connection-lost' }
)

/** A line in a file that PHP runs, or that somebody wrote. */
export type PlaceInFile = { path: string; line: OneBasedLine }

/** Which file PHP runs in place of one that somebody wrote; {@link LivewireClassCopies} knows it for the components of Livewire. */
export interface PhpRunningCopies {
  /** The places at which PHP may run a line of a file besides the file itself; most files have none. */
  copiesOf(path: string, line: OneBasedLine): PlaceInFile[]
  /** The place somebody wrote for one in a copy; every other place as it is, by identity. */
  sourceOf(place: PlaceInFile): PlaceInFile
}

/** What every debugger of PHP needs of its run; the arguments, the folder and the environment come with the sealed `launch`. */
export type PhpSessionTarget = {
  php: string
  /** The value every PHP of the run gets as `DBGP_COOKIE` and Xdebug repeats when it connects; a connection without it is closed without an answer. */
  connectionToken: string
  /**
   * Writes the settings that make every PHP of the run load Xdebug and connect to a port, into the run's private folder.
   * @returns The value of `PHP_INI_SCAN_DIR`: the folders this PHP reads for the learner, then the private one.
   */
  writeSettings(port: number): Promise<string>
  /** PHP was started; the run writes down which process it is, so a later run can tell it from another one of the same id. */
  onStarted(processId: number): void
  /** How the editor names the process: `CartTest::testTotal`, a test of Pest as Pest does (`it adds two prices`), or `Laravel`. */
  shownName: string
  /** The project's real folder, which tells its own frames from the others. */
  projectRoot: string
  /** The declared stops. */
  stops: ReadonlyArray<{ index: number; realPath: string; line: OneBasedLine }>
  /**
   * Whether the file of a declared stop holds another text now than the run checked. Asked each time a process has loaded it, because PHP does not tell which text it read.
   * @param realPath - The stop's file.
   */
  hasChanged(realPath: string): boolean
  /** Which file PHP runs in place of one that somebody wrote; without it every file runs itself. */
  copies?: PhpRunningCopies
  /** Makes the reader of one pause. */
  createReader(evaluator: PhpEvaluator): PhpStopReader
  mask: PhpRunMask
}

/** What the debugger of a `php-test` run needs of the run. A hit of a declared stop counts only in the chosen test, and only in the runner or an isolated test. */
export type PhpDebugTarget = PhpSessionTarget & {
  /** The chosen test. One of Pest has no class to name: Pest makes one for the file while it runs, and the file alone is loaded. */
  test: Partial<Pick<PhpRunningTest, 'testClass'>> &
    Pick<PhpRunningTest, 'testName'>
  /** Xdebug connected; nothing of the project has run yet. */
  onContact(): void
  /** A declared stop was run over outside the chosen test, and the program went on. @param passed - The stop, and how often so far. */
  onPassed(passed: PhpPassedStop): void
  /** The run is over; told once, after the process group was cleared and before the editor hears of it. */
  onOutcome(outcome: PhpRunOutcome): void
}

/**
 * How PHP's web server ended.
 * - `ended`: its first process ended by itself, or somebody killed it; its workers went with it
 * - `stopped`: the learner or Codebook asked for the end; `exitCode` is absent when PHP had not been started
 * - `not-started`: PHP's settings could not be written, or the system did not start it; `reason` is the system's sentence
 * - `connection-lost`: the connection of a request that stood at a stop closed without a word while the server lived on
 */
export type PhpServerOutcome =
  | { kind: 'ended'; exitCode: number }
  | Extract<
      PhpRunOutcome,
      { kind: 'stopped' | 'not-started' | 'connection-lost' }
    >

/** What the debugger of a web server's requests needs of the page's run, and whom it tells. */
export type PhpRequestDebugTarget = PhpSessionTarget &
  PhpRequestJudge & {
    /**
     * Texts that a request brought and that have to be hidden from now on, in memory only: its stamp, and the values of its cookies as PHP decoded them. Told before the program's first statement runs.
     */
    onSecrets(values: readonly string[]): void
    /** Xdebug follows a request that carries a stamp, whether or not this run gave that stamp: so its connection reaches Codebook. */
    onFollowed(stamp: string): void
    /**
     * The server is over; told once, after its process group was cleared and before the editor hears of it.
     * @param leftGroup - The process group while something is left in it that outlived `SIGKILL`; the connections of the debugger stay open then.
     */
    onOutcome(outcome: PhpServerOutcome, leftGroup?: number): void
  }
