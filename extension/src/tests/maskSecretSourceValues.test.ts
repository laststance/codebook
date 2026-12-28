import assert from 'node:assert/strict'
import { test } from 'node:test'

import { maskSecretSourceValues } from '../utils/maskSecretSourceValues'

import { seededRandom } from './utils/seededRandom'

/** The first or last line of a private key, put together here so that this file holds none. @example keyLine('BEGIN') */
const keyLine = (edge: 'BEGIN' | 'END'): string =>
  ['-----', edge, ' PRIVATE', ' KEY', '-----'].join('')

/** Masks one line of a file of its own. */
const maskedLine = (path: string, line: string): string =>
  maskSecretSourceValues([line], path)[0]!

// Value: protects=the code around a secret, which a learner reads and a question is answered from; fails_when=more than the written value goes, or the value itself stays; no_claim=every way to write one (plantedSecrets.test.ts holds those)
test('of a line of code that gives a secret its value only that value is hidden, and the code around it can be read', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    ['a.ts', `const API_KEY = 'hunter2'`, `const API_KEY = [masked]`],
    ['a.ts', `this.token = \`hunter\``, `this.token = [masked]`],
    ['a.ts', `const password = 123456`, `const password = [masked]`],
    ['a.ts', `const password = 1_234_567n`, `const password = [masked]`],
    ['a.rs', `let password = 123456u128;`, `let password = [masked];`],
    [
      'a.tsx',
      `<Login password="hunter2" wide />`,
      `<Login password=[masked] wide />`,
    ],
    ['a.vue', `<Login :password="'hunter'" />`, `<Login :password=[masked] />`],
    [
      'a.py',
      `client(api_key="hunter2", size=5)`,
      `client(api_key=[masked], size=5)`,
    ],
    ['a.rs', `let token = r#"hunter"#;`, `let token = [masked];`],
    ['a.go', `apiKey := "hunter2"`, `apiKey := [masked]`],
    ['a.rb', `password = 'hunter2'`, `password = [masked]`],
  ]

  // Act
  const masked = written.map(([path, line]) => maskedLine(path, line))

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Value: protects=the code about sign-in, sessions and tokens, which is what a learner asks about; fails_when=a name, a call, a type, a path, a message, a comment or a class list is hidden because it stands near the name of a secret; no_claim=a word that is given to such a name as its value, which can be a password
test('code about sign-in, sessions and tokens is shown as it stands, line for line', () => {
  // Arrange
  const files: Readonly<Record<string, string[]>> = {
    'src/session.ts': [
      "import { deleteSessionToken } from '../auth/session-token.js'",
      "import type { Session } from './session'",
      "const language = cookies.get('chosen-language')",
      "const password = schema.safeParse(form.get('password'))",
      "const token = request.headers.get('authorization')?.replace('Bearer ', '')",
      "return fail(400, { success: false, message: 'Invalid password' })",
      "if (Date.now() >= session.expiresAt.getTime() - ms('15d')) {",
      "throw new Error('No session was found for this token.')",
      '// The handler is responsible for validating the cookie value.',
      '/** Reads the token of a visitor; a missing one is no error. */',
      'await fetch(`/api/saved-cookie/${this.#key}`, {',
      'const cookieName = `${prefix}.session-token`',
      "jwt.verify(token, publicPem, { algorithms: ['RS256'], issuer: 'shop' })",
      "const TOKEN_KIND = { word: 'word', number: 'number' }",
      'type Token = { kind: "word" | "sign"; key: string }',
      "session.cookie = { httpOnly: true, sameSite: 'lax', path: '/' }",
      "const [showPassword, setShowPassword] = useState('hidden')",
      "const hash = createHash('sha256').update(token).digest('hex')",
      "logger.info('password changed', { userId })",
      "test('refuses a login with a wrong password', () => {",
      "expect(screen.getByLabelText('Password')).toBeVisible()",
    ],
    'src/schema.ts': [
      "export const session = table('session', {",
      "  id: text('id').primaryKey(),",
      "  userId: uuid('user_id').notNull().references(() => user.id),",
      "  tokenHash: varchar('token_hash', { length: 64 }).notNull(),",
      "  expiresAt: timestamp('expires_at', { withTimezone: true }),",
      '})',
    ],
    'src/Login.vue': [
      '<label for="password" class="mt-2 text-sm font-medium">Password</label>',
      '<input id="password" type="password" name="password" autocomplete="current-password" />',
      '<p class="text-red-500">Your password is too short.</p>',
      '<Field type="password" id="login" name="secret-word" label="Your word" placeholder="At least eight" class="mt-2 w-full" />',
    ],
    'auth.py': [
      'def verify(token: str, *, algorithm: str = "HS256") -> bool:',
      '    """Checks the token of a request."""',
      "    password = request.form['password']",
      "    raise ValueError('The token has expired')",
    ],
    'auth.go': [
      'token := r.Header.Get("Authorization")',
      'Token string `json:"token" db:"token"`',
      'return fmt.Errorf("token %q is not valid", name)',
    ],
    'auth.rs': [
      '#[serde(rename = "access_token")]',
      'let token = env::var("API_TOKEN").expect("API_TOKEN is not set");',
    ],
    'Auth.php': [
      '<?php',
      "$password = $request->input('password');",
      "$request->validate(['password' => 'required|string|min:8']);",
      "return back()->withErrors(['password' => 'The password is wrong.']);",
    ],
    'run.sh': [
      'if [ -z "$TOKEN" ]; then echo "TOKEN is missing" >&2; exit 1; fi',
      'curl -H "Authorization: Bearer $TOKEN" "$HOST/api/session"',
      'read -r -s -p "Password: " password',
    ],
    'README.md': [
      'The password is asked for once, then a session keeps the visitor signed in.',
      'Set `API_TOKEN` to the token of your account.',
    ],
  }

  // Act
  const shown = Object.fromEntries(
    Object.entries(files).map(([path, lines]) => [
      path,
      maskSecretSourceValues(lines, path),
    ]),
  )

  // Assert
  assert.deepEqual(shown, files)
})

