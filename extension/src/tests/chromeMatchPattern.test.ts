import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  matchesChromeGlob,
  matchesChromePattern,
  matchesContentScriptEntry,
  matchingContentScriptEntries,
} from '../utils/chromeMatchPattern'
import type { ExtensionContentScriptEntry } from '../utils/readExtensionManifest'

function entryOf(
  overrides: Partial<ExtensionContentScriptEntry> = {},
): ExtensionContentScriptEntry {
  return {
    matches: ['<all_urls>'],
    excludeMatches: [],
    includeGlobs: [],
    excludeGlobs: [],
    js: ['content.js'],
    runAt: 'document_idle',
    allFrames: false,
    world: 'ISOLATED',
    ...overrides,
  }
}

// protects=Chrome MV3 match patterns accept <all_urls>, portless loopback, and wildcard-port loopback in ephemeral mode while refusing explicit numeric ports; fails_when=an explicit port pattern passes ephemeral selection and fails to inject on an OS-assigned port; no_claim=Chrome's own URL parser
test('matchesChromePattern accepts <all_urls> and loopback wildcards in ephemeral mode and refuses explicit numeric ports', () => {
  // Arrange
  const loopback = new URL('http://127.0.0.1:41234/index.html')
  const localhost = new URL('http://localhost:41234/fixtures/host.html')

  // Act & Assert
  assert.equal(matchesChromePattern('<all_urls>', loopback, 'ephemeral'), true)
  assert.equal(
    matchesChromePattern('http://127.0.0.1/*', loopback, 'ephemeral'),
    true,
  )
  assert.equal(
    matchesChromePattern('http://127.0.0.1:*/*', loopback, 'ephemeral'),
    true,
  )
  assert.equal(
    matchesChromePattern('http://localhost/fixtures/*', localhost, 'ephemeral'),
    true,
  )
  assert.equal(
    matchesChromePattern('http://127.0.0.1:41234/*', loopback, 'ephemeral'),
    false,
  )
  assert.equal(
    matchesChromePattern('http://127.0.0.1:41234/*', loopback, 'exact'),
    true,
  )
  assert.equal(
    matchesChromePattern('https://127.0.0.1/*', loopback, 'ephemeral'),
    false,
  )
  assert.equal(
    matchesChromePattern('*://localhost/*', localhost, 'ephemeral'),
    true,
  )
})

// protects=Chrome MV3 match patterns enforce scheme, subdomain wildcard, literal question mark in path, and malformed pattern rejection; fails_when=invalid host wildcards or wrong schemes match; no_claim=non-HTTP schemes beyond file/ftp
test('matchesChromePattern enforces host wildcard grammar and path literal question marks', () => {
  // Arrange
  const sub = new URL('https://api.example.com/v1/items?a=1')
  const root = new URL('https://example.com/v1/items')

  // Act & Assert
  assert.equal(matchesChromePattern('https://*.example.com/v1/*', sub), true)
  assert.equal(matchesChromePattern('https://*.example.com/v1/*', root), true)
  assert.equal(matchesChromePattern('https://a*.example.com/*', sub), false)
  assert.equal(
    matchesChromePattern(
      'https://api.example.com/v1/items?a=1',
      new URL('https://api.example.com/v1/itemsXa=1'),
    ),
    false,
  )
  assert.equal(matchesChromePattern('chrome://extensions/*', sub), false)
  assert.equal(matchesChromePattern('not-a-pattern', sub), false)
})

// protects=Chrome MV3 globs support * and ? wildcards and ignore URL fragments; fails_when=include_globs or exclude_globs fail to filter matching entries; no_claim=Chromium glob edge quirks
test('matchesChromeGlob evaluates * and ? wildcards against the URL without fragment', () => {
  // Arrange
  const url = new URL('http://127.0.0.1:5000/pages/item1.html#section')

  // Act & Assert
  assert.equal(matchesChromeGlob('*://127.0.0.1:*/pages/item?.html', url), true)
  assert.equal(
    matchesChromeGlob('*://127.0.0.1:*/pages/item??.html', url),
    false,
  )
})

// protects=exclude_matches, include_globs, and exclude_globs restrict injection exactly as MV3 specifies; fails_when=an excluded page is treated as receiving the content script; no_claim=Chrome runtime injection
test('matchesContentScriptEntry applies exclude_matches, include_globs, and exclude_globs', () => {
  // Arrange
  const url = new URL('http://127.0.0.1:5000/app/admin.html')
  const excludedByMatch = entryOf({
    matches: ['http://127.0.0.1/*'],
    excludeMatches: ['http://127.0.0.1/app/admin*'],
  })
  const requiredGlob = entryOf({
    matches: ['http://127.0.0.1/*'],
    includeGlobs: ['*/public/*'],
  })
  const excludedByGlob = entryOf({
    matches: ['http://127.0.0.1/*'],
    includeGlobs: ['*/app/*'],
    excludeGlobs: ['*admin*'],
  })
  const allowed = entryOf({
    matches: ['http://127.0.0.1/*'],
    includeGlobs: ['*/app/admin.html'],
  })

  // Act & Assert
  assert.equal(
    matchesContentScriptEntry(excludedByMatch, url, 'ephemeral'),
    false,
  )
  assert.equal(matchesContentScriptEntry(requiredGlob, url, 'ephemeral'), false)
  assert.equal(
    matchesContentScriptEntry(excludedByGlob, url, 'ephemeral'),
    false,
  )
  assert.equal(matchesContentScriptEntry(allowed, url, 'ephemeral'), true)
})

// protects=CSS-only manifest content_scripts entries remain valid in the manifest while being excluded from JS entry selection; fails_when=a CSS-only entry is treated as a JS entry or drops subsequent JS entries; no_claim=permission acknowledgement (tested separately)
test('matchingContentScriptEntries skips CSS-only entries and preserves manifest order for JS entries', () => {
  // Arrange
  const url = new URL('http://127.0.0.1:5000/index.html')
  const cssOnly = entryOf({
    matches: ['<all_urls>'],
    js: [],
  })
  const firstJs = entryOf({
    matches: ['http://127.0.0.1/*'],
    js: ['first.js'],
  })
  const localhostOnly = entryOf({
    matches: ['http://localhost/*'],
    js: ['local.js'],
  })
  const secondJs = entryOf({
    matches: ['<all_urls>'],
    js: ['second.js'],
  })

  // Act
  const matched = matchingContentScriptEntries(
    [cssOnly, firstJs, localhostOnly, secondJs],
    url,
    'ephemeral',
  )

  // Assert
  assert.deepEqual(
    matched.map((entry) => entry.js),
    [['first.js'], ['second.js']],
  )
})
