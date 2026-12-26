import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'

import { bashScriptHelp } from '../bashScriptHelp'
import { nodeScriptHelp } from '../nodeScriptHelp'
import { rustBinHelp } from '../rustBinHelp'
import { formatCliArgsForModal } from '../utils/formatRustBinArgsForModal'
import { hasSecretShape } from '../utils/hasSecretShape'
import { isSecretArgumentName } from '../utils/isSecretArgumentName'
import { createCliArgSanitizer } from '../utils/maskRustBinArgValues'

/** What the output, the values and the replay show of a line, for a run with these arguments. */
const shown = (args: string[], line: string) =>
  createCliArgSanitizer((text) => text, args)(line)

/** What the confirmation shows of the arguments. */
const asked = (args: string[]) =>
  formatCliArgsForModal(args, (text) => text).replace(/^, \d+ arguments? /, '')

// protects=a secret in a command that is handed on whole (`cargo watch -x "run -- --token …"`) shows nowhere, and the rest of the command stays readable; fails_when=only a flag that is an argument of its own, or a name with `=`, announces a secret
test('a secret behind its flag inside one argument is hidden, and the command around it is not', () => {
  // Arrange
  const watched = ['watch', '-x', 'run -- --password plain-word --fast']
  const passedOn = ['--extra-args=--token plain-word --fast']
  const quoted = ["mysql --password 'my plain word' shop"]

  // Act / Assert
  assert.equal(
    shown(watched, 'exec: cargo run -- --password plain-word --fast'),
    'exec: cargo run -- --password [masked] --fast',
  )
  assert.equal(shown(passedOn, 'got plain-word'), 'got [masked]')
  assert.equal(shown(quoted, 'as my plain word'), 'as [masked]')
  assert.equal(
    asked(watched),
    '["watch", "-x", "run -- --password [masked] --fast"]',
  )
})

// protects=`-Dpassword=…`, `password[]=…` and a quoted short value are hidden like `--password=…`; fails_when=the letter of the flag, or the signs around the name, count as part of the name
test('a secret name is known behind a one-letter flag, with signs after it and with a quoted value', () => {
  for (const argument of [
    '-Dpassword=plain-word',
    '-ePGPASSWORD=plain-word',
    '--password[]=plain-word',
    '--password+=plain-word',
    "{'password' => 'plain-word'}",
  ])
    assert.equal(shown([argument], 'got plain-word'), 'got [masked]', argument)
  assert.equal(shown(['{"token":"abc"}'], 'got abc'), 'got [masked]')
})

// protects=a one-time code, a PIN and a password under the name an environment gives it show nowhere; fails_when=only the names a program's variables have are known
test('the names of codes, PINs and environment passwords announce a secret', () => {
  // Arrange
  const names = [
    'otp',
    'totp',
    'pin',
    'passcode',
    'one-time-code',
    '2FA_CODE',
    'auth',
    'basic-auth',
    'PGPASSWORD',
    'SSHPASS',
    'GITHUB_PAT',
    'GITHUBPAT',
    'MYSQL_PWD',
  ]

  // Act
  const missed = names.filter((name) => !isSecretArgumentName(name))

  // Assert
  assert.deepEqual(missed, [])
  assert.equal(
    shown(['--otp', '123456', '--pin', '4821'], 'sent 123456 and 4821'),
    'sent [masked] and [masked]',
  )
  assert.equal(shown(['PGPASSWORD=abc'], 'got abc'), 'got [masked]')
  assert.equal(shown(['--auth', 'ada:abcd'], 'as abcd'), 'as [masked]')
})

// protects=what a program was told to do stays readable; fails_when=a word that only contains or ends like a secret's name, or a number of tokens, is taken for a secret
test('ordinary names, counts and switches hide nothing', () => {
  // Arrange
  const names = [
    'pattern',
    'path',
    'pinned',
    'compass',
    'BYPASS',
    'author',
    'compat',
    'EXPAT',
    'exit-code',
    'zip-code',
    'token-limit',
    'spin',
  ]
  const args = [
    '--max-tokens',
    '10',
    '--tokens=20',
    '--no-auth',
    'list',
    '--compass',
    'north',
  ]

  // Act
  const mistaken = names.filter((name) => isSecretArgumentName(name))

  // Assert
  assert.deepEqual(mistaken, [])
  assert.equal(
    shown(args, 'list 100 rows of 2010 north'),
    'list 100 rows of 2010 north',
  )
  // One token is no count, also when it is a number.
  assert.equal(shown(['--token', '4821'], 'got 4821'), 'got [masked]')
})

