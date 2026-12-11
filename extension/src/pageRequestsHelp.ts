import {
  API_REQUEST_PATH_LIMIT_CHARS,
  PAGE_REQUEST_STATUS_MAX,
  PAGE_REQUEST_STATUS_MIN,
  PAGE_REQUESTS_MINIMUM_API,
  PAGE_REQUESTS_REASON_LIMIT_CHARS,
  PAGE_NOT_DRAWN_STUDY_VERSION,
  PAGE_REQUESTS_STUDY_VERSION,
  REDACTED_CITATION_STUDY_VERSION,
  REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS,
} from './constants'

/**
 * The Codebook bound of format 26, which {@link PAGE_REQUESTS_FORMAT_CLAUSE} carries in parentheses.
 *
 * Why it exists: a sentence that offers format 26 beside a base format and gives only the base format's bound ("Codebook 0.2.85 and older list it"), or no bound, reads as if that were format 26's bound too, while every Codebook up to 0.2.162.0 lists a format 26 study as saved by a newer one.
 *
 * @example
 * `${PAGE_REQUESTS_FORMAT_CLAUSE}` // => 'or format 26 when a pause holds pageRequests (Codebook 0.2.162.0 and older do not open a format 26 study), or format 27 when a server pause holds pageDrawn: false (Codebook 0.2.165.0 and older do not open a format 27 study)'
 */
const PAGE_REQUESTS_FORMAT_BOUND = `Codebook 0.2.162.0 and older do not open a format ${PAGE_REQUESTS_STUDY_VERSION} study`

/**
 * The Codebook bound of format 27, which {@link PAGE_REQUESTS_FORMAT_CLAUSE} carries after format 26's.
 *
 * Why it exists: a study in which a server pause holds `pageDrawn: false` is format 27 (API 1.50), which every Codebook up to 0.2.165.0 lists as saved by a newer one, so a sentence that offers format 27 gives its own bound, as it does for format 26.
 *
 * @example
 * PAGE_NOT_DRAWN_FORMAT_BOUND // => 'Codebook 0.2.165.0 and older do not open a format 27 study'
 */
const PAGE_NOT_DRAWN_FORMAT_BOUND = `Codebook 0.2.165.0 and older do not open a format ${PAGE_NOT_DRAWN_STUDY_VERSION} study`

/**
 * The clause that follows every base format a repository-browser help names as the format a version 3 study is saved as, after a comma, with the own Codebook bounds of formats 26 and 27: `saved as study format 10 (.study.v10.json), ${PAGE_REQUESTS_FORMAT_CLAUSE}, with …`.
 *
 * Why it exists: since API 1.49 {@link studyFormatOfEvidence} saves a version 3 study in which a pause holds `pageRequests` as format 26, nearly every new browser study, so a sentence that names only the base format would tell the chat a format and a file the study does not have. Since API 1.50 a study in which a server pause holds `pageDrawn: false` is format 27 instead, whatever else it holds. With the clause each such sentence is true on its own, its bounds included; {@link PAGE_REQUESTS_STUDY_FORMAT_HELP} states the whole rule once.
 * Used by every help that names a saved format: {@link viteHelp}, {@link apiServerHelp}, {@link reactScriptsHelp}, {@link staticPageHelp}, {@link expoWebHelp}, {@link nextHelp}, {@link operationsHelp} and {@link serverRenderHelp}.
 *
 * @example
 * `A nested Vite run is saved as study format 10 (.study.v10.json), ${PAGE_REQUESTS_FORMAT_CLAUSE}, with packageRoot in its configuration.`
 */
export const PAGE_REQUESTS_FORMAT_CLAUSE = `or format ${PAGE_REQUESTS_STUDY_VERSION} when a pause holds pageRequests (${PAGE_REQUESTS_FORMAT_BOUND}), or format ${PAGE_NOT_DRAWN_STUDY_VERSION} when a server pause holds pageDrawn: false (${PAGE_NOT_DRAWN_FORMAT_BOUND})`

/** The Codebook bound of format 28, stated in {@link PAGE_REQUESTS_STUDY_FORMAT_HELP} and `retainedFormats`. */
const REDACTED_CITATION_FORMAT_BOUND = `Codebook 0.2.167.0 and older do not open a format ${REDACTED_CITATION_STUDY_VERSION} study`

/**
 * The format 26, 27 and 28 rule, served once at the end of {@link REPOSITORY_BROWSER_START_HERE}, the first key of `codebook://help/repository-browser`, which every reader of the resource passes before any section that names a base format.
 *
 * Why it exists: the sections name a study's base format followed by {@link PAGE_REQUESTS_FORMAT_CLAUSE}; these sentences say what formats 26, 27 and 28 keep, which Codebook opens each, and that a study without those fields keeps its base format, as {@link studyFormatOfEvidence} and {@link baseStudyFormatOf} decide.
 *
 * @example
 * `… read viteApiServer. ${API_SERVER_PAGE_ROUTE_RULE} ${PAGE_REQUESTS_STUDY_FORMAT_HELP}`
 */
