/** How a run came to its session, as far as it decides what the learner can do about another site. */
export type SessionOfRun =
  /** The learner's saved session. */
  | 'saved'
  /** A new profile, because none was saved. */
  | 'none-saved'
  /** A new profile, because the configuration declares `session: "fresh"`. */
  | 'declared-fresh'
  /** A new profile, because a run of a package below the root uses no saved session. */
  | 'package-root'
  /** A new profile, because no session is saved for an application of this kind. */
  | 'none-kept'
  /** The learner opens the application through a proxy of their own, whose session the command does not set up. */
  | 'behind-proxy'

/** What the learner can do when another site waits for somebody, by the session of the run. */
const WAY_ON: Record<SessionOfRun, string> = {
  saved:
    'sign in there once more with Codebook: Set Up Saved Session…, and start again.',
  'none-saved':
    'do that once with Codebook: Set Up Saved Session…, and start again.',
  'declared-fresh':
    'do that once with Codebook: Set Up Saved Session…, and start again without session: "fresh", which knows no sign-in.',
  'package-root':
    'this run cannot pass it: a run with a packageRoot uses no saved session. Explain that part from the source, and say so.',
  'none-kept':
    'this run cannot pass it: Codebook keeps no saved session for an application of this kind. Explain that part from the source, and say so.',
  'behind-proxy':
    'sign in there once at the address of your proxy: start a run without session: "fresh" that opens a page behind the sign-in and names the sign-in page in signInPaths, and press Set Up Saved Session… in its notice. Then start this run again.',
}

/**
 * Says where the page stands when it did not come back from another site, and what can be done about it; the site itself is named by no address.
 *
 * Why it exists: a sign-in service leads back by itself only for a visitor whom it knows, and how the run's browser gets to be known depends on the session it started with.
 * Called by {@link ConfiguredBrowserRun} for the wait before an operation and for the wait for a result, each of which puts its own time before it.
 * @param isUnreachable - Whether Chrome could not reach that site.
 * @param session - How the run came to its session.
 * @returns The end of the sentence, from "the page …" on.
 * @example otherSiteWords(false, 'none-saved') // => 'the page is still on another site, where Codebook sends nothing. When that site waits for somebody to sign in, do that once with …'
 */
export function otherSiteWords(
  isUnreachable: boolean,
  session: SessionOfRun,
): string {
  if (isUnreachable)
    return 'Chrome could not reach the other site that the page went to. Check the address the application is set up with, and the network, and start again.'
  return `the page is still on another site, where Codebook sends nothing. When that site waits for somebody to sign in, ${WAY_ON[session]}`
}
