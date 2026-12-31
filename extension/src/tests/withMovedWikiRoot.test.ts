import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

import { withMovedWikiRoot } from '../utils/withMovedWikiRoot'
import { withServedAddresses } from '../utils/withServedAddresses'

const MOVED_ROOT = { from: '/work/my app', to: "/work/Tom's app+1" }
/** The opened folder as a link writes it. */
const TO = '%2Fwork%2FTom%27s%20app%2B1'

// Value: protects=the links of a Wiki whose project moved, of every Codebook that wrote one: 0.2.29 wrote a space as a plus; fails_when=such a link keeps the old folder, or anything else of the address changes on the way; why_new=Issue 571
test('the project folder of a Codebook address is turned to the opened one, and the rest of the address stays as written', () => {
  // Arrange
  const addresses = [
    'vscode://laststance.codebook/source?root=%2Fwork%2Fmy%20app&path=src%2F%2Bpage.svelte&line=3&sha256=0f',
    'vscode://laststance.codebook/source?root=%2Fwork%2Fmy+app&path=two+words.ts&line=3',
    'cursor://laststance.codebook/update?root=%2Fwork%2Fmy%20app',
    'vscode://laststance.codebook/settings?a=1&root=%2Fwork%2Fmy%20app#top?root=%2Fwork%2Fmy%20app',
  ]

  // Act
  const turned = addresses.map((address) =>
    withMovedWikiRoot(address, MOVED_ROOT),
  )

  // Assert
  assert.deepEqual(turned, [
    `vscode://laststance.codebook/source?root=${TO}&path=src%2F%2Bpage.svelte&line=3&sha256=0f`,
    `vscode://laststance.codebook/source?root=${TO}&path=two+words.ts&line=3`,
    `cursor://laststance.codebook/update?root=${TO}`,
    `vscode://laststance.codebook/settings?a=1&root=${TO}#top?root=%2Fwork%2Fmy%20app`,
  ])
})

// Value: protects=the learner on Windows, where a look at a path such as \\host\share opens a connection to that host; fails_when=a link of a cloned repository's page has the reader ask the file system for the folder that it names; why_new=review round of Cycle 0230
test('a link that names the old folder in another Unicode form is turned without a look at the disk', (context) => {
  // Arrange
  const looks: string[] = []
  context.mock.method(fs, 'statSync', (path: string) => {
    looks.push(path)
  })

  // Act
  const turned = withMovedWikiRoot(
    `vscode://laststance.codebook/update?root=${encodeURIComponent('/net/evil.example/cafe\u0301')}`,
    { from: '/net/evil.example/caf\u00e9', to: '/work/app' },
  )

  // Assert
  assert.equal(turned, 'vscode://laststance.codebook/update?root=%2Fwork%2Fapp')
  assert.deepEqual(looks, [])
})

// Value: protects=the editor's rule that a link opens only what its own project holds; fails_when=a link that names a third project, or hides its root behind another one, is turned to the opened project; why_new=Issue 571, criterion 7
test('an address that names another folder, or none, stays as it is', () => {
  // Arrange
  const addresses = [
    'vscode://laststance.codebook/source?root=%2Fwork%2Fother&path=a.ts',
    'vscode://laststance.codebook/source?root=%2Fwork%2Fmy%20app%2Finner&path=a.ts',
    'vscode://laststance.codebook/source?root=%2Fwork%2Fother&root=%2Fwork%2Fmy%20app',
    'vscode://laststance.codebook/source?path=a.ts',
    'vscode://laststance.codebook/source#?root=%2Fwork%2Fmy%20app',
  ]

  // Act
  const turned = addresses.map((address) =>
    withMovedWikiRoot(address, MOVED_ROOT),
  )

  // Assert
  assert.deepEqual(turned, addresses)
})

// Value: protects=every form in which a page writes a Codebook link, and what is no link: fails_when=a link written another way keeps the old folder, a web address with such a parameter is changed, or the new folder's own characters end the attribute; why_new=Issue 571
test('a served page of a moved project has its Codebook links turned in every form of writing, and nothing else', () => {
  // Arrange
  const page =
    '<a href="vscode://laststance.codebook/update?root=%2Fwork%2Fmy%20app">a</a>' +
    "<a href='vs&#99;ode://laststance.codebook/settings?root=%2Fwork%2Fmy+app'>b</a>" +
    '<a href=vscode://laststance.codebook/source?root=%2Fwork%2Fmy%20app&amp;path=a.ts&amp;line=1>c</a>' +
    '<a href="https://example.org/?root=%2Fwork%2Fmy%20app">d</a>' +
    '<p>vscode://laststance.codebook/update?root=%2Fwork%2Fmy%20app</p>'

  // Act
  const served = withServedAddresses(page, 'cursor', undefined, MOVED_ROOT)

  // Assert
  assert.equal(
    served,
    `<a href="cursor://laststance.codebook/update?root=${TO}">a</a>` +
      `<a href="cursor://laststance.codebook/settings?root=${TO}">b</a>` +
      `<a href="cursor://laststance.codebook/source?root=${TO}&amp;path=a.ts&amp;line=1">c</a>` +
      '<a href="https://example.org/?root=%2Fwork%2Fmy%20app">d</a>' +
      '<p>vscode://laststance.codebook/update?root=%2Fwork%2Fmy%20app</p>',
  )
})

// Value: protects=the links of a page that a hand or a tool left without its end tags; fails_when=the reader's script goes to the page's end and the links before it keep the old folder; why_new=review round of Cycle 0230 (no test failed without this)
test('a served page of a moved project without a body end has its links turned too', () => {
  // Act
  const served = withServedAddresses(
    '<a href="vscode://laststance.codebook/update?root=%2Fwork%2Fmy%20app">a</a>',
    'cursor',
    '<script src="qa.js"></script>',
    MOVED_ROOT,
  )

  // Assert
  assert.equal(
    served,
    `<a href="cursor://laststance.codebook/update?root=${TO}">a</a><script src="qa.js"></script>`,
  )
})
