import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

import { breakWideWord } from '../ui/utils/breakWideWord'

/** Says that a line holds this many characters. */
const upTo =
  (characters: number) =>
  (text: string): boolean =>
    text.length <= characters

// protects=the learner who reads a function's or a file's name over a narrow column; fails_when=the name is cut in the middle of one of its parts although the part has a line of its own.
for (const { word, characters, lines } of [
  {
    word: 'fetchReservedBookings',
    characters: 9,
    lines: ['fetch', 'Reserved', 'Bookings'],
  },
  {
    word: 'app/desk/data.test.ts',
    characters: 9,
    lines: ['app/desk/', 'data.', 'test.ts'],
  },
  { word: 'PostgreSQL', characters: 7, lines: ['Postgre', 'SQL'] },
  { word: 'HTTPServer', characters: 6, lines: ['HTTP', 'Server'] },
])
  test(`${word} over a narrow lifeline is broken between its parts`, () => {
    // Act
    const broken = breakWideWord(word, upTo(characters))

    // Assert
    assert.deepEqual(broken, lines)
  })

// protects=the same learner for a plain word that is longer than the column; fails_when=the word leaves its column, or a letter is lost.
test('a word without parts is broken between its letters', () => {
  // Act
  const broken = breakWideWord('repository', upTo(6))

  // Assert
  assert.deepEqual(broken, ['reposi', 'tory'])
})

// protects=names that have room; fails_when=a word that fits is broken all the same.
test('a word that fits its column stays whole', () => {
  // Act
  const broken = breakWideWord('createBooking', upTo(13))

  // Assert
  assert.deepEqual(broken, ['createBooking'])
})

// protects=the page, which must not hang or lose a name in a column narrower than a letter; fails_when=the function drops the letters that fit no line.
test('a column narrower than a letter still gets every letter', () => {
  // Act
  const broken = breakWideWord('api', () => false)

  // Assert
  assert.deepEqual(broken, ['a', 'p', 'i'])
})

// protects=the page of the Learning summary, which runs this function as text; fails_when=it reads a name outside itself.
test('a word is broken by the function’s own text alone, as the page runs it', () => {
  // Arrange
  const asInPage: unknown = runInNewContext(
    `(${breakWideWord.toString()})('createBooking', (text) => text.length <= 7).join('|')`,
  )

  // Assert
  assert.equal(asInPage, 'create|Booking')
})