// Bug: hiding whole functions because their first line names a secret would leave nothing to explain.
test('a line that names a secret and holds no quote mark and no digit stays whole: signatures, conditions and calls', () => {
  // Arrange
  const lines = [
    'function login(user, password) {',
    'if (token && verify(token)) {',
    'const { token, user } = await readSession(request)',
    'export type Login = { password: string; token?: string }',
    'if (!token) return',
  ]

  // Act
  const masked = lines.map((line) => maskedLine('a.ts', line))

  // Assert
  assert.deepEqual(masked, lines)
})

// Bug: a value without quotes in a script, a setting, a comment or a document left the machine.
test('in settings, scripts, comments and documents the value of a secret is hidden also without quotes, and its line can be read', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    ['a.json', `  "apiKey": "hunter2",`, `  "apiKey": [masked],`],
    [
      'a.json',
      `  "user": "ann", "token": "hunter",`,
      `  "user": "ann", "token": [masked],`,
    ],
    ['a.toml', `api_key = "hunter2" # old`, `api_key = [masked] # old`],
    ['a.yaml', `password: hunter`, `password: [masked]`],
    ['.env.sample', `DB_PASSWORD = two words`, `DB_PASSWORD = [masked]`],
    ['run.sh', `export DB_PASSWORD=then`, `export DB_PASSWORD=[masked]`],
    ['scripts/ctl', `login --token hunter`, `login --token [masked]`],
    ['a.md', 'The password is `hunter`.', 'The password is [masked].'],
    [
      'a.md',
      `Its password: hunter2, for now`,
      `Its password: [masked], for now`,
    ],
    ['a.html', `<p>Password: hunter</p>`, `<p>Password: [masked]</p>`],
    ['a.ts', `/* password: hunter */`, `/* password: [masked] */`],
    ['a.vue', `<!-- password: hunter -->`, `<!-- password: [masked] -->`],
    ['a.py', `#password: hunter`, `#password: [masked]`],
    // `#` begins no comment here.
    ['a.ts', `this.#token = 'hunter'`, `this.#token = [masked]`],
  ]

  // Act
  const masked = written.map(([path, line]) => maskedLine(path, line))

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Bug: each round of review found another syntax that let a value out.
for (const [path, given] of [
  ['src/a.ts', "password = 'orchardlane'"],
  ['src/a.tsx', "  password: 'orchardlane',"],
  ['src/a.py', "password = 'orchardlane'"],
  ['src/a.go', 'password := "orchardlane"'],
  ['src/a.rs', 'let password = "orchardlane";'],
  ['src/a.swift', 'let password = "orchardlane"'],
  ['src/a.php', "$password = 'orchardlane';"],
  ['src/a.rb', "password = 'orchardlane'"],
  ['src/a.vue', "password = 'orchardlane'"],
  ['scripts/run.sh', 'PASSWORD=orchardlane'],
  ['a.json', '"password": "orchardlane"'],
  ['a.yaml', 'password: orchardlane'],
  ['a.toml', 'password = "orchardlane"'],
  ['a.md', 'password: orchardlane'],
] as const)
  test(`a password in ${path} stays hidden whatever signs stand on the line above it, brackets that nothing closes among them`, () => {
    // Arrange
    const random = seededRandom(1)
    const signs = [...`abcxyz /#*(){}[]>:;,.!&|+-_@~%0123456789`]
    const linesAbove = Array.from({ length: 5_000 }, () =>
      Array.from(
        { length: Math.floor(random() * 12) },
        () => signs[Math.floor(random() * signs.length)],
      ).join(''),
    )

    // Act
    const letThrough = linesAbove.filter((line) =>
      maskSecretSourceValues([line, given], path)
        .join('\n')
        .includes('orchardlane'),
    )

    // Assert
    assert.deepEqual(letThrough.slice(0, 3), [])
  })

