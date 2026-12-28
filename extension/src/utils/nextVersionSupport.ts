import { NEXT_MINIMUM_VERSION } from '../constants'

/** The folder a Next development server writes its build to when the project sets no `distDir`, relative to the package root. */
type DefaultNextBuildFolder = '.next' | '.next/dev'

/**
 * Compares a version's major and minor number with a release line.
 * Called by the version rules of this module; a prerelease counts as its release line (`15.6.0-canary.3` is 15.6).
 * @param version - The installed `next` version.
 * @param major - The release line's major number.
 * @param minor - The release line's minor number.
 * @returns Whether the version is that line or a later one; `true` for an unread version, which is taken for a current Next.
 * @example isNextAtLeast('15.5.31', 16, 0) // => false
 */
function isNextAtLeast(
  version: string | undefined,
  major: number,
  minor: number,
): boolean {
  const numbers = /^(\d+)\.(\d+)\./.exec(version ?? '')
  if (!numbers) return true
  const installedMajor = Number(numbers[1])
  return installedMajor === major
    ? Number(numbers[2]) >= minor
    : installedMajor > major
}

/**
 * Says why the installed Next cannot be run, for `codebook_status` and for the refusal before a start.
 *
 * Why it exists: a status that calls every version ready sends the learner into a start that can only fail. Called by {@link readNextInstallation} for the readiness and by {@link assertDevelopmentWorkspace} for a start, so both say the same.
 * @param version - The installed `next` version; `undefined` when it could not be read, which is never refused.
 * @returns The sentence with the reason; `undefined` for a version Codebook runs.
 * @example nextVersionRefusal('12.3.7') // => 'Next 12.3.7 is installed; Codebook runs Next 13.5 or later. …'
 */
export function nextVersionRefusal(
  version: string | undefined,
): string | undefined {
  const [major, minor] = NEXT_MINIMUM_VERSION
  if (isNextAtLeast(version, major, minor)) return undefined
  return `Next ${version} is installed; Codebook runs Next ${major}.${minor} or later. Earlier versions lack the compiled server runtimes by which Codebook tells a page's render, its data functions and its request handlers apart, so no stop could be judged. Ask the learner whether to upgrade Next, or explain the code from its source.`
}

/**
 * Says whether `next dev` has to be told to use webpack, and knows the option.
 *
 * Why it exists: Turbopack became the default with `--webpack` as the way out of it; earlier versions use webpack by default and end with an unknown-option error. Called by {@link nextDevArguments}.
 * @param version - The installed `next` version, when read.
 * @returns `true` from the 15.6 canaries and Next 16 on.
 * @example takesNextWebpackOption('15.5.31') // => false
 */
export function takesNextWebpackOption(version: string | undefined): boolean {
  return isNextAtLeast(version, 15, 6)
}

/**
 * Says whether a running `next dev` keeps a lock file in its build folder.
 *
 * Why it exists: the lock tells a run that another development server owns the folder; Next writes one since 16, so an earlier version has none to read. Called by {@link assertDevelopmentWorkspace}.
 * @param version - The installed `next` version, when read.
 * @returns `true` for Next 16 and later (also for an unread version).
 * @example locksNextBuildFolder('15.5.31') // => false
 */
export function locksNextBuildFolder(version: string | undefined): boolean {
  return isNextAtLeast(version, 16, 0)
}

/**
 * Gives the folder `next dev` writes its build to when the project's settings are not read.
 *
 * Why it exists: Next 16 gave the development server a folder of its own below `.next`; earlier versions share `.next` with `next build`. Called where no project code may run (`codebook_status`) and as the fallback of {@link readNextSettings}, whose answer also knows a custom `distDir`.
 * @param version - The installed `next` version, when read.
 * @returns `.next/dev` for Next 16 and later (also for an unread version), else `.next`.
 * @example defaultNextBuildFolder('14.2.35') // => '.next'
 */
export function defaultNextBuildFolder(
  version: string | undefined,
): DefaultNextBuildFolder {
  return isNextAtLeast(version, 16, 0) ? '.next/dev' : '.next'
}
