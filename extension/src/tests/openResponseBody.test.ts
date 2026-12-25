import assert from 'node:assert/strict'
import { test } from 'node:test'

import { settledPartOf } from '../utils/settledPartOf'
import { shapeOpenBody } from '../utils/shapeOpenBody'

/** A made-up credential of a shape the masks know. */
const CREDENTIAL = 'abcdefgh12345'

/** Every beginning of a text, as a stream may be read after any of its bytes. */
function beginningsOf(text: string): string[] {
  return Array.from({ length: text.length }, (_, end) => text.slice(0, end + 1))
}

// protects=a credential that is still arriving in an open response; fails_when=any point at which the stream is read, or the run is stopped, shows its first characters; no_claim=a secret without a known shape or value
test('an open body shows no beginning of a credential, wherever it is read', () => {
  // Arrange
  const text = `data: ready\n\ndata: Bearer ${CREDENTIAL}\n\ndata: done\n\n`
  // Act
  const shown = beginningsOf(text).map((part) => settledPartOf(part, {}))
  // Assert
  for (const part of shown)
    assert.equal(/Bearer a|abcd/.test(part), false, JSON.stringify(part))
  assert.equal(
    shown.at(-1),
    'data: ready\n\ndata: Bearer [masked]\n\ndata: done\n\n',
  )
})

// protects=the values only this run knows (the typed password, a session cookie) and the learner's own folder; fails_when=their first characters are shown because the rest has not arrived, or anything is while the run may still learn a value; no_claim=a value the run never saw
test('an open body shows no beginning of a value the run knows or of a private folder', () => {
  // Arrange
  const known = {
    mask: (text: string) => text.replaceAll('hunter2', '[masked]'),
    holdback: () => 7,
    forms: () => ['hunter2'],
  }
  const roots = { storage: [], workspace: '/work/learner/shop' }
  const text = 'user ok\nword hunter2 end\nat /work/learner/shop/a.js\nlast\n'
  // Act
  const shown = beginningsOf(text).map((part) =>
    settledPartOf(part, { knownValues: known, privateRoots: roots }),
  )
  const whileLearning = settledPartOf(text, {
    knownValues: { ...known, holdback: () => Number.POSITIVE_INFINITY },
  })
  // Assert
  for (const part of shown)
    assert.equal(/word h|\/work/.test(part), false, JSON.stringify(part))
  assert.match(
    shown.at(-1) ?? '',
    /^user ok\nword \[masked\] end\nat .*a\.js\nlast\n$/,
  )
  assert.equal(whileLearning, '')
})

// protects=what an open body says of itself: how much is held back, and that it is not over; fails_when=the held-back end is silently missing, or a count is claimed for a masked text; no_claim=the wording of a body that ended
test('an open body says how much of it is not shown yet and that it is still open', () => {
  // Arrange
  const settled = (text: string): string => settledPartOf(text, {})
  const shape = (text: string, type = 'text/event-stream'): string =>
    shapeOpenBody(Buffer.from(text), type, settled)
  // Act
  const bodies = [
    shape('data: 1\n\n'),
    shape('data: 1\n\ndat'),
    shape(`data: Bearer ${CREDENTIAL}\n\n`),
    shape(''),
    shape('\u0000\u0001', 'image/png'),
    shapeOpenBody(Buffer.from([0x61, 0xff, 0xff, 0x0a]), 'text/plain', settled),
    shape('data: 1\n\n'.repeat(2_000)),
  ]
  // Assert
  assert.deepEqual(bodies.slice(0, 6), [
    'data: 1\n\n (still open)',
    'data: 1\n\n … at least 3 more bytes (still open)',
    'data: Bearer [masked]\n\n … more (still open)',
    ' (still open)',
    '(binary, at least 2 bytes, still open)',
    'a\uFFFD\uFFFD\n (still open)',
  ])
  assert.match(bodies[6] ?? '', /… at least 9808 more bytes \(still open\)$/)
})
