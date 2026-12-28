import {
  BASH_SCRIPT_SESSION_NAME_PREFIX,
  LARAVEL_SESSION_NAME_PREFIX,
  PHP_TEST_SESSION_NAME_PREFIX,
  RUST_BIN_LLDB_SESSION_NAME_PREFIX,
  RUST_LLDB_SESSION_NAME_PREFIX,
  SWIFT_TEST_LLDB_SESSION_NAME_PREFIX,
} from '../constants'

/** Which profile owns one debug session that ends in an adapter of Codebook's: `codebook-lldb`, `codebook-bash` for `bash-script`, or `codebook-php` for `php-test` and for the PHP that serves the page of a `laravel-dev` run. */
export type LldbRunProfile =
  | 'rust-test'
  | 'rust-bin'
  | 'swift-test'
  | 'bash-script'
  | 'php-test'
  | 'laravel-dev'

/** The error code of a failed debugger run, one per {@link LldbRunProfile}. */
export type LldbRunFailureCode =
  | 'RUST_TEST_FAILED'
  | 'RUST_BIN_FAILED'
  | 'SWIFT_TEST_FAILED'
  | 'BASH_SCRIPT_FAILED'
  | 'PHP_TEST_FAILED'
  | 'LARAVEL_SERVER_FAILED'

/** The words by which the errors, the session name and the output of one profile's `codebook-lldb` run name it. */
type LldbRunWords = {
  /** The language of the debugged source, as sentences name it. */
  language: 'Rust' | 'Swift' | 'Bash' | 'PHP'
  failureCode: LldbRunFailureCode
  /** What runs: `the test started`. */
  subject: 'test' | 'binary' | 'script' | 'server'
  /** The file the debugger starts. */
  program:
    | 'test binary'
    | 'binary'
    | 'test program'
    | 'script'
    | 'test file'
    | 'server'
  /** The debugger's own process, as a sentence about one that did not end names it. */
  debuggerProcess: 'lldb-dap' | 'bash' | 'php'
  /** Whether that process is the program itself, so that its end is the program's end; `lldb-dap` only reports it. */
  isProgramItself: boolean
  /** The debugger as a sentence about a failed start names it. */
  debuggerName: 'codebook-lldb' | 'codebook-bash' | 'codebook-php'
  /** How the started file can have become another one since it was checked. */
  changeHint: string
  /** What a launch that gives no sign of life should be checked for; empty when nothing is known. */
  launchHint: string
  sessionNamePrefix: string
  /** What an unbound stop's refusal says about side effects: a build before it may have run code of the project (`partial`) or not. */
  unboundSideEffects: 'none' | 'partial'
}

/** The words every profile under `lldb-dap` shares. */
const LLDB_PROCESS_WORDS = {
  debuggerProcess: 'lldb-dap',
  isProgramItself: false,
  debuggerName: 'codebook-lldb',
  changeHint: 'another build may have written it while the run started',
  launchHint: ' (on macOS, check Developer Mode authorization)',
} as const

/** The words of each profile; read through {@link lldbRunWordsOf}. */
const LLDB_RUN_WORDS: Readonly<Record<LldbRunProfile, LldbRunWords>> = {
  'rust-test': {
    language: 'Rust',
    failureCode: 'RUST_TEST_FAILED',
    subject: 'test',
    program: 'test binary',
    ...LLDB_PROCESS_WORDS,
    sessionNamePrefix: RUST_LLDB_SESSION_NAME_PREFIX,
    unboundSideEffects: 'none',
  },
  'rust-bin': {
    language: 'Rust',
    failureCode: 'RUST_BIN_FAILED',
    subject: 'binary',
    program: 'binary',
    ...LLDB_PROCESS_WORDS,
    sessionNamePrefix: RUST_BIN_LLDB_SESSION_NAME_PREFIX,
    unboundSideEffects: 'partial',
  },
  'swift-test': {
    language: 'Swift',
    failureCode: 'SWIFT_TEST_FAILED',
    subject: 'test',
    program: 'test program',
    ...LLDB_PROCESS_WORDS,
    sessionNamePrefix: SWIFT_TEST_LLDB_SESSION_NAME_PREFIX,
    // The project's own command ran up to its compile.
    unboundSideEffects: 'partial',
  },
  'bash-script': {
    language: 'Bash',
    failureCode: 'BASH_SCRIPT_FAILED',
    subject: 'script',
    program: 'script',
    debuggerProcess: 'bash',
    isProgramItself: true,
    debuggerName: 'codebook-bash',
    changeHint:
      'it may have been written, or a link in its path turned, since then',
    launchHint: '',
    sessionNamePrefix: BASH_SCRIPT_SESSION_NAME_PREFIX,
    unboundSideEffects: 'none',
  },
  'php-test': {
    language: 'PHP',
    failureCode: 'PHP_TEST_FAILED',
    subject: 'test',
    program: 'test file',
    debuggerProcess: 'php',
    isProgramItself: true,
    debuggerName: 'codebook-php',
    changeHint:
      'it may have been written, or a link in its path turned, since then',
    launchHint: '',
    sessionNamePrefix: PHP_TEST_SESSION_NAME_PREFIX,
    unboundSideEffects: 'none',
  },
  'laravel-dev': {
    language: 'PHP',
    failureCode: 'LARAVEL_SERVER_FAILED',
    subject: 'server',
    program: 'server',
    debuggerProcess: 'php',
    isProgramItself: true,
    debuggerName: 'codebook-php',
    changeHint:
      'it may have been written, or a link in its path turned, since then',
    launchHint: '',
    sessionNamePrefix: LARAVEL_SESSION_NAME_PREFIX,
    // The project's Vite runs already when PHP is started.
    unboundSideEffects: 'partial',
  },
}

/**
 * Gives the words of one `codebook-lldb` profile, so the debugger and the runs share their sentences and differ only in the names.
 * Called by {@link VscodeRustLldbDebugger} and {@link OwnedLldbRunBase} wherever a message names the run.
 * @param profile - The run's profile; a launch input without one is a `rust-test` run.
 * @returns The profile's words.
 * @example lldbRunWordsOf('rust-bin').subject // => 'binary'
 * @example lldbRunWordsOf(undefined).failureCode // => 'RUST_TEST_FAILED'
 */
export function lldbRunWordsOf(
  profile: LldbRunProfile | undefined,
): LldbRunWords {
  return LLDB_RUN_WORDS[profile ?? 'rust-test']
}
