import {
  MILLISECONDS_PER_SECOND,
  MS_PER_MINUTE,
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
  RUST_CARGO_OPTIONS_API,
} from './constants'

/** What differs between the two Rust profiles in the shared section. */
const PROFILE_WORDS = {
  'rust-test': { block: 'rustTest', built: 'the tested package' },
  'rust-bin': { block: 'rustBin', built: 'the package that is run' },
} as const

/**
 * Builds the `cargo` section of both Rust helps: the fields that say how the project calls Cargo, which packages of the repository a stop can stand in, and what the chat tells the learner during a first build.
 * Called by {@link rustTestHelp} and {@link rustBinHelp}.
 * @param profile - The profile whose help it stands in.
 * @returns The section, one sentence group per field or subject.
 * @example rustCargoHelp('rust-test').minimumApi // => '1.66'
 */
export function rustCargoHelp(profile: keyof typeof PROFILE_WORDS) {
  const { block, built } = PROFILE_WORDS[profile]
  return {
    minimumApi: RUST_CARGO_OPTIONS_API,
    cargoFolder:
      'The folder Cargo runs in, relative to the repository root, when the code belongs to a Cargo workspace or package that the root Cargo.toml does not hold (a vendored workspace, an excluded crate, a crate in a repository without a root Cargo.toml). Declare the folder in which the project itself calls cargo, for example "tools/native": its .cargo/config.toml and rust-toolchain.toml then apply. Every other path, cwd included, stays relative to the repository root. A refusal outside-package names the folder to declare in details.cargoFolder when it knows one.',
    features:
      'features (a list of names), noDefaultFeatures and allFeatures are --features, --no-default-features and --all-features for the package. Take them from the command the project uses; allFeatures stands alone. A target whose required-features are off is refused before anything is compiled, by Codebook or by Cargo itself: the reason is required-features, and details.features holds the list to declare.',
    ...(profile === 'rust-bin'
      ? {
          example:
            'example names an example of the package (examples/<name>.rs, cargo run --example <name>) to run instead of a binary. Declare it beside package; it is never chosen by itself, and bin and example exclude each other.',
        }
      : {}),
    pathDependencies: `A stop can also stand in another package of the repository that ${built} depends on by path or through a [patch] in use, whatever Cargo workspace that package belongs to; no cargoFolder is needed for it. The nearest Cargo.toml above a file names its package. Which packages the chosen target compiles, with its features and on this machine, is known from Cargo's own build: a stop in a package it did not compile ends the run with breakpoint-unbound before the program starts, and details.stops names the package. The same refusal comes for a package that Cargo reaches through a link to its folder (details.stops names the link as reachedAs): the debugger cannot place a stop there. Codebook compiles such a dependency without optimization.`,
    firstBuild: `A first build can take many minutes. While state reads building, ${block}.buildState says where Cargo stands (Compiling <n> of <total>), and the learner sees Cargo's own lines in the output terminal: tell them the numbers now and then, and read again with waitSeconds. Codebook lets a build run for up to ${RUST_BUILD_TIMEOUT_MS / MS_PER_MINUTE} minutes, and ends it when Cargo writes nothing for ${RUST_BUILD_SILENCE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds. "Blocking waiting for file lock" means that another Cargo works in the same folder, often the editor's own Rust extension: ask the learner to let it finish or to stop it. codebook_stop ends a build at once; Cargo keeps what it compiled.`,
  }
}
