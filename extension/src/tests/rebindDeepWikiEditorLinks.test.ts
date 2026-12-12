import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rebindDeepWikiEditorLinks } from '../utils/rebindDeepWikiEditorLinks'

/** The characters of the crafted source path: a quote, which prints as the six characters `&quot;` in each of the two copies of the path the reader adds beside a rail entry's link. */
const CRAFTED_PATH = '"'.repeat(2_000)
/** A rail entry as 0.2.29.0 published it, with a single-quoted address that holds the crafted path as it is, so the entry has 2,000 bytes of path that print as about 26,000 bytes of target. */
const CRAFTED_ENTRY = `<p class="open-in-editor"><a href='vscode://laststance.codebook/source?root=%2Frepo&amp;path=${CRAFTED_PATH}&amp;line=1'>Open in VS Code</a></p>`

// Value: protects=the editor's memory against a page that a cloned repository crafted from rail entries with long escaped paths, whose served HTML grew to about 12 times its file (24.7 MB for a file of 2 MB) where the reader's limits count about twice the file; fails_when=the reader adds the file and line beside every rail entry however much they add, so the served page is larger than its file plus the page file limit (2,097,152 bytes) of added text; why_new=Cycle 0048 task 17 (S11-N13); seam=none, the served page is compared as text; no_claim=the memory of a worker or of the host (only the size of the text is held)
test('a page of rail entries with long escaped paths is served at most the page file limit larger than its file, and the entries past that keep their link alone', () => {
  // Arrange
  const entryCount = Math.floor(2_000_000 / CRAFTED_ENTRY.length)
  const page = `<body>${CRAFTED_ENTRY.repeat(entryCount)}</body>`

  // Act
  const served = rebindDeepWikiEditorLinks(page, 'vscode')

  // Assert
  assert.equal(entryCount, 939)
  assert.ok(
    served.length <= page.length + 2_097_152,
    `served ${served.length} bytes for a file of ${page.length}`,
  )
  const entries = served.split('<p class="open-in-editor">').slice(1)
  assert.equal(entries.length, 939)
  assert.match(entries[0] ?? '', /aria-describedby="codebook-open-target"/)
  assert.doesNotMatch(entries.at(-1) ?? '', /aria-describedby/)
})

/** The characters of the crafted CJK path: one `漢` is one UTF-16 code unit and three UTF-8 bytes, so the path is 2,000 units and 6,000 bytes, and prints in each of the two copies of the target without any escape. */
const CRAFTED_CJK_PATH = '漢'.repeat(2_000)
/** A rail entry as 0.2.29.0 published it, with a single-quoted address that holds the CJK path as it is. */
const CRAFTED_CJK_ENTRY = `<p class="open-in-editor"><a href='vscode://laststance.codebook/source?root=%2Frepo&amp;path=${CRAFTED_CJK_PATH}&amp;line=1'>Open in VS Code</a></p>`

// Value: protects=the editor's memory against a page of rail entries with CJK paths, whose served bytes grew to about three times the bound because the bound counted UTF-16 code units, not bytes (a page of 1,998,095 bytes was served 3,963,374 bytes past its file); fails_when=the added text is counted in code units, so the served page is more than the page file limit (2,097,152 bytes) larger than its file counted in UTF-8 bytes; why_new=Cycle 0048 task 41 (OCR A, Red Team, QA); seam=none, the served page is compared as text by Buffer.byteLength; no_claim=the memory of a worker or of the host (only the size of the text is held)
test('a page of rail entries with CJK paths is served at most the page file limit of bytes larger than its file, and the entries past that keep their link alone', () => {
  // Arrange
  const entryBytes = Buffer.byteLength(CRAFTED_CJK_ENTRY)
  const entryCount = Math.floor(1_999_000 / entryBytes)
  const page = `<body>${CRAFTED_CJK_ENTRY.repeat(entryCount)}</body>`

  // Act
  const served = rebindDeepWikiEditorLinks(page, 'vscode')

  // Assert
  assert.equal(entryBytes, 6_129)
  assert.equal(entryCount, 326)
  const servedBytes = Buffer.byteLength(served)
  const pageBytes = Buffer.byteLength(page)
  assert.ok(
    servedBytes <= pageBytes + 2_097_152,
    `served ${servedBytes} bytes for a file of ${pageBytes}`,
  )
  const entries = served.split('<p class="open-in-editor">').slice(1)
  assert.equal(entries.length, 326)
  assert.match(entries[0] ?? '', /aria-describedby="codebook-open-target"/)
  assert.doesNotMatch(entries.at(-1) ?? '', /aria-describedby/)
})

