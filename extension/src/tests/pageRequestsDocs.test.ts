import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { API_VERSION, PAGE_REQUESTS_MINIMUM_API } from '../constants'
import { readResource } from '../resources'

import { createHarness } from './helpers'

/** The part of `codebook://help/repository-browser` the help test reads; every other key is left unread. */
type PageRequestsHelpResource = {
  pageRequests?: { anchor: string; fields: Record<string, string> }
}

/**
 * Reads a file the extension package ships; tests run from `dist/tests`.
 * @param segments - The path below the package root.
 * @returns The file's text.
 * @example await readPackaged('skills', 'codebook', 'SKILL.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

// Value: protects=the bundled skill tells the chat, within the first 46,080 bytes that Antigravity's agent reads, to say the page sent a request only when pageRequests lists it, that a listed request was sent before the pause, to say "not observed yet" (never "none was sent") at a pause before the request and only "not among the listed ones" when requests are omitted, to keep that wording in the chat, the saved explanation, the closing answer and the saved summary and which wordings state an absence as a fact (Cycle 0166 Task 5.1: two chats wrote "has not been reached yet" and "never sent a request until" beside the relayed sentence), that answered is no completed response, that, when answeredBy reads browser-cache or service-worker, Codebook did not observe whether the server was asked (never that the server answered, never that it was not asked), that the absence of a request to another origin says nothing, to say Codebook did not observe the requests when the fact is unavailable or the API is older, and to keep a listed request apart from the line that caused it; fails_when=one of these rules, the API 1.48 gate or the unsettled-list clause leaves the paragraph, the paragraph moves out of the browser-run guidance (or the Browser runs paragraph it follows is gone), or its last byte reaches offset 46,080; no_claim=that a chat follows the paragraph (native checks own that)
test('the bundled skill states the pageRequests rules for a browser pause inside its first 46,080 bytes', async () => {
  // Arrange
  const skill = await readPackaged('skills', 'codebook', 'SKILL.md')
  const start = skill.indexOf('**Page requests (API 1.48).**')
  const end = skill.indexOf('\n', start)
  const paragraph = skill.slice(start, end)
  // Act
  const lastByteOffset = Buffer.byteLength(skill.slice(0, end)) - 1
  const missing = [
    'When `codebook_status` reports API 1.48 or later (compare the number after the dot as a whole number)',
    'each pause of a browser run with operations carries `pageRequests`',
    'Say the page sent a request only when `pageRequests.requests` lists it',
    'relay `pageRequests.sentence` as it is',
    'Every listed request was sent at or before the pause, so at a browser pause none of them is the request the paused line is about to send',
    'When it lists no request for what the paused code is about to do (an empty list, or a list without that path) and `omitted` is 0',
    'say that no such request was observed yet at this pause, never that none was sent',
    'a source line alone never proves a sent request',
    'when `omitted` is above 0, say only that the request is not among the listed ones',
    "In an `apiServer` run the pause's `apiRequest` names an observed request too, also when `pageRequests` does not list it (only the window's first eight are listed); a listed path that ends with `[masked]` was cut at a learner secret, so compare it with another path only up to that segment.",
    'Both wordings hold wherever you write about that pause: in the chat, in the explanation you save for it, in your closing answer and in the summary you save.',
    '"Has not sent it yet", "the server has not been reached yet", "has not started talking to the server" and "never sent a request until this line ran" each state an absence as a fact; write that no such request was observed (when `omitted` is above 0, that it is not among the listed ones) instead.',
    "`answered` means that the response's status arrived, not that the response is complete",
    'When `answeredBy` reads `browser-cache` or `service-worker`, the answer came from there, and Codebook did not observe whether the server was asked: never say that the server answered it, and never that it was not asked.',
    'When `settled` is `false` the list may be incomplete: say so',
    "When `available` is `false` or the API is older than 1.48, say that Codebook did not observe the page's requests",
    'and a request to another origin is never listed, so its absence says nothing.',
    'A listed request is an observed fact; which line of code caused it is source reasoning',
  ].filter((phrase) => !paragraph.includes(phrase))
  const browserRunsStart = skill.indexOf('**Browser runs.**')
  // Assert
  assert.deepEqual(missing, [])
  assert.ok(browserRunsStart >= 0)
  assert.ok(browserRunsStart < start)
  assert.ok(start < skill.indexOf('**A Next app below the repository root'))
  assert.equal(lastByteOffset < 46_080, true)
})

// Value: protects=codebook://help/repository-browser serves a "Page requests" section that names every field of the pageRequests fact (14, answeredBy included), what the window is, that only eight requests of it are listed and omitted counts the rest only when all eight are listed, that an answer of the browser's cache or a service worker leaves it unobserved whether the server was asked, that a path reads [masked] from the segment that holds a learner secret, that only method and path are kept, that the fact is live only and the rules for what the chat says, the rule that the "no request was observed" wording holds in every text about the pause included; fails_when=a field, the window, the eight-request limit, the path-only rule, the live-only note or a rule is missing from the served help, or the section is not served at all; no_claim=that the fields match the run's runtime object (the run tests own that)
test('the served repository-browser help documents the pageRequests fact, its window, its limits and the rules for the chat', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser',
  )
  const help: PageRequestsHelpResource = JSON.parse(
    'text' in resource ? resource.text : '{}',
  )
  const section = help.pageRequests
  const text = JSON.stringify(section ?? {})
  const missing = [
    'Oldest first',
    'at most the first eight of the window',
    'Only the method and the path are kept, never a query, a fragment, a header or a body',
    'The fact is live only',
    'never describe a request list as part of the replay',
    'relay pageRequests.sentence as it is',
    'Every listed request was sent at or before the pause',
    'and omitted is 0, say that no such request was observed yet at this pause. Never say that none was sent',
    'When omitted is above 0, say only that the request is not among the listed ones',
    // The served text is read as JSON, where a double quote is escaped, so these pins hold no quote.
    "In a run with an apiServer the pause's apiRequest names an observed request too, also when pageRequests does not list it (only the window's first eight are listed).",
    'A listed path that ends with [masked] was cut at a learner secret, so compare it with another path only up to that segment.',
    'Both wordings (no such request was observed yet; not among the listed ones when omitted is above 0) hold wherever you write about that pause: in the chat, in the explanation you save for it, in your closing answer and in the summary you save.',
    'has not sent it yet',
    'the server has not been reached yet',
    'has not started talking to the server',
    'never sent a request until this line ran',
    'states an absence as a fact, which Codebook did not observe.',
    "answered says that the response's status arrived, not that the response is complete",
    'When answeredBy is present, say where the answer came from; never say that the server answered the request, and never that the server was not asked.',
    "Present only when the answer did not come straight from the network: browser-cache (the browser's own cache gave the answer; it may have confirmed it with the server) or service-worker (a service worker gave the answer; it may have passed the request on). Codebook did not observe whether the server was asked.",
    'From the segment that holds a learner secret onward the path reads [masked].',
    "How many accepted requests of the window lie beyond its first eight. It is counted only when all of those first eight are listed at this pause; when the pause's own time left one of them out, every later request was sent after the pause too, and omitted is 0. A request you look for may be among the omitted ones.",
    "the last operation whose input was sent at or before the pause's own time",
    'Each is { method, path, type, sentAfterMs, state, status?, answeredBy? }.',
    'A request to any other origin is never listed, so its absence says nothing',
    "A pause before the page's entry load was requested",
    'When settled is false, say that the list may be incomplete',
    "say that Codebook did not observe the page's requests",
    'which line of code caused it is source reasoning',
  ].filter((phrase) => !text.includes(phrase))
  // Assert
  assert.equal(
    section?.anchor,
    'codebook://help/repository-browser#page-requests',
  )
  assert.deepEqual(Object.keys(section?.fields ?? {}), [
    'available',
    'sinceOperation',
    'requests',
    'requests[].method',
    'requests[].path',
    'requests[].type',
    'requests[].sentAfterMs',
    'requests[].state',
    'requests[].status',
    'requests[].answeredBy',
    'omitted',
    'settled',
    'basis',
    'sentence',
  ])
  assert.deepEqual(missing, [])
})

// Value: protects=the packaged README tells a learner that each pause of a browser run with operations carries the requests Codebook observed the page send, listed by method and path only, that an answer of the browser's cache or a service worker says so, that the chat says "not observed yet" and never "none was sent", also in the explanation, the closing answer and the summary it saves, and that the replay does not show the list yet; fails_when=the bullet or one of its sentences leaves the README, or the MCP API paragraph stops naming API 1.48 as additive with its pageRequests fact; no_claim=that the run produces the fact (the run tests own that)
test('the README describes the pageRequests fact, what the chat says with it and that the replay does not show it yet', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const missing = [
    "- **Page requests at each pause (MCP API 1.48).** Each pause of a browser run with operations carries `pageRequests`, the requests Codebook observed the page send to the application since the last operation's input",
    "a pause before the page's entry load is requested carries none",
    "Only `http` and `https` requests to the application's own origin count, and in a run with an `apiServer` those to that API server; a request to another origin is never listed.",
    "A request is listed by method and path only, never with its query, a header or a body, oldest first, as the window's first eight requests sent at or before the pause",
    "its response's status arrived (the response itself may still be arriving), or it failed or was cancelled, and when the browser's own cache or a service worker gave the answer, it says so, because Codebook then did not observe whether the server was asked;",
    'when the window holds more than the eight listed, it says only that the request is not among the listed ones',
    "The chat says the page sent a request only when the list shows it and relays the fact's sentence as it is",
    'it says that no such request was observed yet, never that none was sent, because a source line alone does not prove a sent request',
    'and it keeps that wording in the explanation it saves, in its closing answer and in the summary it saves, where it never writes that the page has not sent a request or that the server has not been reached;',
    'From the segment that holds a learner secret onward, a listed path reads `[masked]`.',
    "In a run with an `apiServer`, a request that the pause's `apiRequest` names counts as observed too.",
    "A secret the learner typed for the run is not saved with that request: from the segment that holds it, the request's path reads `[masked]`, in the live `apiRequest` fact and in the saved study alike.",
    "When the list may be incomplete (`settled: false`) or the editor did not let Codebook observe the page's requests (`available: false`), the sentence says so",
    'The fact is live only: the saved study and its replay do not keep the list in this version, so the replay does not show it yet.',
    'API 1.48 is additive: each pause of a browser run with operations carries `pageRequests`',
    '(see **Page requests at each pause (MCP API 1.48)** under **Declare a web flow as operations**)',
  ].filter((phrase) => !readme.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
})

// Value: protects=the build serves MCP API 1.48 with its own minimum constant, the bundled skill is version 1.0.107 and the README names both as current; fails_when=API_VERSION, PAGE_REQUESTS_MINIMUM_API, the skill's metadata version or the README's current-API and skill-version sentences name another value; no_claim=the value of any older pin (each docs test pins the version it reads)
test('the build, the bundled skill and the README name MCP API 1.48 and skill 1.0.107 as current', async () => {
  // Arrange
  const skill = await readPackaged('skills', 'codebook', 'SKILL.md')
  const readme = await readPackaged('README.md')
  // Act / Assert
  assert.equal(API_VERSION, '1.48')
  assert.equal(PAGE_REQUESTS_MINIMUM_API, '1.48')
  assert.ok(skill.includes('metadata:\n  version: "1.0.107"\n'))
  assert.ok(
    readme.includes(
      'with **MCP API 1.48** (`codebook_status` reports the installed build). API 1.48 is additive:',
    ),
  )
  assert.ok(readme.includes('updates to **1.0.107**'))
})