export const PAGE_REQUESTS_STUDY_FORMAT_HELP = `From API 1.49 a version 3 study in which a pause holds pageRequests is saved as format ${PAGE_REQUESTS_STUDY_VERSION} (.study.v${PAGE_REQUESTS_STUDY_VERSION}.json) with every field and rule of its base format, the format each section below names before the words: ${PAGE_REQUESTS_FORMAT_CLAUSE}. Codebook 0.2.162.0 and older list a format ${PAGE_REQUESTS_STUDY_VERSION} study as saved by a newer Codebook and do not open it. A study none of whose pauses holds the fact keeps its base format and opens as before; nearly every new browser study holds it. From API 1.50 a version 3 study in which a server pause holds pageDrawn: false is saved as format ${PAGE_NOT_DRAWN_STUDY_VERSION} (.study.v${PAGE_NOT_DRAWN_STUDY_VERSION}.json) with every field and rule of the format it would otherwise take, pageRequests included; ${PAGE_NOT_DRAWN_FORMAT_BOUND}, and they list it as saved by a newer Codebook. From API 1.51 any study (configuration version 1, 2 or 3) that holds redacted citations, indexed inspection keys, redacted type facts, withheld HTTP methods or redacted capture hashes for a learner secret is saved as format ${REDACTED_CITATION_STUDY_VERSION} (.study.v${REDACTED_CITATION_STUDY_VERSION}.json) with every field and rule of the format it would otherwise take, pageRequests and pageDrawn included; ${REDACTED_CITATION_FORMAT_BOUND}, and they list it as saved by a newer Codebook.`

/**
 * Builds the "Page requests" section of `codebook://help/repository-browser`: what the `pageRequests` fact of a pause holds, which requests it lists, what it never keeps, that a study saved from API 1.49 keeps it and its replay shows it, and the rules for what the chat says with it.
 *
 * Why it exists: a chat at a browser pause before the page's request can only say that its code "is about to" send one, unless it knows that Codebook lists the requests it observed; it must also know that an empty list proves nothing was observed yet, never that nothing was sent. The skill's paragraph points here for the fields.
 * Called by the resource reader for the repository-browser help, which spreads it after {@link savedSessionHelp}.
 *
 * @returns The key `pageRequests` to spread into the help object.
 * @example
 * const help = { ...savedSessionHelp(), ...pageRequestsHelp() }
 * help.pageRequests.anchor // => 'codebook://help/repository-browser#page-requests'
 */