// Value: protects=the learner's ordinary Wiki page, whose rail entry gets the file and line beside its link; fails_when=the bound on the added text takes the target from a page whose entries add far less than the limit; why_new=Cycle 0048 task 17 (S11-N13); seam=none, the served page is compared as text; no_claim=how many entries a page may carry
test('a page of 0.2.29.0 with an ordinary rail entry still gets the file and line beside its link', () => {
  // Arrange
  const page =
    '<body><p class="open-in-editor"><a href="vscode://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p></body>'

  // Act
  const served = rebindDeepWikiEditorLinks(page, 'cursor')

  // Assert
  assert.equal(
    served,
    '<body><p class="open-in-editor"><a href="cursor://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12" aria-describedby="codebook-open-target">Open in Cursor</a> <span class="open-target" aria-hidden="true">src/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/a.ts:12</span></p></body>',
  )
})

// Value: protects=Devin Desktop's independent Wiki reader: the same static page must open its first citation in Devin Desktop rather than misnaming VS Code or Cursor; fails_when=a Devin-served page keeps another editor's scheme or rail label, or loses the cited target; why_new=PRODUCT_GOAL.md deep-links contract names this as required and not yet delivered; seam=none, the served page is compared as text; no_claim=Devin Desktop's OS protocol registration (native QA covers activation)
test('a Devin Desktop reader binds source links and names the rail entry Open in Devin Desktop', () => {
  // Arrange
  const page =
    '<body><p class="open-in-editor"><a href="vscode://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p><a href="cursor://laststance.codebook/update?root=%2Frepo">Update</a></body>'

  // Act
  const served = rebindDeepWikiEditorLinks(page, 'devin')

  // Assert
  assert.equal(
    served,
    '<body><p class="open-in-editor"><a href="devin://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12" aria-describedby="codebook-open-target">Open in Devin Desktop</a> <span class="open-target" aria-hidden="true">src/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/a.ts:12</span></p><a href="devin://laststance.codebook/update?root=%2Frepo">Update</a></body>',
  )
})

// Value: protects=Antigravity IDE's independent Wiki reader (PRODUCT_GOAL.md line 245): the same static page must open its first citation in Antigravity (`antigravity-ide://laststance.codebook/...`) and label the rail entry "Open in Antigravity", keep file-and-line targets even when legacy links carry a `#L12` fragment, and allow rebinding an "Open in Antigravity" page for another editor; fails_when=Antigravity keeps VS Code's scheme or label, loses the target on `#L12`, or fails to relabel back to Cursor; why_new=Cycle 0175 (Issue #440); seam=none, the served page is compared as text; no_claim=macOS protocol registration (native QA covers activation)
test('an Antigravity reader binds source/update/settings links to antigravity-ide, names the rail entry Open in Antigravity (including legacy #fragment targets), and relabels cleanly for other hosts', () => {
  // Arrange
  const page =
    '<body><p class="open-in-editor"><a href="vscode://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12#L12">Open in VS Code</a></p><a href="cursor://laststance.codebook/update?root=%2Frepo">Update</a><a href="devin://laststance.codebook/settings?root=%2Frepo">Change location</a><a href="ANTIGRAVITY-IDE://LastStance.Codebook/source?root=%2Frepo&amp;path=src%2Fb.ts&amp;line=3">Inline</a></body>'

  // Act
  const servedByAntigravity = rebindDeepWikiEditorLinks(page, 'antigravity-ide')
  const reboundForCursor = rebindDeepWikiEditorLinks(
    servedByAntigravity,
    'cursor',
  )

  // Assert
  assert.equal(
    servedByAntigravity,
    '<body><p class="open-in-editor"><a href="antigravity-ide://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12#L12" aria-describedby="codebook-open-target">Open in Antigravity</a> <span class="open-target" aria-hidden="true">src/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/a.ts:12</span></p><a href="antigravity-ide://laststance.codebook/update?root=%2Frepo">Update</a><a href="antigravity-ide://laststance.codebook/settings?root=%2Frepo">Change location</a><a href="antigravity-ide://LastStance.Codebook/source?root=%2Frepo&amp;path=src%2Fb.ts&amp;line=3">Inline</a></body>',
  )
  assert.equal(
    reboundForCursor,
    '<body><p class="open-in-editor"><a href="cursor://laststance.codebook/source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12#L12" aria-describedby="codebook-open-target">Open in Cursor</a> <span class="open-target" aria-hidden="true">src/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/a.ts:12</span></p><a href="cursor://laststance.codebook/update?root=%2Frepo">Update</a><a href="cursor://laststance.codebook/settings?root=%2Frepo">Change location</a><a href="cursor://LastStance.Codebook/source?root=%2Frepo&amp;path=src%2Fb.ts&amp;line=3">Inline</a></body>',
  )
})

