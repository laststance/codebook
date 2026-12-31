export const BUILD_PACKAGES = ['extension']
export const COMPILED_DIRECTORIES = ['extension/dist']
/**
 * The oldest Node the bundles must still parse: the lowest Node that Vite 8's `engines.node` (`^20.19.0 || >=22.12.0`) accepts.
 * The Vite launcher runs under the learner's configured Node (`codebook.nodeExecutable`), which may be older than the extension host's Node 24, so the bundler lowers syntax to this floor.
 */
export const BUNDLE_NODE_TARGET = 'node20.19'
export const MAX_ARCHIVE_BYTES = 64 * 1024 * 1024
export const MAX_ARCHIVE_ENTRIES = 2048
export const PACKAGE_MANIFEST_PATH = 'package-manifest.json'
/** The most bytes the bundled skill's entry, `skills/codebook/SKILL.md`, may hold: Devin Desktop puts a skill of 10,000 characters into the conversation and names only the file of one of 12,000, which its model then often leaves unread (measured in Devin Desktop 3.18.2), and every other `/codebook` chat loads it whole at each request. So it keeps the routing and the shared rules, leaves the detail to its references, and stays under 10,000 with the front matter and the publisher's path filled in. {@link verifyBundledSkillFiles} refuses a larger one, and `skillStructure.test.ts` holds the source tree to the same limit. */
export const SKILL_ENTRY_MAX_BYTES = 9_000
/** The most bytes one reference file of the bundled skill (`skills/codebook/references/*.md`) may hold: Antigravity's agent reads a file 46,080 bytes at a time and stops after its first read (Issue 419), so a larger reference would be read only in part. {@link verifyBundledSkillFiles} refuses a larger one, and `skillStructure.test.ts` holds the source tree to the same limit. */
export const SKILL_REFERENCE_MAX_BYTES = 46_080
/** How long one command of the packaging may take; the compiler alone takes three minutes on a machine that other projects keep busy. */
export const PACKAGE_COMMAND_TIMEOUT_MS = 600_000
export const PACKAGE_COMMAND_OUTPUT_BYTES = 8 * 1024 * 1024
export const PACKAGE_COMMAND_EXIT_TIMEOUT_MS = 5_000
export const PACKAGE_COMMAND_EXIT_POLL_MS = 25
/** How long one read of the process table (`ps`) may take before it is ended: a listing answers in milliseconds, and one that never answers must not hold the package command's cleanup. */
export const PACKAGE_PROCESS_TABLE_READ_TIMEOUT_MS = 10_000
/** How many paths one clause of the sentence of a checkout that changed during a package build names before "and N more" ({@link assertStableCheckout}). */
export const CHECKOUT_CHANGE_SHOWN_PATH_LIMIT = 5
/** How many characters of one path that sentence quotes; a repository chooses its file names, so a longer one is cut. */
export const CHECKOUT_CHANGE_PATH_LIMIT_CHARS = 120
/** The smallest process group id the package command signals. `kill(-1)` addresses every process the user may signal and not group 1, and `kill(-0)` the caller's own group, so neither 0 nor 1 names a group that can be stopped as one. */
export const SIGNALLED_PROCESS_GROUP_ID_MIN = 2
/** The largest id a process or a process group can have: the largest value of the system's `pid_t`, a signed 32-bit integer on Linux and macOS, which is also the largest `process.kill` takes. The systems' own limits lie below it (at most 4,194,304 on Linux, 99,998 on macOS) and would have to be read per system; `ps` prints a group id it could not read as 4294967295, which is above this bound. */
export const PROCESS_ID_MAX = 2 ** 31 - 1