export function pageRequestsHelp() {
  return {
    pageRequests: {
      anchor: 'codebook://help/repository-browser#page-requests',
      minimumApi: PAGE_REQUESTS_MINIMUM_API,
      summary:
        "Each pause of a browser run with operations (a version 3 configuration), of the browser or the server participant, carries pageRequests once the page's entry load was requested: the requests Codebook observed the page send to the application since the last operation's input. It lets you tell a stop before the page sends a request from a request that was observed. The same object is in the run resource's observations[], in the inspection resource and in the snapshot resource. A pause before the page's entry load was requested (Codebook's own readiness request), a run of configuration version 1 or 2, and a run of another profile carry none.",
      versionCheck: `Read pageRequests only when codebook_status reports API ${PAGE_REQUESTS_MINIMUM_API} or later (compare the number after the dot as a whole number). An older Codebook carries no pageRequests: then say that Codebook did not observe the page's requests.`,
      fields: {
        available: `true when Codebook observed the page's requests; false when it could not in this editor (the first line of the refusal is in sentence, at most its first ${PAGE_REQUESTS_REASON_LIMIT_CHARS} characters: a longer line is cut and ends with …). With available false there are no other fields but basis and sentence.`,
        sinceOperation:
          "The operation whose input opens the window: the last operation whose input was sent at or before the pause's own time. 0 means since the entry navigation was requested, before the first operation's input.",
        requests:
          'Oldest first, the requests of the window that were sent at or before the pause, at most the first eight of the window. Each is { method, path, type, sentAfterMs, state, status?, answeredBy? }.',
        'requests[].method':
          'The HTTP method, such as GET or POST, or [masked] from API 1.51 when the method matches an active learner secret.',
        'requests[].path': `The URL's path only, never a query, a fragment, a header or a body. A path is listed exactly as the page sent it, or it reads /[masked]; it is never listed in part. It is listed only when each of its segments is written in plain characters (ASCII letters, digits and . _ ~ - , @ : =), the path is at most ${API_REQUEST_PATH_LIMIT_CHARS.toLocaleString('en-US')} characters long (${REQUEST_PATH_QUERY_AND_FRAGMENT_LIMIT_CHARS.toLocaleString('en-US')} with its query and fragment), and Codebook finds no learner secret and no value the run's mask hides (an env-file value such as /api/v1) in the request's URL after its origin: in its path, its query or its fragment. A learner secret typed in an earlier run since this editor window loaded counts too, and while a learner secret holds a . or .. segment every path reads /[masked].`,
        'requests[].type': 'document, xhr or fetch.',
        'requests[].sentAfterMs':
          "Milliseconds between the window's start (the operation's input, or the entry navigation for window 0) and the request.",
        'requests[].state':
          "unanswered: no response had started when the fact was built. answered: the response's status code arrived (it is in status when it is one Codebook lists); its body may still be arriving, so answered does not say that the server finished the request. failed: the request failed or the page cancelled it. The state is as it stands when the fact is built, after Codebook confirmed with the page's connection that it had received what the page had sent.",
        'requests[].status': `The response's status code, present only when state is answered and the code is a whole number from ${PAGE_REQUEST_STATUS_MIN} to ${PAGE_REQUEST_STATUS_MAX}: an answered request without status got a code outside that range.`,
        'requests[].answeredBy':
          "Present only when the answer did not come straight from the network: browser-cache (the browser's own cache gave the answer; it may have confirmed it with the server) or service-worker (a service worker gave the answer; it may have passed the request on). Codebook did not observe whether the server was asked.",
        omitted:
          "How many accepted requests of the window lie beyond its first eight. It is counted only when all of those first eight are listed at this pause; when the pause's own time left one of them out, every later request was sent after the pause too, and omitted is 0. A request you look for may be among the omitted ones.",
        settled:
          "false when the page's connection did not confirm in time (or refused the confirmation), so the list may miss a request. The pause is still committed.",
        basis:
          'Always observed: the fact is what Codebook saw, not source reasoning.',
        sentence:
          'The wording to relay as it is. It names only what was observed: it never says that a request was caused by the paused code and never that none was sent, only that none was observed.',
      },
      window:
        "The window of a pause is the time between the last operation's input and the pause (or, before the first operation, between the request of the entry load and the pause; a load Codebook repeats, as after the warm-up of a saved-session run, starts that window again). A request the page sends after the pause's own time, the moment Codebook first observed the pause, belongs to no earlier pause's fact.",
      kept: "A request counts only when it is an http or https request to the application's own origin (in a run with an apiServer also to that API server) and is a document, XHR or fetch request; the development server's own tooling requests (hot updates, static chunks, Metro's and Expo's development endpoints and the like) are left out. A request to any other origin is never listed, so its absence says nothing. Only the method and the path are kept, never a query, a fragment, a header or a body.",
      saved:
        "From API 1.49 a study saved from such a run keeps each pause's pageRequests exactly as the pause carried it, as study format 26 when at least one pause's fact was kept (27 when a server pause also holds pageDrawn: false), and its replay shows the fact's sentence with the selected moment. From API 1.51 a study that also holds Format 28 secret-redaction fields (such as a [masked] method in pageRequests) is saved as format 28 (Codebook 0.2.167.0 and older do not open a format 28 study). When no pause's fact was kept, the study keeps its older format and its replay shows no page-request line. A moment of such a study whose pause carried no fact reads: Page requests were not recorded at this moment. A study saved by an older Codebook holds no pageRequests, and its replay shows no page-request line, which says nothing about requests.",
      rules: [
        'Say that the page sent a request only when pageRequests.requests lists it, by method and path, and relay pageRequests.sentence as it is.',
        "In a run with an apiServer the pause's apiRequest names an observed request too, also when pageRequests does not list it (only the window's first eight are listed). /[masked] does not say what it hides, so compare two requests by their paths only when both are listed, and never say what /[masked] held.",
        'When a listed request has the method of the request in question and its path reads /[masked], it may be that request: say that a request with that method was observed whose path Codebook does not show, and never say that the request in question was not observed or that it is not among the listed ones.',
        "Every listed request was sent at or before the pause. At a browser pause the page's code stands still, so no listed request is the one the paused line is about to send, even when a listed request has the same method and path (a page that polls, for example).",
        "When it lists no request for what the paused code is about to do (an empty list, or a list without that path) and omitted is 0, say that no such request was observed yet at this pause. Never say that none was sent: a source line alone never proves a sent request, and a request sent after the pause's own time is not in the list. When omitted is above 0, say only that the request is not among the listed ones: it may be among the unlisted.",
        'Both wordings (no such request was observed yet; not among the listed ones when omitted is above 0) hold wherever you write about that pause: in the chat, in the explanation you save for it, in your closing answer and in the summary you save. A wording such as "has not sent it yet", "the server has not been reached yet", "has not started talking to the server" or "never sent a request until this line ran" states an absence as a fact, which Codebook did not observe.',
        'When settled is false, say that the list may be incomplete. When omitted is above 0, say that more requests of the window are not listed.',
        "answered says that the response's status arrived, not that the response is complete or that the server finished its work, and failed includes a request the page cancelled. Say that a request completed only when something you observed shows it. When answeredBy is present, say where the answer came from; never say that the server answered the request, and never that the server was not asked.",
        `When available is false, or codebook_status reports an API older than ${PAGE_REQUESTS_MINIMUM_API}, say that Codebook did not observe the page's requests wherever your explanation turns on a request, and never read that as no request having been sent. A pause that carries no pageRequests on API ${PAGE_REQUESTS_MINIMUM_API} or later (before the page's entry load was requested, or a run of another kind) says nothing about requests.`,
        'A listed request is an observed fact; which line of code caused it is source reasoning, so label it as such and name the paused line as its cause only when the source shows it.',
      ],
    },
  }
}
