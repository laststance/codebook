import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

/** What a comparison answers. */
type Compared = {
  isSame?: true
  difference?: { text: string; isTakenByTracks: boolean }
  undecided?: string
  takes?: (text: string) => boolean
}
/** A part of a grammar, as the family's reader makes it. */
type Part = Record<string, unknown> & { kind: string }

const comparedWith = async (
  tree: Part,
  { source, flags }: RegExp,
): Promise<Compared> => {
  const { comparedWith: compare } = (await import(
    pathToFileURL(
      join(
        __dirname,
        '..',
        '..',
        'skills',
        'codebook',
        'explainer-expressions.mjs',
      ),
    ).href
  )) as {
    comparedWith: (
      rule: Record<string, unknown>,
      expression: { source: string; flags: string },
    ) => Compared
  }
  return compare(
    {
      name: 'whole',
      tree,
      treeOf: () => tree,
      endless: 1_000_000,
      isInSet: (
        { ranges, isNot }: { ranges: [number, number][]; isNot: boolean },
        sign: string,
      ) =>
        ranges.some(
          ([from, to]) =>
            sign.codePointAt(0)! >= from && sign.codePointAt(0)! <= to,
        ) !== isNot,
    },
    { source, flags },
  )
}
const text = (written: string): Part => ({ kind: 'text', text: written })
const signs = (first: string, last: string): Part => ({
  kind: 'set',
  isNot: false,
  ranges: [[first.codePointAt(0), last.codePointAt(0)]],
})
const repeat = (part: Part, least: number, most: number): Part => ({
  kind: 'repeat',
  least,
  most,
  parts: [part],
})
const row = (...parts: Part[]): Part => ({ kind: 'row', parts })
const ways = (...parts: Part[]): Part => ({ kind: 'ways', parts })
const ENDLESS = 1_000_000

// Protects: the reader who takes the tracks for the expression beside them. Fails when two ways to write one form pass for two forms, so a true figure is refused.
test('tracks and an expression that take the same texts are the same, however each is written', async () => {
  // Act
  const answers = await Promise.all([
    comparedWith(repeat(signs('0', '9'), 1, ENDLESS), /^\d\d*$/),
    comparedWith(ways(text('ab'), text('ac')), /^a(?:b|c)$/),
    comparedWith(repeat(text('a'), 0, 1), /^(?:a|)$/),
    comparedWith(repeat(signs('a', 'z'), 2, 3), /^[a-z]{2,3}?$/),
    comparedWith(ways(text('a'), text('A')), /^a$/i),
    comparedWith(text('AB'), /^\x41\u0042$/),
    comparedWith(ways(text('a'), text('b')), /^a$|^b$/),
    comparedWith(row(repeat(text('a'), 1, ENDLESS), text('b')), /^a+?b$/),
  ])

  // Assert
  assert.deepEqual(answers, Array(8).fill({ isSame: true }))
})

// Protects: the reader of a wrong figure and the chat that corrects it. Fails when a difference far from any sample is not found, or a longer text is named than the one that shows it.
test('the shortest text that only one of them takes shows the difference', async () => {
  // Act
  const answers = {
    letterBeyond: await comparedWith(
      repeat(signs('a', 'z'), 2, 2),
      /^[a-f]{2}$/,
    ),
    countBeyond: await comparedWith(
      repeat(signs('0', '9'), 1, ENDLESS),
      /^\d{1,3}$/,
    ),
    wayLeftOut: await comparedWith(text('get'), /^(get|put)$/),
    otherCase: await comparedWith(text('b'), /^b$/i),
    nothing: await comparedWith(repeat(text('a'), 0, 1), /^a$/),
  }

  // Assert
  assert.deepEqual(answers, {
    letterBeyond: { difference: { text: 'ag', isTakenByTracks: true } },
    countBeyond: { difference: { text: '0000', isTakenByTracks: true } },
    wayLeftOut: { difference: { text: 'put', isTakenByTracks: false } },
    otherCase: { difference: { text: 'B', isTakenByTracks: false } },
    nothing: { difference: { text: '', isTakenByTracks: true } },
  })
})

