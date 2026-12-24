import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { API_VERSION, PAGE_REQUESTS_MINIMUM_API } from '../constants'
import { readResource } from '../resources'

import { createHarness } from './helpers'
import { readBundledSkillFile } from './utils/readBundledSkillFile'

/** The part of `codebook://help/repository-browser` the help test reads; every other key is left unread. */
type PageRequestsHelpResource = {
  pageRequests?: { anchor: string; fields: Record<string, string> }
}

/**
 * Reads a file the extension package ships; tests run from `dist/tests`.
 * @param segments - The path below the package root.
 * @returns The file's text.
 * @example await readPackaged('README.md')
 */
function readPackaged(...segments: string[]): Promise<string> {
  return readFile(join(__dirname, '..', '..', ...segments), 'utf8')
}

// pregate-literal: API_VERSION=1.48 the paragraph's title and gate name API 1.48, the API that added the live fact, which stays 1.48 after the current API moved on
// pregate-literal: API_VERSION=1.49 the card names API 1.49, the API from which the request path rule and the saved study hold
// Value: protects=the bundled skill tells the chat, in its browser and server runs reference (references/browser-and-server-runs.md), to say the page sent a request only when pageRequests lists it, that a listed request was sent before the pause, never to say what /[masked] held (the request path rule itself, a path listed as sent or read /[masked], never in part, is pinned fact by fact in the README's, the help's and this paragraph's words by the same-words test below; Cycle 0167 ship review, third pass), that the rule holds from API 1.49 while on API 1.48 a path may hold a [masked] segment or be cut at 2,048 characters and the chat follows that Codebook's own help (a user-level skill file can meet a Codebook of API 1.48 in another window), that a listed request with the method in question whose path reads /[masked] may be that request, so the chat says a request with that method was observed whose path Codebook does not show and never that the request in question was not observed or is not among the listed ones (Cycle 0167, the ship workflow's final focused Codex check, decision D21), to say "not observed yet" (never "none was sent") at a pause before the request and only "not among the listed ones" when requests are omitted, to keep that wording in the chat, the saved explanation, the closing answer and the saved summary and which wordings state an absence as a fact (Cycle 0166 Task 5.1: two chats wrote "has not been reached yet" and "never sent a request until" beside the relayed sentence), that answered is no completed response, that, when answeredBy reads browser-cache or service-worker, Codebook did not observe whether the server was asked (never that the server answered, never that it was not asked), that the absence of a request to another origin says nothing, to say Codebook did not observe the requests when the fact is unavailable or the API is older, to keep a listed request apart from the line that caused it, and that from API 1.49 the saved study keeps the fact as format 26 when at least one pause's fact was kept and its replay shows its sentence (Cycle 0167; the second ship review pass found the paragraph promising format 26 for every study, while a study none of whose facts was kept keeps its older format); fails_when=one of these rules, the API 1.48 gate, the unsettled-list clause, the API 1.49 saved-study sentence, the API 1.49 qualifier of the path rule, the API 1.48 path sentence or the hidden-path rule leaves the paragraph, the paragraph says the fact is live only or again ties a [masked] segment to one cause, or the paragraph moves out of the browser-run guidance (or the Browser runs paragraph it follows is gone); no_claim=that a chat follows the paragraph (native checks own that), or that the reference fits one Antigravity read of 46,080 bytes (skillStructure.test.ts pins that limit)
// pregate-literal: API_VERSION=1.49 the title names API 1.49, the API from which the request path rule and the saved study hold
test('the bundled skill states the pageRequests rules for a browser pause, that its request path rule and the saved study hold from API 1.49, and that a /[masked] path may be the request in question', async () => {
  // Arrange
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  // pregate-literal: API_VERSION=1.48 the paragraph's title names API 1.48, the API that added the live fact
  const start = skill.indexOf('**Page requests (API 1.48).**')
  const end = skill.indexOf('\n', start)
  const paragraph = skill.slice(start, end)
  // Act
  const missing = [
    // pregate-literal: API_VERSION=1.48 the skill's gate for the live fact names its minimum API, 1.48
    'When `codebook_status` reports API 1.48 or later (compare the number after the dot as a whole number)',
    'each pause of a browser run with operations carries `pageRequests`',
    'Say the page sent a request only when `pageRequests.requests` lists it',
    'relay `pageRequests.sentence` as it is',
    // pregate-literal: API_VERSION=1.49 the skill's sentence names API 1.49, the API from which the saved study keeps the fact
    "From API 1.49 the saved study keeps the fact as format 26 when at least one pause's fact was kept, and its replay shows that sentence with the selected moment.",
    'Every listed request was sent at or before the pause, so at a browser pause none of them is the request the paused line is about to send',
    'When it lists no request for what the paused code is about to do (an empty list, or a list without that path) and `omitted` is 0',
    'say that no such request was observed yet at this pause, never that none was sent',
    'a source line alone never proves a sent request',
    'when `omitted` is above 0, say only that the request is not among the listed ones',
    "In an `apiServer` run the pause's `apiRequest` names an observed request too, also when `pageRequests` does not list it (only the window's first eight are listed).",
    'compare two requests by their paths only when both are listed, and never say what `/[masked]` held.',
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    'From API 1.49 a path is listed exactly as the page sent it, or it reads `/[masked]`; it is never listed in part.',
    // pregate-literal: API_VERSION=1.48 the skill tells a chat what a path reads on a Codebook of API 1.48, the API before the path rule
    "On API 1.48 a path may hold a `[masked]` segment or be cut at 2,048 characters, and such a path may be the request in question too; follow that Codebook's own help, `codebook://help/repository-browser`.",
    'When a listed request has the method of the request in question and its path reads `/[masked]`, it may be that request: say that a request with that method was observed whose path Codebook does not show, and never say that the request in question was not observed or that it is not among the listed ones.',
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
  assert.doesNotMatch(paragraph, /cut at a learner secret|start hidden by/)
  assert.ok(browserRunsStart >= 0)
  assert.ok(browserRunsStart < start)
  assert.ok(start < skill.indexOf('**A Next app below the repository root'))
})

// pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
// Value: protects=codebook://help/repository-browser serves a "Page requests" section that names every field of the pageRequests fact (14, answeredBy included), what the window is, that only eight requests of it are listed and omitted counts the rest only when all eight are listed, that an answer of the browser's cache or a service worker leaves it unobserved whether the server was asked, that the chat never says what /[masked] held (the request path rule itself, a path listed as sent or read /[masked], never in part, is pinned fact by fact in the README's, the skill's and this section's words by the same-words test below; Cycle 0167 ship review, third pass), that a listed request with the method in question whose path reads /[masked] may be that request, so the chat says a request with that method was observed whose path Codebook does not show and never that the request in question was not observed or is not among the listed ones (Cycle 0167, the ship workflow's final focused Codex check, decision D21: the comparison rule and the rule about a list without that path let a chat say that no POST /orders was observed beside a listed POST /[masked]), that only method and path are kept, that an answered request names its status only when it is a whole number from 100 to 999 and an unavailable fact names at most the first 300 characters of the editor's refusal (Cycle 0167 bounds), that from API 1.49 a saved study keeps the fact as format 26 when at least one pause's fact was kept and its replay shows the sentence with the selected moment, while a study none of whose facts was kept keeps its older format and shows no page-request line (a moment without the fact reads the not-recorded sentence; a study of an older Codebook holds none; the second ship review pass found the help promising format 26 for every study), and the rules for what the chat says, the rule that the "no request was observed" wording holds in every text about the pause included; fails_when=a field, the window, the eight-request limit, the path-only rule, the never-say-what-it-held rule, the hidden-path rule, the status or refusal bound, the saved-study rule or a rule is missing from the served help, the section still says the fact is live only or again ties a [masked] segment to one cause, or the section is not served at all; no_claim=that the fields match the run's runtime object (the run tests own that), and that the replay shows the line (the replay and Study pane tests own that)
test('the served repository-browser help documents the pageRequests fact, its window, its limits and bounds, that a saved study keeps it, and the rules for the chat, a /[masked] path that may be the request in question included', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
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
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    "From API 1.49 a study saved from such a run keeps each pause's pageRequests exactly as the pause carried it, as study format 26 when at least one pause's fact was kept (27 when a server pause also holds pageDrawn: false), and its replay shows the fact's sentence with the selected moment.",
    "When no pause's fact was kept, the study keeps its older format and its replay shows no page-request line.",
    'A moment of such a study whose pause carried no fact reads: Page requests were not recorded at this moment.',
    'A study saved by an older Codebook holds no pageRequests, and its replay shows no page-request line, which says nothing about requests.',
    'relay pageRequests.sentence as it is',
    'Every listed request was sent at or before the pause',
    'and omitted is 0, say that no such request was observed yet at this pause. Never say that none was sent',
    'When omitted is above 0, say only that the request is not among the listed ones',
    // The served text is read as JSON, where a double quote is escaped, so these pins hold no quote.
    "In a run with an apiServer the pause's apiRequest names an observed request too, also when pageRequests does not list it (only the window's first eight are listed).",
    'compare two requests by their paths only when both are listed, and never say what /[masked] held.',
    'When a listed request has the method of the request in question and its path reads /[masked], it may be that request: say that a request with that method was observed whose path Codebook does not show, and never say that the request in question was not observed or that it is not among the listed ones.',
    'Both wordings (no such request was observed yet; not among the listed ones when omitted is above 0) hold wherever you write about that pause: in the chat, in the explanation you save for it, in your closing answer and in the summary you save.',
    'has not sent it yet',
    'the server has not been reached yet',
    'has not started talking to the server',
    'never sent a request until this line ran',
    'states an absence as a fact, which Codebook did not observe.',
    "answered says that the response's status arrived, not that the response is complete",
    'When answeredBy is present, say where the answer came from; never say that the server answered the request, and never that the server was not asked.',
    "Present only when the answer did not come straight from the network: browser-cache (the browser's own cache gave the answer; it may have confirmed it with the server) or service-worker (a service worker gave the answer; it may have passed the request on). Codebook did not observe whether the server was asked.",
    "How many accepted requests of the window lie beyond its first eight. It is counted only when all of those first eight are listed at this pause; when the pause's own time left one of them out, every later request was sent after the pause too, and omitted is 0. A request you look for may be among the omitted ones.",
    "the last operation whose input was sent at or before the pause's own time",
    'Each is { method, path, type, sentAfterMs, state, status?, answeredBy? }.',
    'A request to any other origin is never listed, so its absence says nothing',
    "A pause before the page's entry load was requested",
    'When settled is false, say that the list may be incomplete',
    "say that Codebook did not observe the page's requests",
    'which line of code caused it is source reasoning',
    "The response's status code, present only when state is answered and the code is a whole number from 100 to 999: an answered request without status got a code outside that range.",
    'the first line of the refusal is in sentence, at most its first 300 characters: a longer line is cut and ends with …',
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
  assert.doesNotMatch(text, /cut at a learner secret|start hidden by/)
})

