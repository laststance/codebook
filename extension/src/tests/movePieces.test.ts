import assert from 'node:assert/strict'
import { test } from 'node:test'

import { movePieces } from '../utils/movePieces'

const maskHunter2 = (text: string): string =>
  text.replaceAll('hunter2', '[masked]')

/** Masks a text that came in parts, and names each part by its position. */
function maskedParts(
  parts: readonly string[],
  mask: (text: string) => string,
): [number, string][] {
  return movePieces(
    parts.map((text, origin) => ({ origin, text })),
    mask(parts.join('')),
    mask,
  ).map(({ origin, text }) => [origin, text])
}

// protects=the place and the time of every part of a server's output, whatever a mask did to it; fails_when=a part shows up under another part's place, a mask is cut in two, or text is lost; no_claim=what a mask hides
test('each part of a masked text is found again, and a mask over several parts belongs to the first', () => {
  // Act and Assert
  assert.deepEqual(maskedParts(['reads ', 'the price\n'], maskHunter2), [
    [0, 'reads '],
    [1, 'the price\n'],
  ])
  assert.deepEqual(maskedParts(['pw hunt', 'er2 ok\n'], maskHunter2), [
    [0, 'pw [masked]'],
    [1, ' ok\n'],
  ])
  assert.deepEqual(maskedParts(['pw hun', 'ter', '2', ' ok\n'], maskHunter2), [
    [0, 'pw [masked]'],
    [3, ' ok\n'],
  ])
  assert.deepEqual(
    maskedParts(
      ['hunter2 a\n', 'b hunter2\n', 'c hunt', 'er2 d hunter2\n'],
      maskHunter2,
    ),
    [
      [0, '[masked] a\n'],
      [1, 'b [masked]\n'],
      [2, 'c [masked]'],
      [3, ' d [masked]\n'],
    ],
  )
})

// protects=the mask itself, for a value that ends as the mask does; fails_when=the mask is cut and its last character stands at another time; no_claim=other marks
test('a mask is never cut, also when the value ends like the mask', () => {
  // Act
  const parts = maskedParts(['key a[b', '] ok\n'], (text) =>
    text.replaceAll('a[b]', '[masked]'),
  )

  // Assert
  assert.deepEqual(parts, [
    [0, 'key [masked]'],
    [1, ' ok\n'],
  ])
})

// protects=the lines behind one that is left out of the output; fails_when=they count to the part that is gone; no_claim=which lines are left out
test('a part that is left out leaves the parts behind it their places', () => {
  // Act
  const parts = maskedParts(
    ['Debugger attached.\n', 'Debug output\n'],
    (text) => text.replace('Debugger attached.\n', ''),
  )

  // Assert
  assert.deepEqual(parts, [[1, 'Debug output\n']])
})

// Value: protects=the order of a server's lines when it prints a header list line by line: each line stays with the text it came in; fails_when=a line that reads differently inside the list counts to the text before it, which may stand before a line of the other channel; why_new=a random server printed one, and three of its lines moved up; seam=none; no_claim=which elements of a list are hidden
test('a line that reads differently behind the lines before it still counts to the text it came in', () => {
  // Act
  const parts = maskedParts(
    ["headers [ 'Set-Cookie', [\n", "  'id=7',\n", '] ]\n', 'saved\n'],
    (text) =>
      text.includes("'Set-Cookie'") && text.includes("'id=7'")
        ? text.replace("'Set-Cookie'", '[masked]').replace("'id=7'", '[masked]')
        : text,
  )

  // Assert
  assert.deepEqual(parts, [
    [0, 'headers [ [masked], [\n'],
    [1, '  [masked],\n'],
    [2, '] ]\n'],
    [3, 'saved\n'],
  ])
})
