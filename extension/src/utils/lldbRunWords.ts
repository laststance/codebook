import {
  RUST_BIN_LLDB_SESSION_NAME_PREFIX,
  RUST_LLDB_SESSION_NAME_PREFIX,
  SWIFT_TEST_LLDB_SESSION_NAME_PREFIX,
} from '../constants'

/** Which profile owns one `codebook-lldb` session. */
export type LldbRunProfile = 'rust-test' | 'rust-bin' | 'swift-test'

/** The error code of a failed debugger run, one per {@link LldbRunProfile}. */
export type LldbRunFailureCode =
  'RUST_TEST_FAILED' | 'RUST_BIN_FAILED' | 'SWIFT_TEST_FAILED'

/** The words by which the errors, the session name and the output of one profile's `codebook-lldb` run name it. */
type LldbRunWords = {
  /** The language of the debugged source, as sentences name it. */
  language: 'Rust' | 'Swift'
  failureCode: LldbRunFailureCode
  /** What runs: `the test started`. */
  subject: 'test' | 'binary'
  /** The compiled file the debugger starts. */
  program: 'test binary' | 'binary' | 'test program'
  sessionNamePrefix: string
  /** What an unbound stop's refusal says about side effects: a build before it may have run code of the project (`partial`) or not. */
  unboundSideEffects: 'none' | 'partial'
}

/** The words of each profile that runs under `codebook-lldb`; read through {@link lldbRunWordsOf}. */
const LLDB_RUN_WORDS: Readonly<Record<LldbRunProfile, LldbRunWords>> = {
  'rust-test': {
    language: 'Rust',
    failureCode: 'RUST_TEST_FAILED',
    subject: 'test',
    program: 'test binary',
    sessionNamePrefix: RUST_LLDB_SESSION_NAME_PREFIX,
    unboundSideEffects: 'none',
  },
  'rust-bin': {
    language: 'Rust',
    failureCode: 'RUST_BIN_FAILED',
    subject: 'binary',
    program: 'binary',
    sessionNamePrefix: RUST_BIN_LLDB_SESSION_NAME_PREFIX,
    unboundSideEffects: 'partial',
  },
  'swift-test': {
    language: 'Swift',
    failureCode: 'SWIFT_TEST_FAILED',
    subject: 'test',
    program: 'test program',
    sessionNamePrefix: SWIFT_TEST_LLDB_SESSION_NAME_PREFIX,
    // The project's own command ran up to its compile.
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
