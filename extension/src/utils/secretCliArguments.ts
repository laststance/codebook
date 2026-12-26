import {
  isRustBinSecretFlagName,
  RUST_BIN_LONG_FLAG_ASSIGNMENT,
  RUST_BIN_STANDALONE_LONG_FLAG,
} from './maskRustBinArgValues'

/**
 * Picks the arguments that carry a secret by the name of their flag: `--token abc` and `--password=abc`. The consent dialog masks the same ones ({@link formatCliArgsForModal}).
 *
 * Why it exists: what a Bash script does depends on its arguments, and `$1` is often what the learner asks about, so a run masks a secret's value and keeps the others readable. {@link createCliArgSanitizer} masks every value of the arguments it gets, so it gets only these.
 * Called by {@link OwnedBashScriptRun} and {@link startBashScriptHistory}.
 *
 * @param args - The declared arguments.
 * @returns The secret flags with their values, in order.
 * @example secretCliArguments(['login', '--token', 'abc', '--user=ada']) // => ['--token', 'abc']
 */
export function secretCliArguments(args: readonly string[]): string[] {
  return args.filter((argument, index) =>
    // The flag before it says nothing about an argument that is a flag itself.
    [
      RUST_BIN_STANDALONE_LONG_FLAG.exec(args[index - 1] ?? '')?.[1],
      RUST_BIN_STANDALONE_LONG_FLAG.exec(argument)?.[1],
      RUST_BIN_LONG_FLAG_ASSIGNMENT.exec(argument)?.[1]?.slice(2),
    ].some((flag) => flag !== undefined && isRustBinSecretFlagName(flag)),
  )
}