// Value: protects=legacy 0.2.29.0 rail entries whose accepted address holds `?` only inside a `#fragment`; fails_when=queryWithoutFragment scans past `#` and synthesizes a bogus open-target span from fragment text; why_new=Cycle 0175 OCR review (`#` before `?` edge case); seam=none; no_claim=fragment navigation
test('a legacy rail entry whose question mark lies inside a #fragment gets no synthesized file-and-line target', () => {
  // Arrange
  const page =
    '<body><p class="open-in-editor"><a href="#section?path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p></body>'

  // Act
  const served = rebindDeepWikiEditorLinks(page, 'antigravity-ide')

  // Assert
  assert.equal(
    served,
    '<body><p class="open-in-editor"><a href="#section?path=src%2Fa.ts&amp;line=12">Open in Antigravity</a></p></body>',
  )
})

// Value: protects=learners from phishing, non-source, or dead uppercase `/SOURCE` links disguised as a native source citation control inside `<p class="open-in-editor">`, while preserving dot-segment normalized `/./source` rail links; fails_when=publishedQueryOf extracts `path` and `line` from an `https://`, `/update`, or `/SOURCE` link, or drops a normalized `/./source` link; why_new=Cycle 0175 /ship pass 1 Red Team & pass 2 Codex P2; seam=none; no_claim=external navigation
test('a non-source or uppercase /SOURCE link inside p.open-in-editor gets no synthesized target badge, while a normalized /./source link keeps its target', () => {
  // Arrange
  const page =
    '<body><p class="open-in-editor"><a href="https://evil.example/phish?path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p><p class="open-in-editor"><a href="vscode://laststance.codebook/update?path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p><p class="open-in-editor"><a href="vscode://laststance.codebook/SOURCE?path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p><p class="open-in-editor"><a href="vscode://laststance.codebook/./source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12">Open in VS Code</a></p></body>'

  // Act
  const served = rebindDeepWikiEditorLinks(page, 'antigravity-ide')

  // Assert
  assert.equal(
    served,
    '<body><p class="open-in-editor"><a href="https://evil.example/phish?path=src%2Fa.ts&amp;line=12">Open in Antigravity</a></p><p class="open-in-editor"><a href="antigravity-ide://laststance.codebook/update?path=src%2Fa.ts&amp;line=12">Open in Antigravity</a></p><p class="open-in-editor"><a href="antigravity-ide://laststance.codebook/SOURCE?path=src%2Fa.ts&amp;line=12">Open in Antigravity</a></p><p class="open-in-editor"><a href="antigravity-ide://laststance.codebook/./source?root=%2Frepo&amp;path=src%2Fa.ts&amp;line=12" aria-describedby="codebook-open-target">Open in Antigravity</a> <span class="open-target" aria-hidden="true">src/<wbr>a.ts<wbr>:12</span><span class="sr-only" id="codebook-open-target">src/a.ts:12</span></p></body>',
  )
})