// protects=the words after a token in an address stay readable all over the replay, and the token does not show when a fragment follows it; fails_when=the value goes on to the end of the argument, or to the fragment
test('a secret parameter of an address ends where the address ends it', () => {
  // Arrange
  const address = [
    '--url',
    'https://example.com/a?token=plain-word&format=json#top',
  ]

  // Act / Assert
  assert.equal(
    shown(address, 'plain-word as json, format json'),
    '[masked] as json, format json',
  )
  assert.equal(
    asked(address),
    '["--url", "https://example.com/a?token=[masked]&format=json#top"]',
  )
  // Elsewhere only the program knows the end: a password may hold the sign.
  assert.equal(shown(['--password=abcd&efgh'], 'abcd&efgh'), '[masked]')
})

// protects=the learner who allows a command sees each of its options, whatever stands before them; fails_when=the mask of a secret goes on over the option behind it, so `--delete-all` is allowed unseen
test('the confirmation shows every option behind a secret in a command', () => {
  // Act / Assert — each way a value can end
  assert.equal(
    asked(['watch', '-x', 'run -- --token=plain-word --delete-all']),
    '["watch", "-x", "run -- --token=[masked] --delete-all"]',
  )
  assert.equal(
    asked(['run --token="plain two" --delete-all']),
    '["run --token=[masked] [masked] --delete-all"]',
  )
  assert.equal(
    asked(["run --token='plain two' --delete-all"]),
    '["run --token=[masked] [masked] --delete-all"]',
  )
  assert.equal(
    asked(['run --token=plain\\ two --delete-all']),
    '["run --token=[masked] [masked] --delete-all"]',
  )
  assert.equal(
    asked(['run --token plain-word --name "x y" --delete-all']),
    '["run --token [masked] --name \\"x y\\" --delete-all"]',
  )
  assert.equal(
    asked(['curl -H "Authorization: Bearer plain-word" --delete-all']),
    '["curl -H \\"Authorization: [masked] [masked]\\" --delete-all"]',
  )
  // An empty value is not the option behind it.
  assert.equal(
    asked(['run --token= --delete-all']),
    '["run --token= --delete-all"]',
  )
  // Where only the program knows the end, the options still stand there.
  assert.equal(
    asked(['API_KEY=plain-word rm -rf src']),
    '["API_KEY=[masked] [masked] -rf src"]',
  )
  assert.equal(
    asked(['["x","--token=plain-word","--delete-all"]']),
    '["[\\"x\\",\\"--token=[masked]\\",\\"--delete-all\\"]"]',
  )
})

// protects=no option and no word of a command disappears by the value of another argument; fails_when=a flag's name, or a part of it, equals a secret and is masked with it, or several hidden words read as one
test('the confirmation keeps the names of options whole and shows how many words are hidden', () => {
  // Act / Assert
  assert.equal(
    asked(['--token=delete', '--delete-all']),
    '["--token=[masked]", "--delete-all"]',
  )
  assert.equal(
    asked(['--token', '--delete-all', '-rf']),
    '["--token", "--delete-all", "-rf"]',
  )
  assert.equal(
    asked(['--token', 'plain-word --delete-all']),
    '["--token", "[masked] --delete-all"]',
  )
  assert.equal(
    asked(['API_KEY=plain-word delete everything']),
    '["API_KEY=[masked] [masked] [masked]"]',
  )
  // The words are hidden all the same.
  assert.equal(
    shown(['--password=plain word --fast'], 'as plain word'),
    'as [masked]',
  )
})

