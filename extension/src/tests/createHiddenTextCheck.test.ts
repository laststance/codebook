import assert from 'node:assert/strict'
import { test } from 'node:test'

import { readFigureSource } from '../wikiFigureSource'

// Value: protects=a password or a key of the learner's source that a figure's author copies into a sentence; fails_when=a hidden value of one token is not found: in quotes, without quotes, on the line below its name, as a number, in a setting, or a key of a known shape inside a longer text; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:463); seam=none (the real search)
test('words that repeat a hidden value of one token are found, wherever the source writes it', () => {
  // Arrange
  const key = ['ghp', 'a'.repeat(28)].join('_')
  const code = readFigureSource(
    [
      "const apiKey = 'low-entropy-sample', loginToken = 987654",
      'const dbPassword =',
      '  "correct-horse"',
      `const headerToken = 'Use ${key} here'`,
    ],
    'src/a.ts',
  )
  const settings = readFigureSource(['SESSION_TOKEN=plainword'], 'deploy.sh')

  // Act
  const found = [
    'It signs in with low-entropy-sample.',
    'The number is 987654.',
    'The word is “correct-horse”.',
    `It sends ${key}.`,
  ].map((text) => code.repeatsHidden(text))

  // Assert
  assert.deepEqual(found, [true, true, true, true])
  assert.equal(settings.repeatsHidden('The token is plainword.'), true)
})

// Value: protects=the author who explains a sign-in: its error message can be said at the first try; fails_when=a hidden text of several words, one word of it, a value shorter than six characters or the common word for a secret is refused; why_new=coordinator's rule for Cycle 0198; seam=none (the real search)
test('an error message on a line that names a password, short values and the word password may be written', () => {
  // Arrange
  const source = readFigureSource(
    [
      "if (!passwordsMatch) return 'Invalid credentials.'",
      '<input type="password" minLength={6} />',
      "const passwords = ['pine']",
    ],
    'src/sign-in.tsx',
  )

  // Act
  const refused = [
    'The form answers “Invalid credentials.”',
    'Invalid credentials',
    'The credentials are compared.',
    'The password has 6 characters or more.',
    'It is pine.',
  ].filter((text) => source.repeatsHidden(text))

  // Assert
  assert.ok(source.shown[0]?.endsWith('return [masked]'), source.shown[0])
  assert.deepEqual(refused, [])
})

// Value: protects=a hidden value that happens to be part of a longer word of the file, or to be written there in other letters; fails_when=being anywhere in what Codebook shows is enough to excuse a hidden value, or the same word in what is shown is not; why_new=self review of Cycle 0198's fixes; seam=none (the real search)
test('a hidden value is excused only by the same word in what is shown, not by a longer word or by other letters', () => {
  // Arrange
  const source = readFigureSource(
    [
      "const passwords = ['orange', 'Lisbon', 'window']",
      'const orangery = lisbon + window',
    ],
    'src/a.ts',
  )

  // Act
  const found = ['It is orange.', 'It is Lisbon.', 'It opens the window.'].map(
    (text) => source.repeatsHidden(text),
  )

  // Assert
  assert.deepEqual(found, [true, true, false])
})