// Bug: a number or a quote inside a key was masked first, so the key was no longer known and the rest of it left the machine.
test('a key of a known shape goes whole, on any line and whatever part of it the rule for the line masks', () => {
  // Arrange: each key holds digits and signs the rule stops at, and the word `tail` at its end.
  const keys = [
    ['Bearer', `1234-${'a'.repeat(20)}.56-tail`].join(' '),
    `smtp://mailer:12'34-pass"5-tail@smtp`,
    ['eyJ1234567', 'eyJ-12345-a', '12-tail'].join('.'),
    ['sk', `12-34-${'a'.repeat(16)}-tail`].join('-'),
    ['ghp', `${'a'.repeat(24)}tail`].join('_'),
  ]
  const writtenAs: [path: string, before: string, after: string][] = [
    ['src/a.ts', `const value = '`, `'`],
    ['src/a.ts', '// ', ''],
    ['src/a.ts', '// for the service: ', ' of the token'],
    ['src/a.ts', 'run(token) /* ', ' */'],
    ['run.sh', '# ', ' is the token'],
    ['a.md', '', ' is the token'],
  ]

  // Act
  const kept = writtenAs.flatMap(([path, before, after]) =>
    keys
      .map((key) => maskedLine(path, `${before}${key}${after}`))
      .filter((line) => /tail|aaaa/.test(line)),
  )

  // Assert
  assert.deepEqual(kept, [])
  assert.equal(
    maskedLine('src/a.ts', `const value = '${keys[4]}'`),
    "const value = '[masked]'",
  )
})

// Bug: the lines after a masked one had other numbers than in the file, so a citation opened the wrong line.
test('every line keeps its number, also in a private key and in a value that goes on', () => {
  // Arrange
  const source = [
    'export const apiKey =',
    "  'hunter2' +",
    "  'hunter3'",
    'const credentials = {',
    "  user: 'hunter4',",
    '}',
    `const pem = \`${keyLine('BEGIN')}`,
    'hunter8',
    `${keyLine('END')}\``,
    "const rows = 'five'",
    'const readToken = () => {',
    "  return run('five')",
    '}',
  ]

  // Act
  const masked = maskSecretSourceValues(source, 'src/config.ts')

  // Assert: a text the code gives to a name on the next lines is hidden too, and a user and an argument of a call are none.
  assert.deepEqual(masked, [
    'export const apiKey =',
    '  [masked] +',
    '  [masked]',
    'const credentials = {',
    "  user: 'hunter4',",
    '}',
    'const pem = `[masked]',
    '',
    '`',
    "const rows = 'five'",
    'const readToken = () => {',
    "  return run('five')",
    '}',
  ])
})

// Bug: a whole component was hidden because its name ends in "Token".
test('the body of a component that memo or forwardRef of React wraps is read line by line', () => {
  // Arrange
  const written = [
    [
      "import { memo, useState } from 'react'",
      'const ExtensionToken: React.FC = memo(() => {',
    ],
    ["import React from 'react'", 'export const ApiToken = React.memo(() => {'],
    ['import * as R from "react"', 'const ApiToken = R.memo<Props>(() => {'],
    [
      'import React, {',
      '  forwardRef,',
      '  memo,',
      "} from 'react'",
      'const ApiToken = memo(forwardRef<Input, Props>((props, ref) => {',
    ],
  ].map((head) => [
    ...head,
    "  const [name, setName] = useState('')",
    "  const token = 'hunter2'",
    '  return <p title="x">{name}</p>',
    head.length > 2 ? '}))' : '})',
  ])

  // Act
  const masked = written.map((lines) =>
    maskSecretSourceValues(lines, 'src/token.tsx'),
  )

  // Assert
  assert.deepEqual(
    masked,
    written.map((lines) => lines.with(-3, '  const token = [masked]')),
  )
})

