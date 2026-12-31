import { CHROME_BASIC_PASSWORD_STORE_ARGUMENT } from '../../constants'

/** What {@link ownedChromeArguments} needs to name one Codebook-spawned Chrome. */
type OwnedChromeArgumentOptions = {
  /** The user-data-dir the browser opens; never the learner's own profile. */
  profile: string
  /** `port` opens a random debugging port (the extension run); `pipe` talks over file descriptors 3 and 4 and exposes no port. */
  debugging: 'pipe' | 'port'
  /** `true` for a browser nobody watches; `false` for one the learner types into. */
  headless: boolean
  /** The first page. */
  startUrl: string
  /** Caps `--disk-cache-size` when set, so a saved-session folder keeps cookies and storage but little cache. */
  diskCacheBytes?: number
  /** The whole `--host-resolver-rules=MAP <host> <address>` switch of a run that declares `reverseProxy` (API 1.40), from {@link hostResolverRuleOf}: it pins the declared host to the address Codebook checked. Absent for every other browser. */
  hostResolverRules?: string
}

/**
 * Lists the command-line switches of a Chrome that Codebook spawns for itself: one builder for the extension run's headless browser and the saved-session setup's headed one.
 * Called by the owned extension launch and by the setup browser ({@link signInBrowserArguments}). Never `--enable-unsafe-extension-debugging`, `--load-extension` or `--disable-extensions-except`.
 * @param options - The profile folder, the debugging form, headless or not, the first page, an optional cache cap and an optional host pin.
 * @returns The arguments after the executable.
 * @example
 * ownedChromeArguments({ profile: '/p', debugging: 'port', headless: true, startUrl: 'about:blank' })
 * // => ['--remote-debugging-port=0', '--headless=new', '--disable-renderer-backgrounding', '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--user-data-dir=/p', 'about:blank']
 */
export function ownedChromeArguments(
  options: OwnedChromeArgumentOptions,
): string[] {
  return [
    options.debugging === 'port'
      ? '--remote-debugging-port=0'
      : '--remote-debugging-pipe',
    ...(options.headless
      ? [
          '--headless=new',
          // A page that Codebook opens behind another one, as the one that presses an extension's button, gets the computer's time like one in front: on a busy Mac it did not open within 5 s otherwise.
          '--disable-renderer-backgrounding',
        ]
      : []),
    '--no-first-run',
    '--no-default-browser-check',
    // Chrome never waits on a locked Linux keyring for its cookie key (Cycle 0139).
    CHROME_BASIC_PASSWORD_STORE_ARGUMENT,
    `--user-data-dir=${options.profile}`,
    ...(options.diskCacheBytes === undefined
      ? []
      : [`--disk-cache-size=${options.diskCacheBytes}`]),
    // The declared host stays pinned to the address Codebook checked (API 1.40); every other browser gets no rule.
    ...(options.hostResolverRules === undefined
      ? []
      : [options.hostResolverRules]),
    options.startUrl,
  ]
}
