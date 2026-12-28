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
  assert.equal(
    source.shown[0],
    "if (!passwordsMatch) return 'Invalid credentials.'",
  )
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

// Value: protects=a password of the learner's project beside anything else on its line: a comment, a second setting, the rest of a command; fails_when=what stands behind or before a value decides whether it is one, or the refusal names another line; why_new=review of 0.2.196 (createHiddenTextCheck.ts:26); seam=none (the real search)
test('words that repeat a password are found, whatever else stands on its line', () => {
  // Arrange: the same value, each time beside something else.
  const written: [path: string, line: string][] = [
    ['config/db.yml', 'password: low-entropy # change me'],
    ['config/db.yml', '{ password: low-entropy, user: x }'],
    ['.env.example', 'DB_PASSWORD=low-entropy # local'],
    ['bin/run.sh', 'DB_PASSWORD=low-entropy ./run'],
    ['bin/run.sh', 'mysql --password=low-entropy db'],
    ['bin/run.sh', 'export TOKEN=lowentropy; ./start'],
    ['Dockerfile', 'ENV DB_PASSWORD=low-entropy USER=x'],
    ['Caddyfile', 'basicauth password lowentropy admin'],
    ['a.json', '{"password":"low-entropy","user":"admin"}'],
    ['a.jsonc', '"password": "low-entropy", // change'],
    ['a.xml', '<add key="password" value="low-entropy" />'],
    ['a.ini', 'password=low-entropy ; note'],
    ['a.toml', 'password = "low-entropy" # old'],
    ['a.ts', "connect('user=admin password=lowentropy port=1')"],
    ['a.ts', "run(token, 'mysql --password lowentropy db')"],
    ['a.ts', '// password: lowentropy, user: admin'],
    // Between the words of a sentence only one that looks like a key is a value.
    ['a.ts', '// password: low#entropy is the local one'],
    ['README.md', 'The password is `low-entropy`.'],
    ['README.md', 'The password is low#entropy.'],
    ['README.md', '| password | low#entropy | on this machine only |'],
  ]

  // Act
  const lines = written.map(([path, line]) => {
    const [value] = /low[-#]?entropy/.exec(line)!
    return readFigureSource(['', line], path).hiddenLineOf(`It is ${value}!`)
  })

  // Assert
  assert.deepEqual(
    written.filter((_line, index) => lines[index] !== 2),
    [],
  )
})

// Value: protects=a password that holds the signs which separate values elsewhere; fails_when=a comma, a bracket, a semicolon or a quote mark in a value splits it into parts too short to be found; why_new=review of 0.2.196 (createHiddenTextCheck.ts:26); seam=none (the real search)
test('words that repeat a password with signs in it are found', () => {
  // Arrange
  const values = ['ab,cd;ef', 'ab=cd:ef', '(ab-1)', 'ab"cd"ef', '{ab}|cd']

  // Act
  const missed = values.filter((value) => {
    const settings = readFigureSource([`password: ${value} # x`], 'a.yml')
    const code = readFigureSource(
      [`const password = '${value}', user = 'x'`],
      'a.ts',
    )
    return !(
      settings.repeatsHidden(`It is ${value}.`) &&
      code.repeatsHidden(`It is ${value}.`)
    )
  })

  // Assert
  assert.deepEqual(missed, [])
})

// Value: protects=the author who explains a line that names a token with the words of its comment or its message; fails_when=an ordinary word of a comment, a message or a document is refused, or a word given as a value there may be said; why_new=review of 0.2.196 (cost of the wider rule); seam=none (the real search)
test('the words of a comment, a message and a document may be written, a value given in them that looks like a key may not', () => {
  // Arrange
  const code = readFigureSource(
    [
      'if (isOld(token)) return // token expired, sign in again',
      "fail('The session ended: it-was-closed')",
      '/** Password: samplevalue7 is for this machine. */',
    ],
    'src/a.ts',
  )
  const settings = readFigureSource(
    ['token: x # rotate it every month', '# password samplevalue7'],
    'a.yml',
  )
  const document = readFigureSource(
    ['The token expires after an hour.', 'password samplevalue7'],
    'README.md',
  )

  // Act
  const refused = [
    [code, 'The visitor whose token expired signs in again.'],
    [code, 'The session ended.'],
    [code, 'it-was-closed'],
    [code, 'samplevalue7'],
    [settings, 'It is rotated every month: rotate it.'],
    [settings, 'samplevalue7'],
    [document, 'It expires after an hour.'],
    [document, 'samplevalue7'],
  ].map(([source, words]) =>
    (source as typeof code).hiddenLineOf(words as string),
  )

  // Assert
  assert.deepEqual(refused, [
    undefined,
    undefined,
    undefined,
    3,
    undefined,
    2,
    undefined,
    2,
  ])
})

// Value: protects=the table every sign-in explanation needs: who is sent where, and what the request's header is called; fails_when=the address of a page or the word Bearer is refused, or a path or a word that is the secret itself may be said; why_new=review of 0.2.196; seam=none (the real search)
test('the page a visitor is sent to and the word Bearer may be written, a path given to a password may not', () => {
  // Arrange
  const source = readFigureSource(
    [
      "if (!session) redirect('/login')",
      "headers.set('Authorization', 'Bearer ' + token)",
      "const password = '/samplepath'",
      "setPassword('/otherpath')",
    ],
    'src/a.ts',
  )

  // Act
  const lines = [
    'The visitor is sent to /login.',
    'The token follows the word Bearer.',
    'It is /samplepath.',
    'It is /otherpath.',
  ].map((words) => source.hiddenLineOf(words))

  // Assert
  assert.deepEqual(lines, [undefined, undefined, 3, 4])
})

// Value: protects=a password that contains a word the article may say; fails_when=the word `password`, `Bearer` or one the source also shows excuses the longer value it stands in; why_new=review of 0.2.196 (createHiddenTextCheck.ts:33); seam=none (the real search)
test('a harmless word excuses itself and not the value it is a part of', () => {
  // Arrange: the value, the source that holds it, and what may still be written about that source.
  const written: [value: string, path: string, line: string, word: string][] = [
    ['password=1234', 'a.ts', "const password = 'password=1234'", 'password'],
    ['password!', 'a.ts', "const password = 'password!'", 'password'],
    ['password}', 'a.ts', "const password = 'password}'", 'password'],
    ['password=1234', 'a.yml', 'password: password=1234 # x', 'password'],
    ['password+x', 'a.sh', 'export TOKEN=password+x;', 'password'],
    ['Bearer:abc1', 'a.ts', "const token = 'Bearer:abc1'", 'Bearer'],
    ['window:9911', 'a.ts', "const token = 'window:9911'", 'window'],
    ['token|ab', 'a.ts', "login('admin', token ?? 'token|ab')", 'token'],
  ]

  // Act
  const outcomes = written.map(([value, path, line, word]) => {
    const source = readFigureSource([line, 'show(window)'], path)
    return [
      source.hiddenLineOf(`It is ${value}`),
      source.hiddenLineOf(`The ${word} is typed.`),
    ]
  })

  // Assert
  assert.deepEqual(
    outcomes,
    written.map(() => [1, undefined]),
  )
})

// Value: protects=the chat that corrects a refused figure at the line the message names; fails_when=a sentence that repeats two hidden values is answered with the later line, because the first one is found only as a whole; why_new=hosted review of 0.2.196 (createHiddenTextCheck.ts:159); seam=none (the real search)
test('of two repeated hidden values the first line is named, whichever way each is found', () => {
  // Arrange
  const source = readFigureSource(
    ["const token = '(ab-1)'", "const password = 'low-entropy-sample'"],
    'src/a.ts',
  )

  // Act
  const lines = [
    'Both (ab-1) and low-entropy-sample.',
    'Only (ab-1).',
    'Only low-entropy-sample.',
  ].map((words) => source.hiddenLineOf(words))

  // Assert
  assert.deepEqual(lines, [1, 1, 2])
})