// Bug: a local `memo` that calls its function gave the password away, and so did a constant that is no component.
test('a password that a function returns is hidden, whether the function has its name or only makes its value', () => {
  // Arrange
  const written: [path: string, ...lines: string[]][] = [
    ['a.ts', 'function getPassword() {', "  return 'hunter'", '}'],
    ['a.ts', 'function getPassword() {', "  if (a) return 'hunter'", '}'],
    ['a.ts', 'const password = (() => {', "  return 'hunter'", '})()'],
    ['a.ts', 'const password = memo(() => {', "  return 'hunter'", '})'],
    ['a.ts', 'const apiKey = useMemo(() => {', "  return 'hunter'", '}, [])'],
    ['a.ts', "const apiKey = useMemo(() => 'hunter', [])"],
    ['a.ts', 'class A {', "  get apiKey() { return 'hunter' }", '}'],
    ['a.py', 'def api_key(self) -> str:', '    return "hunter"'],
    ['a.go', 'func apiKey() string {', 'return "hunter"', '}'],
    ['a.rs', "fn api_key() -> &'static str {", '    "hunter"', '}'],
    ['a.swift', 'var apiKey: String { "hunter" }'],
    ['a.kt', 'fun apiKey(): String = "hunter"'],
    ['a.rb', 'def api_key', "  'hunter'", 'end'],
    ['a.php', '<?php', "function getPassword() { return 'hunter'; }"],
  ]

  // Act
  const shown = written.filter(([path, ...lines]) =>
    maskSecretSourceValues(lines, path).join('\n').includes('hunter'),
  )

  // Assert
  assert.deepEqual(shown, [])
})

// Value: protects=what a name says in one language is not taken for another; fails_when=a name judged once is remembered without its language; no_claim=which names are secret
test('the key of a PHP application is hidden and an app key of another language is shown, whichever is read first', () => {
  // Arrange
  const paths = ['a.ts', 'a.php', 'a.ts', 'a.php']

  // Act
  const masked = paths.map((path) =>
    maskSecretSourceValues(["$appKey = 'plum';"], path),
  )

  // Assert
  assert.deepEqual(masked, [
    ["$appKey = 'plum';"],
    ['$appKey = [masked];'],
    ["$appKey = 'plum';"],
    ['$appKey = [masked];'],
  ])
})

// Bug: a file built to be slow (one long line of names, quotes or blanks) stopped the editor's extension host.
for (const path of ['src/a.ts', 'run.sh', 'a.json', 'a.md', 'a.ini'])
  test(`a megabyte in one line of ${path} is masked at once, whatever it repeats`, () => {
    // Arrange
    const name = 'token'
    const blanks = ' '.repeat(1_000_000)
    const lines = [
      name.repeat(200_000),
      `${name} = `.repeat(120_000),
      `${name}${blanks}`,
      `${name} = ${"'".repeat(1_000_001)}`,
      `${name} = ${'('.repeat(1_000_000)}`,
      `${name} = ${'1'.repeat(1_000_000)}x`,
      `${name} = ${'1_'.repeat(500_000)}n`,
      keyLine('BEGIN').repeat(40_000),
      `${name}:1,`.repeat(120_000),
      `${name},`.repeat(160_000),
      `${name} = {`.repeat(110_000),
      `${name} = () => {`.repeat(66_000),
      `${name} = (]`.repeat(100_000),
      `"${name}=\${a}" `.repeat(80_000),
      `${name}, a${blanks}`,
      `<a>${name}: `.repeat(100_000),
      `/**/ ${name} = `.repeat(80_000),
      `[${name}] = `.repeat(80_000),
      `[${name} = `.repeat(80_000),
      `(${name}): `.repeat(80_000),
      `{ ${name} `.repeat(90_000),
      `for ${name} in `.repeat(60_000),
      `${name} == `.repeat(100_000),
      `${name} = function () `.repeat(40_000),
      `import { memo } from 'react'; ${'const ApiToken = memo('.repeat(40_000)}`,
      `${name}.`.repeat(160_000),
      `obj${'.key'.repeat(250_000)} ${name}`,
      `${name}: \`\${`.repeat(90_000),
      `${name}=$(`.repeat(120_000),
      `${name}=<a`.repeat(120_000),
      `$\{${name}:-`.repeat(100_000),
      `${name}=${'{'.repeat(900_000)}`,
      `${name}: "${'word '.repeat(200_000)}"`,
      `${name}: "${'{a'.repeat(400_000)}"`,
    ]

    // Act: the time of this process alone, so a busy machine changes little.
    const before = process.cpuUsage()
    const counts = lines.map(
      (line) => maskSecretSourceValues([line], path).length,
    )
    const { user, system } = process.cpuUsage(before)

    // Assert
    assert.deepEqual(new Set(counts), new Set([1]))
    const usedMs = Math.round((user + system) / 1_000)
    // gstack-timing-ok: the bound is the contract; time that grows with the square of the line takes minutes here, and this takes a few seconds for all of them
    assert.ok(usedMs < 40_000, `masking took ${usedMs} ms`)
  })
