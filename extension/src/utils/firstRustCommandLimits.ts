import {
  RUST_BUILD_SILENCE_TIMEOUT_MS,
  RUST_BUILD_TIMEOUT_MS,
} from '../constants'

import {
  type CargoBuildListener,
  createCargoBuildReader,
} from './createCargoBuildReader'
import type { RunRustCommandOptions } from './runRustCommand'

/** Lines rustup writes while it installs a toolchain a repository pins (`info: syncing channel updates…`, `info: downloading component…`). */
const RUSTUP_INSTALL_LINE =
  /\b(?:syncing channel|downloading|installing component)\b/i

/**
 * Says whether rustup was installing a toolchain when a command ended.
 * Called for the refusal of a first command that ran out of time.
 * @param stderrTail - The command's last lines.
 * @example isRustupInstalling(["info: downloading component 'cargo'"]) // => true
 */
export function isRustupInstalling(stderrTail: readonly string[]): boolean {
  return stderrTail.some((line) => RUSTUP_INSTALL_LINE.test(line))
}

/**
 * The time limits of a short command that is the first of a run to work in the repository's folder: its own limit, and that of a build once rustup says that it installs the toolchain the repository pins (`rust-toolchain.toml`).
 *
 * Why it exists: rustup installs a pinned toolchain inside whatever command comes first. Ended after a few seconds, it leaves half a toolchain, which every later Cargo call of the learner refuses (`missing manifest in toolchain`, measured with oxc's 1.101.0).
 * Called by {@link runCargoMetadataCommand} and {@link probeRustHostTriple}, which spread it into their options.
 *
 * @param limitMs - The command's own limit, while nothing is installed.
 * @param onBuild - Hears rustup's lines, so the learner sees what takes so long.
 * @returns The options of {@link runRustCommand}.
 * @example await runRustCommand({ ...command, ...firstRustCommandLimits(15_000, listener) })
 */
export function firstRustCommandLimits(
  limitMs: number,
  onBuild?: CargoBuildListener,
): Pick<
  RunRustCommandOptions,
  'timeoutMs' | 'silenceLimitMs' | 'stderrReader'
> {
  const reader = createCargoBuildReader(onBuild)
  let isInstalling = false
  return {
    timeoutMs: RUST_BUILD_TIMEOUT_MS,
    silenceLimitMs: () =>
      isInstalling ? RUST_BUILD_SILENCE_TIMEOUT_MS : limitMs,
    stderrReader: {
      read(text) {
        const kept = reader.read(text)
        isInstalling ||= RUSTUP_INSTALL_LINE.test(kept)
        return kept
      },
      end: () => reader.end(),
    },
  }
}
