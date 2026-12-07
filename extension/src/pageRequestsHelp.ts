import { PAGE_REQUESTS_MINIMUM_API } from './constants'

/**
 * Builds the "Page requests" section of `codebook://help/repository-browser`: what the `pageRequests` fact of a pause holds, which requests it lists, what it never keeps, that it is live only, and the rules for what the chat says with it.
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
        "Each pause of a browser run with operations (a version 3 configuration), of the browser or the server participant, carries pageRequests: the requests Codebook observed the page send to the application since the last operation's input. It lets you tell a stop before the page sends a request from a request that was observed. The same object is in the run resource's observations[], in the inspection resource and in the snapshot resource. A run of configuration version 1 or 2, and a run of another profile, carries none.",
      versionCheck: `Read pageRequests only when codebook_status reports API ${PAGE_REQUESTS_MINIMUM_API} or later (compare the number after the dot as a whole number). An older Codebook carries no pageRequests: then say that Codebook did not observe the page's requests.`,
      fields: {
        available:
          "true when Codebook observed the page's requests; false when it could not in this editor (the first line of the refusal is in sentence). With available false there are no other fields but basis and sentence.",
        sinceOperation:
          "The operation whose input opens the window: the last operation whose input was sent when the pause was read. 0 means since the entry navigation was requested, before the first operation's input.",
        requests:
          'Oldest first, the requests of the window that were sent at or before the pause, at most the first eight of the window. Each is { method, path, type, sentAfterMs, state, status? }.',
        'requests[].method': 'The HTTP method, such as GET or POST.',
        'requests[].path':
          "The URL's path only, with a learner secret masked. Never a query, a fragment, a header or a body.",
        'requests[].type': 'document, xhr or fetch.',
        'requests[].sentAfterMs':
          "Milliseconds between the window's start (the operation's input, or the entry navigation for window 0) and the request.",
        'requests[].state':
          "unanswered (no answer yet when the fact was built), answered or failed. The state is as it stands when the fact is built, after Codebook confirmed with the page's connection that it had received what the page had sent.",
        'requests[].status':
          "The response's status code, present only when state is answered.",
        omitted:
          'How many accepted requests of the window lie beyond the eight listed, counted when the fact is built. They are not listed, and a few of them may have been sent while the pause was being read.',
        settled:
          "false when the page's connection did not confirm in time (or refused the confirmation), so the list may miss a request. The pause is still committed.",
        basis:
          'Always observed: the fact is what Codebook saw, not source reasoning.',
        sentence:
          'The wording to relay as it is. It names only what was observed: it never says that a request was caused by the paused code and never that none was sent, only that none was observed.',
      },
      window:
        "The window of a pause is the time between the last operation's input and the pause (or, before the first operation, between the entry navigation and the pause). A request the page sends after the pause's own time, the moment Codebook first observed the pause, belongs to no earlier pause's fact.",
      kept: "A request counts only when it goes to the application's own origin and is a document, XHR or fetch request; the development server's own tooling requests (hot updates, static chunks and the like) are left out. Only the method and the path are kept, never a query, a fragment, a header or a body.",
      live: 'The fact is live only. A saved study and its replay do not keep the list in this version, so never describe a request list as part of the replay.',
      rules: [
        'Say that the page sent a request only when pageRequests.requests lists it, and relay pageRequests.sentence as it is.',
        "When it lists no request for what the paused code is about to do (an empty list, or a list without that path), say that no such request was observed yet at this pause. Never say that none was sent: a source line alone never proves a sent request, and a request sent after the pause's own time is not in the list.",
        'When settled is false, say that the list may be incomplete. When omitted is above 0, say that more requests of the window are not listed.',
        "When pageRequests is absent or its available is false, say that Codebook did not observe the page's requests. Never read that as no request having been sent.",
        'A listed request is an observed fact; which line of code caused it is source reasoning, so label it as such and name the paused line as its cause only when the source shows it.',
      ],
    },
  }
}
