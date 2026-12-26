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

// Bug: a constant named for a secret reached the editor's model with its value, and each reading of the literals let another form out.
test('a line of code that names a secret is masked from its first quote mark or digit on, wherever the name stands', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    ['a.ts', `const API_KEY = 'hunter2'`, `const API_KEY = [masked]`],
    ['a.ts', `run('hunter2', token) // five`, `run([masked]`],
    ['a.ts', `this.token = \`hunter\``, `this.token = [masked]`],
    ['a.ts', `const password = 123456`, `const password = [masked]`],
    ['a.ts', `headers['x-api-key'] = read()`, `headers[[masked]`],
    ['a.tsx', `<Login password="hunter2" wide />`, `<Login password=[masked]`],
    ['a.vue', `<Login :password="'hunter'" />`, `<Login :password=[masked]`],
    ['a.py', `client(api_key="hunter2", size=5)`, `client(api_key=[masked]`],
    ['a.rs', `let token = r#"hunter"#;`, `let token = r#[masked]`],
    ['a.go', `apiKey := "hunter2"`, `apiKey := [masked]`],
    ['a.swift', `let sessionId = "hunter2"`, `let sessionId = [masked]`],
    ['a.rb', `password = 'hunter2'`, `password = [masked]`],
    // The first digit counts, also in a name.
    ['a.ts', `const hash = sha256(token)`, `const hash = sha[masked]`],
  ]

  // Act
  const masked = written.map(([path, line]) => maskedLine(path, line))

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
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
test('in settings, scripts, comments and documents everything behind the name of a secret is masked', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    ['a.json', `  "apiKey": "hunter2",`, `  "apiKey[masked]`],
    ['a.json', `  "user": "a", "token": "b",`, `  [masked]`],
    ['a.toml', `api_key = "hunter2"`, `api_key [masked]`],
    ['a.yaml', `password: hunter`, `password[masked]`],
    ['a.json', `  "7 api key": 5,`, `  "[masked]`],
    ['a.css', `:root { --token: hunter; }`, `:root { --token[masked]`],
    ['run.sh', `export DB_PASSWORD=then`, `export DB_PASSWORD[masked]`],
    ['run.sh', `TOKEN=]};`, `TOKEN[masked]`],
    ['run.sh', `login "hunter" "$TOKEN"`, `login [masked]`],
    ['scripts/dw', `login --token hunter`, `login --token [masked]`],
    ['a.md', `The password is hunter.`, `The password [masked]`],
    ['a.md', '- a `token` that ends', '- a `token[masked]'],
    ['a.html', `<p>Password: hunter</p>`, `<p>Password[masked]`],
    // A file nobody knows is no code.
    ['a.unknown', `password hunter`, `password [masked]`],
    ['a.ts', `// the password is hunter`, `// the password [masked]`],
    ['a.ts', ` * @param token - hunter`, ` * @param token [masked]`],
    ['a.ts', `login(token) // hunter`, `login(token) [masked]`],
    ['a.vue', `<!-- the password is hunter -->`, `<!-- the password [masked]`],
    ['a.py', `login(token) # hunter`, `login(token) [masked]`],
    ['a.py', `#password: hunter`, `#password[masked]`],
    // `#` begins no comment here.
    ['a.ts', `this.#token = read()`, `this.#token = read()`],
    // Nothing stands behind the name.
    ['a.md', `Paste the token`, `Paste the token`],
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
for (const path of [
  'src/a.ts',
  'src/a.tsx',
  'src/a.py',
  'src/a.go',
  'src/a.rs',
  'src/a.swift',
  'src/a.vue',
  'scripts/run.sh',
  'a.json',
  'a.yaml',
  'a.toml',
  'a.md',
])
  test(`of a random line of ${path} that names a secret nothing survives behind the first quote mark or digit`, () => {
    // Arrange
    const random = seededRandom(1)
    const signs = [...`abcxyz "'\`\\/#*$(){}[]<>=:;,.!?&|+-_@~%0123456789`]
    const names = ['token', 'API_KEY', 'user.password', 'sessionId', 'api key']
    const someSigns = (): string =>
      Array.from(
        { length: Math.floor(random() * 12) },
        () => signs[Math.floor(random() * signs.length)],
      ).join('')
    const written = Array.from({ length: 20_000 }, () => {
      const name = names[Math.floor(random() * names.length)]!
      return { name, line: `${someSigns()} ${name} ${someSigns()}` }
    })
    const isCode = /^src\//.test(path)

    // Act
    const kept = written.map(({ name, line }) => {
      const masked = maskedLine(path, line)
      const [before] = masked.split('[masked]')
      return { name, line, masked, before: before! }
    })

    // Assert: what is left is the beginning of the line, up to the first quote mark or digit, and outside code up to the name.
    const wrong = kept.filter(
      ({ name, line, masked, before }) =>
        !line.startsWith(before) ||
        (masked !== line && masked !== `${before}[masked]`) ||
        // Outside code the quote mark right before the name stays: `"token": …`.
        /["'`\d]/.test(
          isCode ? before : before.replace(/["'`](?=[\w$ .:/-]*$)/, ''),
        ) ||
        (!isCode && before.trimEnd().length > line.indexOf(name) + name.length),
    )
    assert.deepEqual(wrong.slice(0, 3), [])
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

  // Assert: values the code gives to a name on the next lines are hidden too, and the body of a function is no value.
  assert.deepEqual(masked, [
    'export const apiKey =',
    '  [masked]',
    '',
    'const credentials = [masked]',
    '',
    '',
    'const pem = `[masked]',
    '',
    '`',
    "const rows = 'five'",
    'const readToken = () => {',
    "  return run('five')",
    '}',
  ])
})

// Bug: a whole component was hidden because its name ends in "Token" (`ExtensionToken` of laststance/nsx, 200 lines).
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
test('what any other call around a function answers stays hidden, also when it is named memo', () => {
  // Arrange
  const react = "import { memo } from 'react'"
  const secret = ["  return 'hunter2'", '})']
  const written = [
    // No component's name.
    [react, 'const password = memo(() => {', ...secret],
    [react, 'const API_TOKEN = memo(() => {', ...secret],
    [react, 'config.ApiToken = memo(() => {', ...secret],
    // Not the memo of React, or not that alone.
    ['const ApiToken = memo(() => {', ...secret],
    [
      "import { memo } from './memo'",
      'const ApiToken = memo(() => {',
      ...secret,
    ],
    [
      "import { useMemo as memo } from 'react'",
      'const ApiToken = memo(() => {',
      ...secret,
    ],
    [`// ${react}`, 'const ApiToken = memo(() => {', ...secret],
    [
      react,
      'const memo = (make) => make()',
      'const ApiToken = memo(() => {',
      ...secret,
    ],
    [
      react,
      'function run({ memo }) {',
      'const ApiToken = memo(() => {',
      ...secret,
      '}',
    ],
    [
      "import React from 'react'",
      'React.memo = (make) => make()',
      'const ApiToken = React.memo(() => {',
      ...secret,
    ],
    // A comment between two words changes nothing: a local declaration, and the call of another object.
    [
      react,
      'function run() {',
      '  function /* local */ memo(make) { return make() }',
      'const ApiToken = memo(() => {',
      ...secret,
      '}',
    ],
    [
      react,
      'const Row = memo(() => null)',
      'const ApiToken = tools. /* own */ memo(() => {',
      ...secret,
    ],
    // Other calls, and a value beside the function.
    [
      "import { useMemo } from 'react'",
      'const ApiToken = useMemo(() => {',
      ...secret,
    ],
    [
      "import { useCallback } from 'react'",
      'const ApiToken = useCallback(() => {',
      ...secret,
    ],
    [
      react,
      'const ApiToken = decode(memo(() => {',
      "  return 'hunter2'",
      '}))',
    ],
    [react, 'const ApiToken = memo(() => {', '  run()', "}, 'hunter2')"],
    ['const password = (() => {', "  return 'hunter2'", '})()'],
  ]

  // Act
  const shown = written.filter((lines) =>
    maskSecretSourceValues(lines, 'src/token.tsx')
      .join('\n')
      .includes('hunter2'),
  )

  // Assert
  assert.deepEqual(shown, [])
})

// Bug: a file built to be slow (one long line of names, quotes or blanks) stopped the editor's extension host.
for (const path of ['src/a.ts', 'run.sh', 'a.json', 'a.md'])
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