// Protects: the chat whose source searches in a text or reads its beginning. Fails when an expression without its ends is read in one way only, so a true figure is refused.
test('an expression without both ends is right for what it matches and for the texts it is found in', async () => {
  // Arrange
  const any = repeat({ kind: 'set', isNot: true, ranges: [] }, 0, ENDLESS)
  const digits = repeat(signs('0', '9'), 1, ENDLESS)

  // Act
  const answers = [
    await comparedWith(digits, /^\d+/),
    await comparedWith(row(digits, any), /^\d+/),
    await comparedWith(row(any, digits, any), /\d+/),
    await comparedWith(row(any, digits), /\d+/),
  ]

  // Assert
  assert.deepEqual(answers, [
    { isSame: true },
    { isSame: true },
    { isSame: true },
    { difference: { text: 'a0', isTakenByTracks: true } },
  ])
})

// Protects: the reader who would take a guess for a check. Fails when an expression no tracks can show, or one that would take too long, passes as compared.
test('what cannot be decided is said, with the reason', async () => {
  // Act
  const reasons = await Promise.all(
    [
      /^(?=.*\d)[a-z\d]+$/,
      /^(a)\1$/,
      /^\ba$/,
      /^😀$/,
      /^((a{1,60}){1,60}){1,60}$/,
    ].map(
      async (expression) =>
        (await comparedWith(repeat(signs('a', 'b'), 1, ENDLESS), expression))
          .undecided,
    ),
  )

  // Assert
  assert.deepEqual(reasons, [
    'looks ahead or back, which no tracks can show',
    'asks for a text it has met before, which no tracks can show',
    'asks for the border of a word, which Codebook does not compare',
    'needs a sign that no text of one line holds',
    'is too large to be compared with its tracks',
  ])
})

// Protects: the reader who types 😀 into the field below the tracks. Fails when signs with two units are left out of the comparison, so an expression that counts them as two passes for the same as tracks that count them as one.
test('an expression without the flag u is the same as its tracks only where the number of signs does not matter', async () => {
  // Arrange
  const any: Part = { kind: 'set', isNot: true, ranges: [] }
  const faces: Part = {
    kind: 'set',
    isNot: false,
    ranges: [
      [0x61, 0x61],
      [0x1f600, 0x1f64f],
    ],
  }
  const wordOf = ({ isSame, difference, undecided }: Compared): string =>
    isSame ? 'same' : (difference?.text ?? undecided ?? '')

  // Act
  const answers = {
    one: await comparedWith(any, /^.$/),
    oneWithFlag: await comparedWith(any, /^.$/u),
    several: await comparedWith(repeat(any, 1, ENDLESS), /^.+$/),
    upToThree: await comparedWith(repeat(any, 1, 3), /^.{1,3}$/),
    word: await comparedWith({ kind: 'any', name: 'word' }, /^\S+$/),
    faces: await comparedWith(faces, /^[a\u{1f600}-\u{1f64f}]$/u),
    fewerFaces: await comparedWith(faces, /^[a\u{1f600}-\u{1f64e}]$/u),
  }

  // Assert
  const asTwo =
    'counts a sign such as “😀” as two, and the tracks count it as one'
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(answers).map(([name, one]) => [name, wordOf(one)]),
    ),
    {
      one: asTwo,
      oneWithFlag: 'same',
      several: 'same',
      upToThree: asTwo,
      word: 'same',
      faces: 'same',
      fewerFaces: '\u{1f64f}',
    },
  )
  // What the expression takes is told by its own count.
  assert.deepEqual(
    ['a', '😀', '', 'ab', 'a😀', '😀😀'].map((sample) =>
      answers.upToThree.takes?.(sample),
    ),
    [true, true, false, true, true, false],
  )
})
