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

// pregate-literal: API_VERSION=1.48 the paragraph's title and gate name API 1.48, the API that added the live fact, which stays 1.48 after the current API moved on
// Value: protects=the bundled skill tells the chat, within the first 46,080 bytes that Antigravity's agent reads, to say the page sent a request only when pageRequests lists it, that a listed request was sent before the pause, to say "not observed yet" (never "none was sent") at a pause before the request and only "not among the listed ones" when requests are omitted, to keep that wording in the chat, the saved explanation, the closing answer and the saved summary and which wordings state an absence as a fact (Cycle 0166 Task 5.1: two chats wrote "has not been reached yet" and "never sent a request until" beside the relayed sentence), that answered is no completed response, that, when answeredBy reads browser-cache or service-worker, Codebook did not observe whether the server was asked (never that the server answered, never that it was not asked), that the absence of a request to another origin says nothing, to say Codebook did not observe the requests when the fact is unavailable or the API is older, to keep a listed request apart from the line that caused it, and that from API 1.49 the saved study keeps the fact and its replay shows its sentence (Cycle 0167); fails_when=one of these rules, the API 1.48 gate, the unsettled-list clause or the API 1.49 saved-study sentence leaves the paragraph, the paragraph says the fact is live only, the paragraph moves out of the browser-run guidance (or the Browser runs paragraph it follows is gone), or its last byte reaches offset 46,080; no_claim=that a chat follows the paragraph (native checks own that)
test('the bundled skill states the pageRequests rules for a browser pause and that a saved study keeps the fact from API 1.49, inside its first 46,080 bytes', async () => {
  // Arrange
  const skill = await readPackaged('skills', 'codebook', 'SKILL.md')
  // pregate-literal: API_VERSION=1.48 the paragraph's title names API 1.48, the API that added the live fact
  const start = skill.indexOf('**Page requests (API 1.48).**')
  const end = skill.indexOf('\n', start)
  const paragraph = skill.slice(start, end)
  // Act
  const lastByteOffset = Buffer.byteLength(skill.slice(0, end)) - 1
  const missing = [
    // pregate-literal: API_VERSION=1.48 the skill's gate for the live fact names its minimum API, 1.48
    'When `codebook_status` reports API 1.48 or later (compare the number after the dot as a whole number)',
    'each pause of a browser run with operations carries `pageRequests`',
    'Say the page sent a request only when `pageRequests.requests` lists it',
    'relay `pageRequests.sentence` as it is',
    'From API 1.49 the saved study keeps the fact, and its replay shows that sentence with the selected moment.',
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
    // pregate-literal: API_VERSION=1.48 the skill names the live fact's minimum API, 1.48, for an older Codebook
    "When `available` is `false` or the API is older than 1.48, say that Codebook did not observe the page's requests",
    'and a request to another origin is never listed, so its absence says nothing.',
    'A listed request is an observed fact; which line of code caused it is source reasoning',
  ].filter((phrase) => !paragraph.includes(phrase))
  const browserRunsStart = skill.indexOf('**Browser runs.**')
  // Assert
  assert.deepEqual(missing, [])
  assert.doesNotMatch(paragraph, /live only/i)
  assert.ok(browserRunsStart >= 0)
  assert.ok(browserRunsStart < start)
  assert.ok(start < skill.indexOf('**A Next app below the repository root'))
  assert.equal(lastByteOffset < 46_080, true)
})

// Value: protects=codebook://help/repository-browser serves a "Page requests" section that names every field of the pageRequests fact (14, answeredBy included), what the window is, that only eight requests of it are listed and omitted counts the rest only when all eight are listed, that an answer of the browser's cache or a service worker leaves it unobserved whether the server was asked, that a path reads [masked] from the segment that holds a learner secret, that only method and path are kept, that from API 1.49 a saved study keeps the fact as format 26 and its replay shows the sentence with the selected moment (a moment without the fact reads the not-recorded sentence; a study of an older Codebook holds none), and the rules for what the chat says, the rule that the "no request was observed" wording holds in every text about the pause included; fails_when=a field, the window, the eight-request limit, the path-only rule, the saved-study rule or a rule is missing from the served help, the section still says the fact is live only, or the section is not served at all; no_claim=that the fields match the run's runtime object (the run tests own that), and that the replay shows the line (the replay and Study pane tests own that)
test('the served repository-browser help documents the pageRequests fact, its window, its limits, that a saved study keeps it, and the rules for the chat', async (context) => {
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
    "From API 1.49 a study saved from such a run keeps each pause's pageRequests exactly as the pause carried it, as study format 26, and its replay shows the fact's sentence with the selected moment.",
    'A moment of such a study whose pause carried no fact reads: Page requests were not recorded at this moment.',
    'A study saved by an older Codebook holds no pageRequests, and its replay shows no page-request line, which says nothing about requests.',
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
  assert.doesNotMatch(text, /live only/i)
})

