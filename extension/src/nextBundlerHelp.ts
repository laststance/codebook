import { ENTRY_MISS_API, NEXT_BUNDLER_API } from './constants'
import { FORMS_ON_WEBPACK } from './utils/formsOnWebpack'

/** With which bundler a Next app runs, word for word in the help and the README. */
const NEXT_BUNDLER_SENTENCE =
  'Codebook starts your Next app with the bundler that its own `dev` script starts: Turbopack for most apps from Next 16 on, webpack where the script or an earlier Next chooses it.'

/**
 * Builds the `bundler` key of `nextSupport` in `codebook://help/repository-browser`: how a run finds its bundler, which runs still need webpack and where the answer stands.
 *
 * Why it exists: the forms come from {@link FORMS_ON_WEBPACK}, so the help names one no longer than a run keeps it on webpack. Called by {@link nextHelp}.
 * @returns The rule, the names of the forms and what a chat reads and does.
 * @example nextBundlerHelp().stillOnWebpack.includes('a run that declares library') // => true
 */
export function nextBundlerHelp() {
  return {
    rule: `${NEXT_BUNDLER_SENTENCE} Nothing in the configuration names it. A dev script is followed through the scripts it runs and through a concurrently with one quoted next dev; from one that Codebook cannot follow, the run takes the one bundler option its text names (none when it starts another next dev without an option), else, unless the text starts next dev itself, the one on which the scripts agree that it runs (run-p dev:*), else the bundler that the installed Next starts with by itself. A next.config that switches to another bundler, such as Rspack, is followed: the run then reads its build as one of webpack.`,
    pauses: `Under both bundlers a stop in a page of either router and in a server render (getServerSideProps and getStaticProps too) pauses while the entry page loads (afterOperation 0), and so does one in code that runs once as its file is loaded, on webpack only in an app without a Pages folder. A stop in such a page, in a server render, in a Server Action, in a route handler, in an API route or in the project's proxy or middleware pauses when it follows an operation (afterOperation 1 or more). On Turbopack a stop in the proxy or middleware pauses at the load of the first page too (operationsSeveralPages/guardOfAPage). There the stops of the entry load pause in the order in which the code ran, whichever side it ran on. Turbopack builds a page only when it is asked for: what webpack refuses before the browser opens with NEXT_STOP_NOT_SEALED (a line without code, a file the page does not use, a server stop in a client component) is there told once the stop was missed, with what was seen of it; the run goes on without it, from API ${ENTRY_MISS_API} on at the entry load too. A server stop in a page or layout that declares the edge runtime, in the form of either router, is refused there before anything starts (NEXT_STOP_NOT_SEALED, details.reason page-edge-runtime).`,
    stillOnWebpack: FORMS_ON_WEBPACK.map(({ name }) => name),
    stillOnWebpackRule:
      "A run with one of these uses webpack although the app's own start uses Turbopack, for as long as the installed Next has webpack; Next 17 comes without it, and such a run is refused there before anything starts (NEXT_UNSUPPORTED_SETTING, details.reason needs-webpack).",
    read: `nextBundler { bundler, reason }, API ${NEXT_BUNDLER_API} or later (before it every run used webpack): in the next-dev-webpack readiness of codebook_status and in each of its packages, for a run that declares none of these; in the run resource, for the run itself. The adapter is named next-dev-webpack for either bundler.`,
    whenWebpackFails:
      'When a run that such a form kept on webpack fails to start or to build the page, the failure names the form, what to declare instead and the command Codebook ran: declare that and start once more, or say what was not observed; the app is not at fault when it works with its own next dev.',
  }
}