// pregate-literal: API_VERSION=1.48 the card names the README bullet titled with API 1.48, the API that added the live fact
// pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
// Value: protects=the README's Page requests at each pause (MCP API 1.48) bullet, the served pageRequests help section and the bundled skill's Page requests paragraph state one request path rule in the same words (the help without backticks): a path is listed exactly as the page sent it or reads /[masked], never in part; it is listed only in plain characters (ASCII letters, digits and . _ ~ - , @ : =), at most 2,048 characters long (16,384 with its query and fragment), and when Codebook finds no learner secret and no value the run's mask hides in the request's URL after its origin: in its path, its query or its fragment; a learner secret of an earlier run of the editor window counts too, and a learner secret with a . or .. segment makes every path read /[masked]; /[masked] does not say what it hides, so two requests are compared by their paths only when both are listed; and a listed request with the method in question whose path reads /[masked] may be that request, so the chat says a request with that method was observed whose path Codebook does not show, never that the request in question was not observed (Cycle 0167 ship review, third pass, decisions D19 and D20: the path is kept as sent or not at all, and the older wording, a path cut from a learner secret's segment, a path kept as /[masked]/… and paths compared by their other segments, described a partly kept path; the ship workflow's final focused Codex check, decision D21: a hidden value anywhere after the origin now hides the path, where the older wording named only the path and a part of the URL that touches it, and the texts let a chat say that no POST /orders was observed beside a listed POST /[masked]); fails_when=one of the three texts drops a fact of the rule, words it differently from the others, or still holds the older wording, "in a part of the request's URL that touches it" included; no_claim=that the run lists paths by this rule (the page request log and attribution tests own that), and that the skill's API 1.49 qualifier holds (the skill test above owns that)
test('the README, the served help and the bundled skill state the request path rule in the same words: a path is listed as sent or reads /[masked], never in part, a hidden value anywhere after its origin hides it, and a /[masked] path may be the request in question', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const readme = await readPackaged('README.md')
  const skill = await readBundledSkillFile(
    'references/browser-and-server-runs.md',
  )
  const ruleFacts = [
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    // The skill opens this sentence with "From API 1.49", the README and the help with "A".
    'path is listed exactly as the page sent it, or it reads `/[masked]`;',
    'it is never listed in part.',
    'It is listed only when each of its segments is written in plain characters (ASCII letters, digits and `.` `_` `~` `-` `,` `@` `:` `=`),',
    'the path is at most 2,048 characters long (16,384 with its query and fragment),',
    "and Codebook finds no learner secret and no value the run's mask hides (an env-file value such as `/api/v1`) in the request's URL after its origin: in its path, its query or its fragment.",
    'A learner secret typed in an earlier run since this editor window loaded counts too,',
    'and while a learner secret holds a `.` or `..` segment every path reads `/[masked]`.',
    '`/[masked]` does not say what it hides, so compare two requests by their paths only when both are listed',
    'When a listed request has the method of the request in question and its path reads `/[masked]`, it may be that request',
    'that a request with that method was observed whose path Codebook does not show',
    'that the request in question was not observed',
  ]
  const olderWording =
    /From the segment that holds a learner secret onward|is kept as `?\/\[masked\]\/…|by their other segments|in a part of the request's URL that touches it/
  // Act
  const bulletStart = readme.indexOf(
    // pregate-literal: API_VERSION=1.48 the README bullet's title names API 1.48, the API that added the live fact
    '- **Page requests at each pause (MCP API 1.48).**',
  )
  const readmeBullet = readme.slice(
    bulletStart,
    readme.indexOf('\n', bulletStart),
  )
  // pregate-literal: API_VERSION=1.48 the skill paragraph's title names API 1.48, the API that added the live fact
  const paragraphStart = skill.indexOf('**Page requests (API 1.48).**')
  const skillParagraph = skill.slice(
    paragraphStart,
    skill.indexOf('\n', paragraphStart),
  )
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
  )
  const help: PageRequestsHelpResource = JSON.parse(
    'text' in resource ? resource.text : '{}',
  )
  const helpSection = JSON.stringify(help.pageRequests ?? {})
  const missing = ruleFacts.flatMap((fact) => [
    ...(readmeBullet.includes(fact) ? [] : [`README: ${fact}`]),
    ...(skillParagraph.includes(fact) ? [] : [`skill: ${fact}`]),
    // The served help writes no backticks.
    ...(helpSection.includes(fact.replaceAll('`', ''))
      ? []
      : [`help: ${fact}`]),
  ])
  // Assert
  assert.deepEqual(missing, [])
  assert.doesNotMatch(readmeBullet, olderWording)
  assert.doesNotMatch(skillParagraph, olderWording)
  assert.doesNotMatch(helpSection, olderWording)
})