/** The help keys that name the format a run of each adapter is saved as; every other key is left unread. */
type SavedFormatHelpResource = {
  vitePackageRoot: { studies: string }
  reactScriptsQuickStart: { studies: string }
  staticPageQuickStart: { studies: string }
  expoWebQuickStart: { studies: string }
  nextPackageRoot: { studies: string }
  operationsPress: { olderCodebook: string }
  serverRenderMigration: { table: { item: string; change: string }[] }
}

// Value: protects=each help of codebook://help/repository-browser that names the format a browser run is saved as (the Vite, react-scripts, static-page, Expo, Next, press and server-render helps) also says, once and with one wording, that a study whose pause holds pageRequests is saved as format 26 under the rules of the format it would otherwise take, so a chat never tells a learner that such a study is format 7, 9, 10, 11, 15, 21 or 23 (Cycle 0167: since API 1.49 nearly every new browser study is format 26); fails_when=one of those helps drops the sentence, words it differently, says it more than once, or the sentence stops naming format 26, its suffix or the base format's rules; no_claim=that studyFormatOfEvidence saves format 26 (the study format tests own that), and the helps of formats 12 to 20 and 22 to 25, which the same helps cover with this one sentence
test('every help that names the format a browser run is saved as also says once that a study whose pause holds pageRequests is saved as format 26 with the same rules', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const format26Sentence =
    'A study in which a pause holds pageRequests is saved as format 26 (.study.v26.json) instead, with every field and rule of the format it would otherwise take; an older Codebook lists it as saved by a newer Codebook.'
  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser',
  )
  const text = 'text' in resource ? resource.text : '{}'
  const help: SavedFormatHelpResource = JSON.parse(text)
  const savedFormatSentences = {
    vite: help.vitePackageRoot.studies,
    reactScripts: help.reactScriptsQuickStart.studies,
    staticPage: help.staticPageQuickStart.studies,
    expoWeb: help.expoWebQuickStart.studies,
    next: help.nextPackageRoot.studies,
    press: help.operationsPress.olderCodebook,
    serverRender:
      help.serverRenderMigration.table.find(
        (row) =>
          row.item ===
          'existing configurations (versions 1, 2 and 3 with browser stops)',
      )?.change ?? '',
  }
  const withoutFormat26 = Object.entries(savedFormatSentences)
    .filter(([, sentence]) => !sentence.endsWith(` ${format26Sentence}`))
    .map(([helpName]) => helpName)
  const servedCount = text.split(format26Sentence).length - 1
  // Assert
  assert.deepEqual(withoutFormat26, [])
  assert.equal(servedCount, 7)
  assert.ok(
    savedFormatSentences.vite.startsWith(
      'A nested Vite run is saved as study format 10 (.study.v10.json)',
    ),
  )
  assert.ok(
    savedFormatSentences.serverRender.includes(
      'a version 3 study with browser stops only is still saved as format 7;',
    ),
  )
})

