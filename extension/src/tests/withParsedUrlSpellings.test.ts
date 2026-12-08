import assert from 'node:assert/strict'
import { test } from 'node:test'

import { withParsedUrlSpellings } from '../utils/withParsedUrlSpellings'

// Value: protects=a hidden value that is a URL is also hidden in the spelling the URL parser gives the request the page sends to it (Cycle 0167 final-range check, D21): an upper-case scheme and host read in lower case, an explicit default port is dropped, and an origin alone reads with and without its closing slash, each added after the values as written; fails_when=only the value as written is hidden, so `HTTP://APP.TEST:80/hooks/plain-words` in an env file never matches `http://app.test/hooks/plain-words`, the URL the page's request carries, and its path is kept; why_new=the helper is new, so every row is red with a stand-in that answers the values unchanged; seam=none; no_claim=a value the application rewrites before it sends it, a URL with a user name and a password (the request text never carries them)
test('a hidden URL value is also hidden in the URL parser’s spelling: lower-case host, no default port, an origin with and without its closing slash', () => {
  // Arrange
  const rows = [
    {
      name: 'an upper-case scheme and host',
      values: ['HTTPS://APP.TEST/Hooks/Plain-Words'],
      spellings: [
        'HTTPS://APP.TEST/Hooks/Plain-Words',
        'https://app.test/Hooks/Plain-Words',
      ],
    },
    {
      name: 'an explicit default port',
      values: [
        'http://app.test:80/hooks/plain-words',
        'https://app.test:443/hooks',
      ],
      spellings: [
        'http://app.test:80/hooks/plain-words',
        'https://app.test:443/hooks',
        'http://app.test/hooks/plain-words',
        'https://app.test/hooks',
      ],
    },
    {
      name: 'an origin alone',
      values: ['HTTP://Example.TEST:80'],
      spellings: [
        'HTTP://Example.TEST:80',
        'http://example.test/',
        'http://example.test',
      ],
    },
    {
      name: 'a value already in the parser’s spelling',
      values: ['http://app.test/hooks'],
      spellings: ['http://app.test/hooks'],
    },
    {
      name: 'values that are no http or https URL',
      values: ['plain-words', 'localhost:3000/api', 'FTP://APP.TEST/hooks'],
      spellings: ['plain-words', 'localhost:3000/api', 'FTP://APP.TEST/hooks'],
    },
  ]
  // Act
  const spelled = rows.map((row) => [
    row.name,
    withParsedUrlSpellings(row.values),
  ])
  // Assert
  assert.deepEqual(
    spelled,
    rows.map((row) => [row.name, row.spellings]),
  )
})
