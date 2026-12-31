import {
  NEXT_MINIMUM_VERSION,
  NEXT_TURBOPACK_DEFAULT_CANARY,
  NEXT_TURBOPACK_DEFAULT_TRIAL_CANARIES,
  NEXT_WITHOUT_WEBPACK_MAJOR,
} from '../constants'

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
 * Says whether `next dev` without an option starts with Turbopack. The same versions know `--webpack`, the way out of it: both came with one change of Next.
 *
 * Why it exists: earlier versions start with webpack and end with an unknown-option error when they are given `--webpack`. Called by {@link devScriptBundlerOf} for a `dev` script that names no bundler and by {@link nextBundlerOf} for a run that has to ask for webpack.
 * Read in Next's sources (`src/bin/next.ts` and `src/lib/bundler.ts`) at every tag of 15.6.0: canary 33, 34, 37 and each from 40 on have both, the others neither. Every pre-release of 16.0.0 has both, and so has each later tag that was looked at, up to 16.6.0-canary.41.
 * @param version - The installed `next` version, when read.
 * @returns `true` for Next 16 and later, for those canaries of 15.6 and for an unread version, which is taken for a current Next.
 * @example startsNextWithTurbopack('15.5.31') // => false
 * @example startsNextWithTurbopack('15.6.0-canary.38') // => false
 */
export function startsNextWithTurbopack(version: string | undefined): boolean {
  const canary = /^15\.6\.0-canary\.(\d+)$/.exec(version ?? '')
  if (!canary) return isNextAtLeast(version, 15, 6)
  const number = Number(canary[1])
  return (
    number >= NEXT_TURBOPACK_DEFAULT_CANARY ||
    NEXT_TURBOPACK_DEFAULT_TRIAL_CANARIES.has(number)
  )
}

/**
 * Says whether the installed Next is known to be older than 15.5, below which Codebook does not follow Turbopack.
 *
 * Why it exists: 15.5 was the first to write the modules of a script as the list that Next 16 writes, and every stop was met with 15.5.9 (2026-12-31). The object of earlier versions was read with made-up scripts only.
 * Called by the entry `next-below-15-5` of {@link FORMS_ON_WEBPACK}.
 * @param version - The installed `next` version, when read.
 * @returns `true` for a version below 15.5; `false` for an unread one, which is taken for a current Next.
 * @example isNextBeforeModuleLists('15.4.8') // => true
 */
export function isNextBeforeModuleLists(version: string | undefined): boolean {
  return !isNextAtLeast(version, 15, 5)
}

/**
 * Says whether the installed Next still starts with webpack when it is told to.
 *
 * Why it exists: Next deprecated webpack in its 16.6 canaries and takes it out with Next 17 (`warnWebpackDeprecated` in Next's `src/lib/bundler.ts`), so a form that Codebook follows on webpack alone is refused there. Called by {@link nextBundlerOf}.
 * @param version - The installed `next` version, when read; an unread one is taken for Next 16.
 * @returns `false` from Next {@link NEXT_WITHOUT_WEBPACK_MAJOR} on, its pre-releases included.
 * @example takesWebpack('16.5.3') // => true
 */
export function takesWebpack(version: string | undefined): boolean {
  return (
    version === undefined ||
    !isNextAtLeast(version, NEXT_WITHOUT_WEBPACK_MAJOR, 0)
  )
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