// protects=a secret whose value begins with a colon is hidden like any other; fails_when=the two colons of a Rust path spare the flag before them
test('two colons behind a flag begin its value, and in a Rust path they do not', () => {
  for (const flag of [
    '--password',
    '-password',
    '/password',
    '--user-token',
    'X-Api-Key',
    'run -Dpassword',
  ]) {
    assert.equal(asked([`${flag}::plain-word`]), `["${flag}::[masked]"]`, flag)
    assert.equal(
      shown([`${flag}::plain-word`], 'got plain-word'),
      'got [masked]',
      flag,
    )
  }
  assert.equal(
    asked(['--test', 'auth::session::restores']),
    '["--test", "auth::session::restores"]',
  )
})

// protects=a base64 key is hidden although it holds slashes, and the path of a file is not; fails_when=a slash ends the run a key is known by, or folders with short names and numbers read as a key
test('a random key with slashes is hidden and a path is not', () => {
  // Arrange — the keys are built here, so that no secret scan reads them in this file.
  const keys = [
    ['q7RzT0aX', 'b93LkVw2', 'MnY4pS1d'].join('/'),
    ['kX9/2mQv', '7Lp4Zt8R', 'b1Wn/c6J', 'y3Hs5Gd0'].join(''),
    ['Zt4+Rb8V', 'w1/Np3x9', 'Kq2Lm7=='].join(''),
  ]
  const paths = [
    'crates/types/src/lib.rs',
    'src/components/UserProfileCardV2/index',
    'node_modules/next/dist/compiled/webpack/bundle5',
    'target/debug/build/core2/7c02dd3273a975dc/out',
    'DerivedData/App2/Build/Products/Debug',
    'packages/web/public/Icons/2x/Home24',
    'v1/users/42/orders/7/Items',
  ]

  // Act
  const missed = keys.filter((key) => !hasSecretShape(key))
  const mistaken = paths.filter((path) => hasSecretShape(path))

  // Assert
  assert.deepEqual(missed, [])
  assert.deepEqual(mistaken, [])
})

// protects=the learner reads in the confirmation what every other place shows of the arguments, no more of a secret and no less of the rest; fails_when=the dialog has a rule of its own
test('the confirmation hides exactly what the output hides', () => {
  // Arrange
  const randomKey = ['q7RzT0aX', 'b93LkVw2', 'MnY4'].join('')
  // Joined here, so that no secret scan reads an address with a password in this file.
  const database = (password: string) =>
    ['postgres://ada', `${password}@db.example:5432/shop`].join(':')

  // Act / Assert
  assert.equal(asked(['API_KEY=plain-word']), '["API_KEY=[masked]"]')
  assert.equal(
    asked(['--env=API_KEY=plain-word']),
    '["--env=API_KEY=[masked]"]',
  )
  assert.equal(asked(['-password', 'plain-word']), '["-password", [masked]]')
  assert.equal(
    asked(['--', '--token', 'plain-word']),
    '["--", "--token", [masked]]',
  )
  assert.equal(asked(['use', randomKey]), '["use", [masked]]')
  // Which database the program works on is what the learner agrees to.
  assert.equal(
    asked([database('plain-word')]),
    JSON.stringify([database('[masked]')]),
  )
  // An argument that is the word itself is told from a hidden one.
  assert.equal(asked(['[masked]']), '["[masked]"]')
})

// protects=a learner and a chat read for each of the three profiles which arguments are hidden, the dialog included; fails_when=one text keeps an older rule
test('the README and the helps state the rule for all three profiles', async () => {
  // Arrange
  const rule =
    'PGPASSWORD=abc), also inside an argument that holds a whole command (run -- --token abc)'
  const plain = (text: string) => text.replaceAll('`', '')
  const readme = plain(
    await readFile(join(__dirname, '..', '..', 'README.md'), 'utf8'),
  )

  // Act
  const helps = [bashScriptHelp, nodeScriptHelp, rustBinHelp].filter((help) =>
    plain(JSON.stringify(help())).includes(rule),
  )

  // Assert
  assert.equal(readme.split(rule).length - 1, 3)
  assert.equal(helps.length, 3)
})