/** The lowest and the highest base format of a version 3 study, the formats a study takes when no pause holds pageRequests. */
const VERSION_3_BASE_FORMATS = { lowest: 7, highest: 25 }

/**
 * Splits a help string or a README line into sentences: at a period followed by a space and a capital letter, a backtick or an asterisk.
 * @param text - A served help string or one README line.
 * @returns The sentences, in order.
 * @example sentencesOf('Saved as format 9. Format 9 replays.') // => ['Saved as format 9.', 'Format 9 replays.']
 */
function sentencesOf(text: string): string[] {
  return text.split(/(?<=\.)\s+(?=[A-Z`*])/)
}

/**
 * Says whether a sentence names a version 3 base format as the format a study is saved in: a format number from 7 to 25 (or a range that reaches into them), or a `.study.vN.json` suffix of one. A format named only as a kind of study ("a format 9 study", "the fields of format 12", "Format 10 replays", "format 7 or later") does not count.
 * @param sentence - One sentence of the served help or the README.
 * @returns `true` when the sentence tells which base format a study is saved in.
 * @example
 * namesSavedBaseFormat('A nested run is saved as study format 9 (.study.v9.json).') // => true
 * namesSavedBaseFormat('Codebook 0.2.74.0 lists a format 9 study as saved by a newer Codebook.') // => false
 */
function namesSavedBaseFormat(sentence: string): boolean {
  const isBaseFormat = (format: number) =>
    format >= VERSION_3_BASE_FORMATS.lowest &&
    format <= VERSION_3_BASE_FORMATS.highest
  const suffixes = [...sentence.matchAll(/\.study\.v(\d+)\.json/g)]
  if (suffixes.some((suffix) => isBaseFormat(Number(suffix[1])))) return true
  return [
    ...sentence.matchAll(/\b[Ff]ormats? (\d+)(?: (?:to|or|and) (\d+))?/g),
  ].some((mention) => {
    const lowest = Number(mention[1])
    const highest = Number(mention[2] ?? mention[1])
    const before = sentence.slice(0, mention.index)
    const after = sentence.slice(mention.index + mention[0].length)
    // A format named as a kind of study, not as the format a study is saved in.
    const namesOnlyAKind =
      /\b(?:a|of)\s$/i.test(before) ||
      /^\s(?:study|replays|or later)\b/.test(after)
    return (
      !namesOnlyAKind &&
      lowest <= VERSION_3_BASE_FORMATS.highest &&
      highest >= VERSION_3_BASE_FORMATS.lowest
    )
  })
}

/** The bound of format 26 that every sentence naming format 26 beside another format must give, in the README and the served help alike. */
const FORMAT_26_BOUND =
  'Codebook 0.2.162.0 and older do not open a format 26 study'

// pregate-literal: API_VERSION=1.50 names API 1.50, the API that added format 27, which stays 1.50 after the current API moved on
/** The bound of format 27 (API 1.50) that every sentence naming format 27 beside another format must give, in the README and the served help alike. */
const FORMAT_27_BOUND =
  'Codebook 0.2.165.0 and older do not open a format 27 study'

/**
 * Says whether a sentence names format 26 beside another format: it carries the clause that follows a base format, or it names format 26 and another format number. Such a sentence gives format 26 as a format a study may be saved in, so a reader takes any Codebook bound it gives, or none, as format 26's too.
 * @param sentence - One sentence of the served help or the README.
 * @param clause - The words that follow a base format: "or format 26 when a pause holds pageRequests", with `pageRequests` in backticks in the README.
 * @returns `true` when the sentence names format 26 beside another format.
 * @example
 * namesFormat26BesideAnother('The study is saved as format 9, or format 26 when a pause holds pageRequests.', 'or format 26 when a pause holds pageRequests') // => true
 * namesFormat26BesideAnother('A study of format 26 holds a pageRequests fact.', 'or format 26 when a pause holds pageRequests') // => false
 */
function namesFormat26BesideAnother(sentence: string, clause: string): boolean {
  if (sentence.includes(clause)) return true
  const formats = [...sentence.matchAll(/\b[Ff]ormats? (\d+)/g)].map(
    (mention) => mention[1],
  )
  return formats.includes('26') && formats.some((format) => format !== '26')
}

/**
 * Lists the sentences that break the format 26 rule: a sentence that names a version 3 base format as the saved format, or says which Codebook version or later opens a study, without the clause that names format 26; a sentence that names format 26 beside another format without {@link FORMAT_26_BOUND}, or format 27 beside another format without {@link FORMAT_27_BOUND}; and any sentence that still says "with no new field".
 * @param sentences - The sentences to check, each with where it was found.
 * @param clause - The words that must follow a base format: "or format 26 when a pause holds pageRequests", with `pageRequests` in backticks in the README.
 * @returns Each breaking sentence as `<where>: <sentence>`; empty when every sentence holds the rule.
 * @example
 * format26RuleBreaks([{ where: 'studies', sentence: 'A run is saved as study format 9.' }], clause) // => ['studies: A run is saved as study format 9.']
 */
function format26RuleBreaks(
  sentences: readonly { where: string; sentence: string }[],
  clause: string,
): string[] {
  return sentences
    .filter(({ sentence }) => {
      const carriesClause = sentence.includes(clause)
      // "X or later opens it" is true of a format 26 study only when the sentence names the format it means.
      const namesAnOpeningVersion =
        /\bor later\)? (?:opens|to open)\b|\bopening it needs\b/.test(
          sentence,
        ) && !/\ba format \d+ study\b/i.test(sentence)
      // A sentence that offers format 26 beside another format gives format 26's own bound, whatever bound it gives the other.
      const leavesFormat26Unbounded =
        namesFormat26BesideAnother(sentence, clause) &&
        !sentence.includes(FORMAT_26_BOUND)
      // pregate-literal: API_VERSION=1.50 names API 1.50, the API that added format 27, which stays 1.50 after the current API moved on
      // Format 27 (API 1.50) has its own bound the same way.
      const formats = [...sentence.matchAll(/\b[Ff]ormats? (\d+)/g)].map(
        (mention) => mention[1],
      )
      const leavesFormat27Unbounded =
        formats.includes('27') &&
        formats.some((format) => format !== '27') &&
        !sentence.includes(FORMAT_27_BOUND)
      return (
        sentence.includes('with no new field') ||
        leavesFormat26Unbounded ||
        leavesFormat27Unbounded ||
        (!carriesClause &&
          (namesSavedBaseFormat(sentence) || namesAnOpeningVersion))
      )
    })
    .map(({ where, sentence }) => `${where}: ${sentence}`)
}

/**
 * Lists every sentence of every string of a parsed help resource, with the key path that holds it.
 * @param value - The parsed resource, or a value inside it.
 * @param where - The key path of `value`.
 * @returns The sentences in the order the resource serves them.
 * @example helpSentencesOf({ a: ['One. Two.'] }, '') // => [{ where: 'a[0]', sentence: 'One.' }, { where: 'a[0]', sentence: 'Two.' }]
 */
function helpSentencesOf(
  value: unknown,
  where: string,
): { where: string; sentence: string }[] {
  if (typeof value === 'string')
    return sentencesOf(value).map((sentence) => ({ where, sentence }))
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      helpSentencesOf(item, `${where}[${index}]`),
    )
  if (typeof value !== 'object' || value === null) return []
  return Object.entries(value).flatMap(([key, item]) =>
    helpSentencesOf(item, where === '' ? key : `${where}.${key}`),
  )
}

// Value: protects=codebook://help/repository-browser never tells a chat that a version 3 study is saved in format 7 to 25 (or which Codebook opens it) without saying it is format 26 when a pause holds pageRequests: startHere, the key every reader passes first, states the format 26 rule once (base format kept, Codebook 0.2.162.0 and older do not open it, a study without the fact keeps its base format), and every sentence of every section that names a base format as the saved format (formats 7 to 25 or their .study.vN.json suffix, the server-render migration table included) or says which Codebook or later opens a study carries "or format 26 when a pause holds pageRequests", every sentence that names format 26 beside another format (it carries the clause, or names format 26 and another format number) also says "Codebook 0.2.162.0 and older do not open a format 26 study", because a sentence that offers format 26 with another format's bound, or with none, reads as if that were format 26's bound too, and no sentence says "with no new field" (Cycle 0167: the earlier fix added the rule to seven strings only, so the apiServer, library, route-handler, API-route, module-evaluation and entry-load helps and the migration table still named the pre-26 format; the ship review found the press and module-evaluation sentences giving format 26 their base format's bound, and its second pass found the format 8 migration row naming format 26 without its bound, which the scan passed because it checked only a bound given by "it"); fails_when=startHere drops the rule or the help serves it more than once, any sentence names a base format, a base suffix or an opening version without the clause, names format 26 beside another format without format 26's bound, names format 27 beside another format without format 27's bound ("Codebook 0.2.165.0 and older do not open a format 27 study", Cycle 0170), or says "with no new field", or retainedFormats does not end its study range at v27; no_claim=that studyFormatOfEvidence saves format 26 (the study format tests own that), that a sentence the scan does not recognize as naming a saved format (one without a format number, such as "keeps the format it takes today") is true, and a sentence that names format 26 only by its suffix (.study.v26.json) beside another format
test('every sentence of the served repository-browser help that names the format a version 3 study is saved as also names format 26 and gives format 26 its own Codebook bound, and startHere states the rule once', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const format26Rule =
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    // pregate-literal: API_VERSION=1.50 names API 1.50, the API that added format 27, which stays 1.50 after the current API moved on
    // pregate-literal: API_VERSION=1.51 names API 1.51, the API that added format 28, which stays 1.51 after the current API moved on
    'From API 1.49 a version 3 study in which a pause holds pageRequests is saved as format 26 (.study.v26.json) with every field and rule of its base format, the format each section below names before the words: or format 26 when a pause holds pageRequests (Codebook 0.2.162.0 and older do not open a format 26 study), or format 27 when a server pause holds pageDrawn: false (Codebook 0.2.165.0 and older do not open a format 27 study). Codebook 0.2.162.0 and older list a format 26 study as saved by a newer Codebook and do not open it. A study none of whose pauses holds the fact keeps its base format and opens as before; nearly every new browser study holds it. From API 1.50 a version 3 study in which a server pause holds pageDrawn: false is saved as format 27 (.study.v27.json) with every field and rule of the format it would otherwise take, pageRequests included; Codebook 0.2.165.0 and older do not open a format 27 study, and they list it as saved by a newer Codebook. From API 1.51 any study (configuration version 1, 2 or 3) that holds redacted citations, indexed inspection keys, redacted type facts, withheld HTTP methods or redacted capture hashes for a learner secret is saved as format 28 (.study.v28.json) with every field and rule of the format it would otherwise take, pageRequests and pageDrawn included; Codebook 0.2.167.0 and older do not open a format 28 study, and they list it as saved by a newer Codebook.'
  // Act
  const resource = await readResource(
    harness.service,
    'codebook://help/repository-browser/all',
  )
  const text = 'text' in resource ? resource.text : '{}'
  const help: { startHere?: string; retainedFormats?: string } =
    JSON.parse(text)
  const breaks = format26RuleBreaks(
    helpSentencesOf(help, ''),
    'or format 26 when a pause holds pageRequests',
  )
  // Assert
  assert.deepEqual(breaks, [])
  assert.ok(help.startHere?.endsWith(` ${format26Rule}`))
  assert.equal(text.split(format26Rule).length - 1, 1)
  // Cycle 0172: the list of readable formats ends at 29 (Cycle 0198).
  assert.ok(help.retainedFormats?.startsWith('Configured Study v3-v29 ('))
})

// pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
// Value: protects=the packaged README never tells a learner that a study of a browser run with operations is saved in format 7 to 25, or that a Codebook version or later opens it, without saying it is format 26 when a pause holds pageRequests: the bullet that states the format 26 rule comes first among the saved-studies bullets of the server-render section, and every sentence outside the API history that names a base format as the saved format (or its .study.vN.json suffix) or an opening version carries "or format 26 when a pause holds `pageRequests`", every sentence that names format 26 beside another format (it carries the clause, or names format 26 and another format number) also says "Codebook 0.2.162.0 and older do not open a format 26 study", because a sentence that offers format 26 with another format's bound, or with none, reads as if that were format 26's bound too, and none says "with no new field" (Cycle 0167: the Pages server run bullet still named format 8 and the 0.2.73.2 rollback target, and the static-page, Expo, apiServer, library and hold sentences named their old format; the ship review found eighteen sentences giving format 26 their base format's bound, and its second pass found the library-stop sentence naming format 26 without its bound, which the scan passed because it checked only a bound given by "it"); fails_when=a sentence outside the API history names a base format, a base suffix or an opening version without the clause, names format 26 beside another format without format 26's bound, names format 27 beside another format without format 27's bound (Cycle 0170), says "with no new field", or the Saved studies and updating bullet moves below the Pages and below-the-root saved-studies bullets; no_claim=the API history paragraph (each entry tells what its own API version added, and its newest entry, API 1.49, names format 26), and sentences the scan does not recognize as naming a saved format
test('every README sentence that names the format a study of a browser run is saved as also names format 26 and gives format 26 its own Codebook bound, and the rule leads the saved-studies bullets', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  const apiHistoryStart = 'Minimum versions:'
  // Act
  const sentences = readme.split('\n').flatMap((line, index) =>
    line.startsWith(apiHistoryStart)
      ? []
      : sentencesOf(line).map((sentence) => ({
          where: `line ${index + 1}`,
          sentence,
        })),
  )
  const breaks = format26RuleBreaks(
    sentences,
    'or format 26 when a pause holds `pageRequests`',
  )
  const ruleBullet = readme.indexOf('- **Saved studies and updating.**')
  // Assert
  assert.deepEqual(breaks, [])
  assert.ok(readme.includes(`\n${apiHistoryStart}`))
  assert.ok(ruleBullet >= 0)
  assert.ok(
    ruleBullet <
      readme.indexOf('- **Pages server runs: saved studies and updating.**'),
  )
  assert.ok(
    ruleBullet <
      readme.indexOf(
        '- **A run below the repository root: saved studies and updating.**',
      ),
  )
})

// pregate-literal: API_VERSION=1.48 the card names API 1.48, the API that added the live fact
// pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
// Value: protects=the packaged README tells a learner that each pause of a browser run with operations carries the requests Codebook observed the page send, listed by method and path only, that an answer of the browser's cache or a service worker says so, that the chat says "not observed yet" and never "none was sent", also in the explanation, the closing answer and the summary it saves, that a listed request with the method in question whose path reads /[masked] may be that request, so the chat says a request with that method was observed whose path Codebook does not show and never that the request in question was not observed (Cycle 0167, the ship workflow's final focused Codex check, decision D21), that from API 1.49 the saved study keeps the fact as format 26 (.study.v26.json, listed as saved by a newer Codebook in 0.2.162.0 and older, a study without the fact keeping its older format) and its replay shows the sentence with the selected moment or the not-recorded sentence, that an apiRequest path is kept exactly as the page sent it or reads /[masked] by the rule of Page requests at each pause, in the live fact and in a saved study, a learner secret making it read /[masked] whole, while a study saved by Codebook 0.2.162.0 or older may still show such a path cut at the secret (Cycle 0167 ship review, third pass: the path is kept as sent or not at all; the bullet's own path rule is pinned by the same-words test above; the second pass found the bullet describing decoded percent escapes and a cut long path), that a pause whose fact a study cannot keep reads the not-recorded sentence only in a format 26 study while a study none of whose pauses kept its fact keeps its older format and shows no `Page requests:` line, that a secret typed in a later operation does not change a fact saved at an earlier pause, that a listed request names its status only when it is a whole number from 100 to 999 and an unavailable fact names at most the first 300 characters of the editor's refusal (the bounds the help states; Cycle 0167 ship review, third pass), that the sections on a Next and a Vite app below the repository root name format 26 beside formats 9 and 10, and that a root run points to Saved studies and updating for its format instead of listing formats 3 to 8, which a root run outgrew (third pass); fails_when=the bullet or one of its sentences (the hidden-path sentence included) leaves the README, a page-requests text still says the fact is live only, the README again says a path's percent escapes are decoded or a long path keeps its first 2,047 characters, an apiRequest sentence again says the path reads [masked] from the secret's segment or names only the 2,048-character bound, the status or refusal bound leaves the bullet, the root-run sentence lists formats 3 to 8 again, the Saved studies and updating bullet stops naming format 26 and its limits, a below-the-root section names format 9 or 10 without format 26, or the MCP API paragraph stops naming API 1.49 and API 1.48 as additive with their pageRequests facts; no_claim=that the run produces or saves the fact (the run and study format tests own that), and that the replay shows the line (the Study pane tests own that)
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
    'When a listed request has the method of the request in question and its path reads `/[masked]`, it may be that request, and the chat then says that a request with that method was observed whose path Codebook does not show, never that the request in question was not observed.',
    'An env-file value that is a URL counts in the spelling the browser sends it in too (a lower-case host, no default port).',
    "The chat says the page sent a request only when the list shows it and relays the fact's sentence as it is",
    'it says that no such request was observed yet, never that none was sent, because a source line alone does not prove a sent request',
    'and it keeps that wording in the explanation it saves, in its closing answer and in the summary it saves, where it never writes that the page has not sent a request or that the server has not been reached;',
    "In a run with an `apiServer`, a request that the pause's `apiRequest` names counts as observed too.",
    "A secret the learner typed for the run is not saved with that request: the request's path reads `/[masked]` whole, by the rule of **Page requests at each pause**, in the live `apiRequest` fact and in the saved study alike;",
    'a study saved by Codebook 0.2.162.0 or older may still show such a path cut at the secret, with a `[masked]` segment.',
    "When the list may be incomplete (`settled: false`) or the editor did not let Codebook observe the page's requests (`available: false`), the sentence says so",
    "A listed request names its response's status only when it is a whole number from 100 to 999, and a fact that reads `available: false` names at most the first 300 characters of the first line of the editor's refusal.",
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    "From MCP API 1.49 the saved study keeps each pause's fact as the pause carried it, and its replay, also after a window reload, shows the fact's sentence in the Study pane on its own line, starting `Page requests:`, under the line that names the selected moment;",
    'a moment whose pause carried no fact reads `Page requests were not recorded at this moment.` there, and a study saved by Codebook 0.2.162.0 or older shows no such line.',
    'A pause whose fact a saved study cannot keep is saved without it.',
    "(the request's path is kept exactly as the page sent it or reads `/[masked]`, by the rule of **Page requests at each pause**, so the study still saves)",
    'When another pause of the study kept its fact, the study is format 26 (27 when a server pause holds `pageDrawn: false`) and the moment of the pause without it reads `Page requests were not recorded at this moment.`',
    'When no pause kept its fact, the study keeps its older format and its replay shows no `Page requests:` line.',
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    "API 1.49 is additive: a study saved from a browser run with operations keeps each pause's `pageRequests` as study format 26, and its replay shows the fact's sentence with the selected moment.",
    // pregate-literal: API_VERSION=1.48 the README's API 1.48 entry stays in its history after the current API moved on
    'API 1.48 is additive: each pause of a browser run with operations carries `pageRequests`',
    // pregate-literal: API_VERSION=1.48 the API 1.48 entry points to the bullet titled with API 1.48 and says 1.48 does not save the fact
    '(see **Page requests at each pause (MCP API 1.48)** under **Declare a web flow as operations**); API 1.48 does not save it with the study.',
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    '- **Saved studies and updating.** A study of a browser run with operations in which a pause holds `pageRequests` (MCP API 1.49) is saved as format 26 (`.study.v26.json`), or format 27 (`.study.v27.json`) when a server pause also holds `pageDrawn: false`, and keeps every fact of the format the run would otherwise take; Codebook 0.2.162.0 and older do not open a format 26 study and Codebook 0.2.165.0 and older do not open a format 27 study: they list it as saved by a newer Codebook, so update Codebook to open it.',
    'A study none of whose pauses holds the fact keeps its older format, and a Codebook that opens that format opens it as before;',
    'A secret the learner types in a later operation does not change a fact saved at an earlier pause: its paths stay as they were masked when each request was sent.',
    'The study is saved as format 9, or format 26 when a pause holds `pageRequests` (Codebook 0.2.162.0 and older do not open a format 26 study), or format 27 when a server pause holds `pageDrawn: false` (Codebook 0.2.165.0 and older do not open a format 27 study); a library stop adds no field to either.',
    'A nested Vite run is saved as study format 10 (`.study.v10.json`), or format 26 when a pause holds `pageRequests` (Codebook 0.2.162.0 and older do not open a format 26 study), or format 27 when a server pause holds `pageDrawn: false` (Codebook 0.2.165.0 and older do not open a format 27 study), with its `packageRoot`',
    'A run without `packageRoot` (or with `"."`) keeps the format it takes without the field (see **Saved studies and updating** above), or format 26 when a pause holds `pageRequests` (Codebook 0.2.162.0 and older do not open a format 26 study), or format 27 when a server pause holds `pageDrawn: false` (Codebook 0.2.165.0 and older do not open a format 27 study).',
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
  assert.doesNotMatch(
    readme,
    /percent escapes are decoded|keeps its first 2,047/,
  )
  assert.doesNotMatch(
    readme,
    /from the segment that holds it, the request's path reads|a request path longer than 2,048 characters reads/,
  )
  assert.doesNotMatch(readme, /formats 3 to 8, or format 26/)
})

// pregate-literal: API_VERSION=1.48 the card names the live fact's minimum API, 1.48, which stays after the current API moved on
// pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
// Value: protects=the build serves MCP API 1.63; its 1.49 history entry (newest first) says a saved study keeps each pause's pageRequests as format 26 and the replay shows it, and that from 1.49 both request facts (pageRequests.requests[].path and apiRequest.path) keep a path only exactly as sent in plain characters and read /[masked] otherwise, never in part, with apiRequest reading the URL with its fragment (Cycle 0167 ship review, third pass: an MCP client written for 1.48 reads /[masked] where it read an escaped path), while the live fact's own minimum stays API 1.48, the bundled skill is version 1.1.10 and the README names both as current; fails_when=API_VERSION, PAGE_REQUESTS_MINIMUM_API, the 1.49 history entry, its path-rule sentence or its place above 1.48, the skill's metadata version or the README's current-API and skill-version sentences name another value; no_claim=the value of any older pin (each docs test pins the version it reads)
// pregate-literal: API_VERSION=1.48 the title names the live fact's minimum API, 1.48
test('the build, the bundled skill and the README name MCP API 1.63 and skill 1.1.10 as current, and the live fact keeps its 1.48 minimum', async () => {
  // Arrange
  const skill = await readBundledSkillFile('SKILL.md')
  const readme = await readPackaged('README.md')
  const constants = await readFile(
    join(__dirname, '..', '..', 'src', 'constants.ts'),
    'utf8',
  )
  // Act
  const entry149 = constants.indexOf(
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    " * 1.49 is additive: a study saved from a browser run with operations (`repository-browser`, configuration version 3) keeps each pause's `pageRequests` on its observation, key for key, as study format 26",
  )
  // pregate-literal: API_VERSION=1.48 the API 1.48 history entry, which the 1.49 entry must precede
  const entry148 = constants.indexOf(' * 1.48 is additive:')
  const pathRuleSentence = constants.indexOf(
    // pregate-literal: API_VERSION=1.49 names API 1.49, the API that added this pageRequests rule, which stays 1.49 after the current API moved on
    "From 1.49 both request facts, `pageRequests.requests[].path` and `apiRequest.path`, keep a path only exactly as the page sent it in plain characters and read `/[masked]` otherwise, never a path in part, by the rule of the repository-browser help's `pageRequests` section; `apiRequest` reads the request's URL with its fragment, so a learner secret that runs on into the fragment is found.",
  )
  // Assert
  assert.equal(API_VERSION, '1.63')
  // pregate-literal: API_VERSION=1.48 the live fact's minimum API stays 1.48
  assert.equal(PAGE_REQUESTS_MINIMUM_API, '1.48')
  assert.ok(entry149 >= 0)
  assert.ok(entry149 < entry148)
  assert.ok(pathRuleSentence > entry149)
  assert.ok(pathRuleSentence < entry148)
  assert.ok(skill.includes('metadata:\n  version: "1.1.10"\n'))
  assert.ok(
    readme.includes(
      'with **MCP API 1.63** (`codebook_status` reports the installed build). API 1.63 moves one member:',
    ),
  )
  assert.ok(readme.includes('updates to **1.1.10**'))
})
