import { MILLISECONDS_PER_SECOND, PREREQUISITE_TIMEOUT_MS } from '../constants'

/** What an executable answers to `--version`, run by the caller within {@link PREREQUISITE_TIMEOUT_MS}; it rejects as Node's `execFile` does. */
type RunVersion = (binary: string) => Promise<string>

/** How {@link readChromeVersion} reaches the machine. */
type ChromeMachine = {
  platform: NodeJS.Platform
  /** Says whether a file stands at the path. */
  exists: (path: string) => Promise<boolean>
  /** Says whether the user may execute the file. */
  isExecutable: (path: string) => Promise<boolean>
  /** Reads a small text file; rejects when it cannot. */
  readText: (path: string) => Promise<string>
  runVersion: RunVersion
  /** How often an executable that does not answer in time is asked: once for a status, which is read again, and twice for a start. */
  attempts: number
}

/** What {@link readChromeVersion} found: the version text, or the one sentence that says why there is none. */
type ChromeVersionRead = { version: string } | { missing: string }

/** The executable of a macOS application bundle: its bundle and its name. */
const BUNDLE_EXECUTABLE = /^(.+\.app\/Contents)\/MacOS\/([^/]+)$/

/** The version a bundle states in its `Info.plist`, when that file is written as XML, as Chrome's and Chromium's are. */
const BUNDLE_VERSION =
  /<key>CFBundleShortVersionString<\/key>\s*<string>(\d+(?:\.\d+)+)<\/string>/

/** What a learner does about a Chrome that is not there or does not run. */
const CONFIGURE_CHROME =
  'codebook.chromeExecutable: configure an installed executable Chrome.'

/**
 * Reads a Chrome's version from its macOS application bundle, which takes one small file and never starts Chrome.
 * @param binary - The executable's path.
 * @param machine - The system, and how a file is read.
 * @returns The text `--version` would print; `undefined` on another system, for an executable outside a bundle, and for a bundle that does not state its version in XML.
 * @example await bundleVersionOf('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', machine) // => 'Google Chrome 159.0.8154.113'
 */
async function bundleVersionOf(
  binary: string,
  machine: ChromeMachine,
): Promise<string | undefined> {
  const [, bundle, name] =
    (machine.platform === 'darwin' && BUNDLE_EXECUTABLE.exec(binary)) || []
  if (!bundle || !name) return undefined
  const plist = await machine.readText(`${bundle}/Info.plist`).catch(() => '')
  const version = BUNDLE_VERSION.exec(plist)?.[1]
  return version && `${name} ${version}`
}

/** Says whether `execFile` ended a program because its time ran out, not because the program failed. @example isTimeout(Object.assign(new Error(), { killed: true })) // => true */
function isTimeout(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    Reflect.get(error, 'killed') === true
  )
}

/** Asks the executable itself for its version. @returns The printed text, `''` when it does not run or prints none, or `undefined` when it did not answer in time. */
async function printedVersionOf(
  binary: string,
  runVersion: RunVersion,
): Promise<string | undefined> {
  try {
    return (await runVersion(binary)).trim()
  } catch (error) {
    return isTimeout(error) ? undefined : ''
  }
}

/**
 * Reads the version of the Chrome the prerequisite check found, and tells a Chrome that is there but slow from one that is missing or broken.
 *
 * Why it exists: on a loaded machine `Chrome --version` did not answer in time, the status asked for a setting that was right, and the chat sent the learner to it. Called by {@link createEnvironment} for the status and for every start that needs Chrome.
 * @param binary - The executable the lookup named.
 * @param machine - The system and how it is reached.
 * @returns The version text, or the sentence for `missing`: no file at the path, a file without the permission to execute it, one that does not run or prints no version, or no answer in time, which asks for no setting.
 * @example
 * await readChromeVersion('/usr/bin/google-chrome', machine) // => { version: 'Google Chrome 156.0.8078.74' }
 * await readChromeVersion('/opt/gone', machine) // => { missing: 'codebook.chromeExecutable: configure an installed executable Chrome. There is no file at /opt/gone.' }
 */
export async function readChromeVersion(
  binary: string,
  machine: ChromeMachine,
): Promise<ChromeVersionRead> {
  // Asked before the bundle, which states its version whether or not its executable can run.
  if (!(await machine.isExecutable(binary))) {
    const reason = (await machine.exists(binary))
      ? `${binary} is not executable: it lacks the execute permission.`
      : `There is no file at ${binary}.`
    return { missing: `${CONFIGURE_CHROME} ${reason}` }
  }
  const bundled = await bundleVersionOf(binary, machine)
  if (bundled) return { version: bundled }
  for (let attempt = 0; attempt < machine.attempts; attempt++) {
    const version = await printedVersionOf(binary, machine.runVersion)
    if (version) return { version }
    if (version === '')
      return {
        missing: `${CONFIGURE_CHROME} ${binary} does not run, or prints no version for --version.`,
      }
  }
  return {
    missing: `Chrome is installed at ${binary}, but did not print its version within ${PREREQUISITE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s: the machine is busy. No setting is wrong. Read codebook_status again in a moment, then start.`,
  }
}
