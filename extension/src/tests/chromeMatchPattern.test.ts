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

// protects=chromeMatchPattern prevents catastrophic ReDoS on repeated wildcard globs, rejects subdomain wildcards on IP literals, normalizes default ports in exact mode, rejects malformed hosts/ports and non-web schemes in <all_urls>, and evaluates ephemeral globs across two distinct probe ports; fails_when=pathological globs hang, *.0.0.1 matches 127.0.0.1, or single-digit port globs falsely match/exclude; no_claim=Chrome C++ URLPattern
test('chromeMatchPattern handles ReDoS globs, IP literals, default ports, malformed patterns, and two-port ephemeral globs', () => {
  // Arrange & Act: pathological wildcard glob completes in bounded linear/quadratic time
  const startedAt = performance.now()
  const redosUrl = new URL(`http://127.0.0.1:41234/${'a'.repeat(40)}`)
  assert.equal(
    matchesChromePattern(
      'http://127.0.0.1/*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b',
      redosUrl,
      'ephemeral',
    ),
    false,
  )
  assert.equal(
    performance.now() - startedAt < 500,
    true,
    'wildcard matching stayed fast without ReDoS backtracking',
  )

  // IP literal cannot match subdomain suffixes, while *.127.0.0.1 matches bare 127.0.0.1 (confirmed in real Chrome 159)
  const loopback = new URL('http://127.0.0.1:41234/index.html')
  assert.equal(
    matchesChromePattern('http://*.0.0.1/*', loopback, 'ephemeral'),
    false,
  )
  assert.equal(
    matchesChromePattern('http://*.127.0.0.1/*', loopback, 'ephemeral'),
    true,
  )

  // Default ports normalize in exact mode (:80 for http, :443 for https)
  assert.equal(
    matchesChromePattern(
      'http://example.com:80/app/*',
      new URL('http://example.com/app/index.html'),
      'exact',
    ),
    true,
  )
  assert.equal(
    matchesChromePattern(
      'https://example.com:443/app/*',
      new URL('https://example.com/app/index.html'),
      'exact',
    ),
    true,
  )
  assert.equal(
    matchesChromePattern(
      'http://example.com:8080/app/*',
      new URL('http://example.com/app/index.html'),
      'exact',
    ),
    false,
  )

  // Malformed host/port patterns and chrome:// under <all_urls> are rejected
  assert.equal(matchesChromePattern('http://*./*', loopback, 'exact'), false)
  assert.equal(
    matchesChromePattern('http://localhost:99999/*', loopback, 'exact'),
    false,
  )
  assert.equal(matchesChromePattern('http://[]/*', loopback, 'exact'), false)
  assert.equal(matchesChromePattern('http:///*', loopback, 'exact'), false)
  assert.equal(
    matchesChromePattern(
      '<all_urls>',
      new URL('chrome://extensions/'),
      'exact',
    ),
    false,
  )

  // Ephemeral two-port glob checks: exclude_globs `*1*` does not falsely drop the entry
  // because probe port 56789 has no `1`, while include_globs `http://localhost:1/*` is rejected
  const localhostUrl = new URL('http://localhost:1/index.html')
  assert.equal(
    matchesContentScriptEntry(
      entryOf({
        matches: ['http://localhost/*'],
        excludeGlobs: ['*1*'],
      }),
      localhostUrl,
      'ephemeral',
    ),
    true,
  )
  assert.equal(
    matchesContentScriptEntry(
      entryOf({
        matches: ['http://localhost/*'],
        includeGlobs: ['http://localhost:1/*'],
      }),
      localhostUrl,
      'ephemeral',
    ),
    false,
  )
  // Five-digit ephemeral port include_globs (e.g. :?????) passes preflight via ephemeral range check
  assert.equal(
    matchesContentScriptEntry(
      entryOf({
        matches: ['http://127.0.0.1/*'],
        includeGlobs: ['http://127.0.0.1:?????/index.html'],
      }),
      loopback,
      'ephemeral',
    ),
    true,
  )
  // Excluding any two specific ephemeral ports never falsely drops a valid host candidate
  assert.equal(
    matchesContentScriptEntry(
      entryOf({
        matches: ['http://127.0.0.1/*'],
        excludeGlobs: ['http://127.0.0.1:56789/*', 'http://127.0.0.1:64159/*'],
      }),
      loopback,
      'ephemeral',
    ),
    true,
  )
  // Identical include_globs and exclude_globs leave zero matching ephemeral ports and return false
  assert.equal(
    matchesContentScriptEntry(
      entryOf({
        matches: ['http://127.0.0.1/*'],
        includeGlobs: ['http://127.0.0.1:5????/index.html'],
        excludeGlobs: ['http://127.0.0.1:5????/index.html'],
      }),
      loopback,
      'ephemeral',
    ),
    false,
  )
  // Literal `*` in a URL path still matches wildcard `*` patterns and globs
  const starUrl = new URL('http://127.0.0.1:51234/*demo.html')
  assert.equal(
    matchesChromePattern('http://127.0.0.1/*', starUrl, 'exact'),
    true,
  )
  assert.equal(matchesChromeGlob('http://127.0.0.1:*/*', starUrl), true)
})