// pregate-literal: API_VERSION=1.48 the card names API 1.48, the API that added the live fact
// Value: protects=the packaged README tells a learner that each pause of a browser run with operations carries the requests Codebook observed the page send, listed by method and path only, that an answer of the browser's cache or a service worker says so, that the chat says "not observed yet" and never "none was sent", also in the explanation, the closing answer and the summary it saves, that from API 1.49 the saved study keeps the fact as format 26 (.study.v26.json, listed as saved by a newer Codebook in 0.2.162.0 and older, a study without the fact keeping its older format) and its replay shows the sentence with the selected moment or the not-recorded sentence, that a secret typed in a later operation does not change a fact saved at an earlier pause, and that the sections on a Next and a Vite app below the repository root name format 26 beside formats 9 and 10; fails_when=the bullet or one of its sentences leaves the README, a page-requests text still says the fact is live only, the Saved studies and updating bullet stops naming format 26 and its limits, a below-the-root section names format 9 or 10 without format 26, or the MCP API paragraph stops naming API 1.49 and API 1.48 as additive with their pageRequests facts; no_claim=that the run produces or saves the fact (the run and study format tests own that), and that the replay shows the line (the Study pane tests own that)
test('the README describes the pageRequests fact, what the chat says with it, and that a saved study keeps it as format 26 and its replay shows it', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const missing = [
    // pregate-literal: API_VERSION=1.48 the bullet's title names API 1.48, the API that added the live fact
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
    "From MCP API 1.49 the saved study keeps each pause's fact as the pause carried it, and its replay, also after a window reload, shows the fact's sentence in the Study pane on its own line, starting `Page requests:`, under the line that names the selected moment;",
    'a moment whose pause carried no fact reads `Page requests were not recorded at this moment.` there, and a study saved by Codebook 0.2.162.0 or older shows no such line.',
    "API 1.49 is additive: a study saved from a browser run with operations keeps each pause's `pageRequests` as study format 26, and its replay shows the fact's sentence with the selected moment.",
    // pregate-literal: API_VERSION=1.48 the README's API 1.48 entry stays in its history after the current API moved on
    'API 1.48 is additive: each pause of a browser run with operations carries `pageRequests`',
    // pregate-literal: API_VERSION=1.48 the API 1.48 entry points to the bullet titled with API 1.48 and says 1.48 does not save the fact
    '(see **Page requests at each pause (MCP API 1.48)** under **Declare a web flow as operations**); API 1.48 does not save it with the study.',
    '- **Saved studies and updating.** A study of a browser run with operations in which a pause holds `pageRequests` (MCP API 1.49) is saved as format 26 (`.study.v26.json`) and keeps every fact of the format the run would otherwise take; Codebook 0.2.162.0 and older list it as saved by a newer Codebook, so update Codebook to open it.',
    'A study none of whose pauses holds the fact keeps its older format.',
    'A secret the learner types in a later operation does not change a fact saved at an earlier pause: its paths stay as they were masked when each request was sent.',
    'The study is saved as format 9, or format 26 when a pause holds `pageRequests`, with no new field.',
    'A nested Vite run is saved as study format 10 (`.study.v10.json`), or format 26 when a pause holds `pageRequests`, with its `packageRoot`',
  ].filter((phrase) => !readme.includes(phrase))
  const bulletStart = readme.indexOf(
    // pregate-literal: API_VERSION=1.48 the bullet's title names API 1.48, the API that added the live fact
    '- **Page requests at each pause (MCP API 1.48).**',
  )
  const pageRequestsBullet = readme.slice(
    bulletStart,
    readme.indexOf('\n', bulletStart),
  )
  // Assert
  assert.deepEqual(missing, [])
  assert.ok(bulletStart >= 0)
  assert.doesNotMatch(pageRequestsBullet, /live only/i)
  assert.doesNotMatch(readme, /the fact is live only/i)
})

// pregate-literal: API_VERSION=1.48 the card names the live fact's minimum API, 1.48, which stays after the current API moved on
// Value: protects=the build serves MCP API 1.49, whose history entry (newest first) says a saved study keeps each pause's pageRequests as format 26 and the replay shows it, while the live fact's own minimum stays API 1.48, the bundled skill is version 1.0.108 and the README names both as current; fails_when=API_VERSION, PAGE_REQUESTS_MINIMUM_API, the 1.49 history entry or its place above 1.48, the skill's metadata version or the README's current-API and skill-version sentences name another value; no_claim=the value of any older pin (each docs test pins the version it reads)
// pregate-literal: API_VERSION=1.48 the title names the live fact's minimum API, 1.48
test('the build, the bundled skill and the README name MCP API 1.49 and skill 1.0.108 as current, and the live fact keeps its 1.48 minimum', async () => {
  // Arrange
  const skill = await readPackaged('skills', 'codebook', 'SKILL.md')
  const readme = await readPackaged('README.md')
  const constants = await readFile(
    join(__dirname, '..', '..', 'src', 'constants.ts'),
    'utf8',
  )
  // Act
  const entry149 = constants.indexOf(
    " * 1.49 is additive: a study saved from a browser run with operations (`repository-browser`, configuration version 3) keeps each pause's `pageRequests` on its observation, key for key, as study format 26",
  )
  // pregate-literal: API_VERSION=1.48 the API 1.48 history entry, which the 1.49 entry must precede
  const entry148 = constants.indexOf(' * 1.48 is additive:')
  // Assert
  assert.equal(API_VERSION, '1.49')
  // pregate-literal: API_VERSION=1.48 the live fact's minimum API stays 1.48
  assert.equal(PAGE_REQUESTS_MINIMUM_API, '1.48')
  assert.ok(entry149 >= 0)
  assert.ok(entry149 < entry148)
  assert.ok(skill.includes('metadata:\n  version: "1.0.108"\n'))
  assert.ok(
    readme.includes(
      'with **MCP API 1.49** (`codebook_status` reports the installed build). API 1.49 is additive:',
    ),
  )
  assert.ok(readme.includes('updates to **1.0.108**'))
})
