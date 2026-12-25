import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readJsonPage } from '../utils/readJsonPage'

const baseUri =
  'codebook://11111111-1111-4111-8111-111111111111/runs/22222222-2222-4222-8222-222222222222/node-stops/0/debugger-snapshot'

// protects=a page of quotes and backslashes, which the answer writes twice as long, stays below the 8,192 characters from which VS Code's Local chat writes a tool answer to a file; fails_when=a page is measured by its plain bytes; no_claim=a host's own wrapping of the answer
test('paged evidence preserves every Unicode and escaped JSON byte in answers an editor chat shows whole', () => {
  // Arrange
  const value = {
    text: '😀日本語\\"\n'.repeat(2000),
    state: { type: 'undefined' },
    empty: null,
  }
  let suffix: string | undefined,
    restored = '',
    pages = 0
  // Act
  do {
    const resource = readJsonPage(baseUri, value, suffix)
    assert.ok('text' in resource)
    const page = JSON.parse(resource.text)
    assert.ok(Buffer.byteLength(JSON.stringify(page.content)) <= 6_658)
    // Some chats give their model the structured result, which repeats the page beside its address.
    const structured = JSON.stringify({
      ok: true,
      uri: resource.uri,
      mimeType: resource.mimeType,
      data: page,
    })
    assert.ok(Buffer.byteLength(structured) < 8_192)
    assert.equal(page.offset, Buffer.byteLength(restored))
    restored += page.content
    pages++
    suffix = page.nextUri?.slice(baseUri.length + 1)
    assert.equal(page.complete, !suffix)
  } while (suffix)
  // Assert
  assert.ok(pages > 1)
  assert.deepEqual(JSON.parse(restored), value)
})

// protects=a page address an older build returned, whose pages were 4,096 bytes long, stays readable while the content is the same; fails_when=a cursor is valid only at this build's own page boundaries; no_claim=an address whose content changed, refused below
test('a page address of the earlier 4,096-byte pages still answers the rest of the same content', () => {
  // Arrange
  const value = { text: 'a'.repeat(5_000) }
  const first = readJsonPage(baseUri, value)
  assert.ok('text' in first)
  const { contentHash } = JSON.parse(first.text)
  // Act
  const rest = readJsonPage(baseUri, value, `pages/${contentHash}/4096`)
  assert.ok('text' in rest)
  const page = JSON.parse(rest.text)
  // Assert
  assert.equal(page.offset, 4_096)
  assert.equal(page.content, `${'a'.repeat(5_000 - 4_096 + 9)}"}`)
  assert.equal(page.complete, true)
})

// protects=a chat that reads a resource of one page is told that nothing is missing, and one that reads a page of several is not; fails_when=the one page still asks for all pages, or a page of several reads as complete evidence; no_claim=what the chat does with the sentence
test('a resource of one page says that it is complete and a page of several says that it alone is not', () => {
  // Arrange / Act
  const whole = readJsonPage(baseUri, { currentValue: '0' })
  const part = readJsonPage(baseUri, { text: 'a'.repeat(7_000) })
  assert.ok('text' in whole && 'text' in part)
  // Assert
  assert.equal(
    JSON.parse(whole.text).reading,
    'Complete in this one page: parse content as JSON.',
  )
  assert.equal(
    JSON.parse(part.text).reading,
    'One page of several: a page alone is not complete evidence. Follow nextUri while something you need is missing. To parse the JSON, or to say that you read it all, concatenate content from all pages in order.',
  )
})

test('changed evidence and invalid byte cursors cannot silently mix or omit saved content', () => {
  // Arrange
  const resource = readJsonPage(baseUri, { text: '😀'.repeat(2000) })
  assert.ok('text' in resource)
  const first = JSON.parse(resource.text),
    suffix = first.nextUri.slice(baseUri.length + 1)
  // Act / Assert
  assert.throws(() => readJsonPage(baseUri, { text: 'changed' }, suffix), {
    code: 'EVIDENCE_UNAVAILABLE',
  })
  for (const offset of [
    '-1',
    '01',
    '9007199254740992',
    String(first.totalBytes),
    '10',
  ]) {
    assert.throws(
      () =>
        readJsonPage(
          baseUri,
          { text: '😀'.repeat(2000) },
          `pages/${first.contentHash}/${offset}`,
        ),
      { code: 'INVALID_REFERENCE' },
    )
  }
})
