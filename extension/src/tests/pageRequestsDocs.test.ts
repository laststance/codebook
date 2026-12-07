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

// Value: protects=the bundled skill tells the chat, within the first 46,080 bytes that Antigravity's agent reads, to say the page sent a request only when pageRequests lists it, to say "not observed yet" (never "none was sent") at a pause before the request, to say Codebook did not observe the requests when the fact is absent or unavailable, and to keep a listed request apart from the line that caused it; fails_when=one of the five rules, the API 1.48 gate or the unsettled-list clause leaves the paragraph, the paragraph moves out of the browser-run guidance, or its last byte reaches offset 46,080; no_claim=that a chat follows the paragraph (native checks own that)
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
    'When it lists no request for what the paused code is about to do (an empty list, or a list without that path)',
    'say that no such request was observed yet at this pause, never that none was sent',
    'a source line alone never proves a sent request',
    'When `settled` is `false` the list may be incomplete: say so',
    "When `pageRequests` is absent or its `available` is `false`, say that Codebook did not observe the page's requests",
    'A listed request is an observed fact; which line of code caused it is source reasoning',
  ].filter((phrase) => !paragraph.includes(phrase))
  // Assert
  assert.deepEqual(missing, [])
  assert.ok(skill.indexOf('**Browser runs.**') < start)
  assert.ok(start < skill.indexOf('**A Next app below the repository root'))
  assert.equal(lastByteOffset < 46_080, true)
})

// Value: protects=codebook://help/repository-browser serves a "Page requests" section that names every field of the pageRequests fact, what the window is, that only eight requests of it are listed, that only method and path are kept, that the fact is live only and the rules for what the chat says; fails_when=a field, the window, the eight-request limit, the path-only rule, the live-only note or a rule is missing from the served help, or the section is not served at all; no_claim=that the fields match the run's runtime object (the run tests own that)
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
    'say that no such request was observed yet at this pause. Never say that none was sent',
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
    'omitted',
    'settled',
    'basis',
    'sentence',
  ])
  assert.deepEqual(missing, [])
})

// Value: protects=the packaged README tells a learner that each pause of a browser run with operations carries the requests Codebook observed the page send, listed by method and path only, that the chat says "not observed yet" and never "none was sent", and that the replay does not show the list yet; fails_when=the bullet or one of its sentences leaves the README, or the MCP API paragraph stops naming API 1.48 as additive with its pageRequests fact; no_claim=that the run produces the fact (the run tests own that)
test('the README describes the pageRequests fact, what the chat says with it and that the replay does not show it yet', async () => {
  // Arrange
  const readme = await readPackaged('README.md')
  // Act
  const missing = [
    "- **Page requests at each pause (MCP API 1.48).** Each pause of a browser run with operations carries `pageRequests`, the requests Codebook observed the page send to the application since the last operation's input",
    "A request is listed by method and path only, never with its query, a header or a body, oldest first, as the window's first eight requests sent at or before the pause",
    "The chat says the page sent a request only when the list shows it and relays the fact's sentence as it is",
    'it says that no such request was observed yet, never that none was sent, because a source line alone does not prove a sent request',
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
