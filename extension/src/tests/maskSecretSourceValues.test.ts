import assert from 'node:assert/strict'
import { test } from 'node:test'

import { maskSecretSourceValues } from '../utils/maskSecretSourceValues'

import { SECRET_LINE_PATHS, writeSecretLines } from './utils/writeSecretLines'
import { writeSecretProgram } from './utils/writeSecretProgram'

/** The first or last line of a private key, put together here so that this file holds none. @example keyLine('BEGIN') */
const keyLine = (edge: 'BEGIN' | 'END'): string =>
  ['-----', edge, ' PRIVATE', ' KEY', '-----'].join('')

// Bug: a constant named for a secret reached the editor model with its value, because a question sends the lines around it; and a list of the forms a value can have was never complete: `password={ "demo" }` and conditions went out.
test('on a line that names a secret every literal is masked, in every language and form, and its name stays', () => {
  // Arrange
  const written: [string, string, string][] = [
    ['a.ts', `const API_KEY = 'hunter2'`, `const API_KEY = [masked]`],
    [
      'a.ts',
      `export const dbPassword: string = "hunter2" // local`,
      `export const dbPassword: [masked] // local`,
    ],
    [
      'a.ts',
      `connect({ apiKey: 'hunter2', region: 'eu' })`,
      `connect({ apiKey: [masked], region: [masked] })`,
    ],
    ['a.ts', `this.token = \`hunter2\``, `this.token = [masked]`],
    ['a.ts', `token ??= 'hunter2'`, `token ??= [masked]`],
    ['a.ts', `token += 'hunter2'`, `token += [masked]`],
    [
      'a.ts',
      `headers['x-api-key'] = 'hunter2'`,
      `headers['x-api-key'] = [masked]`,
    ],
    [
      'a.ts',
      `const secret = process.env.SECRET ?? 'hunter2'`,
      `const secret = [masked]`,
    ],
    [
      'a.ts',
      `const token = test ? 'hunter2' : other('hunter3', 4)`,
      `const token = [masked]`,
    ],
    [
      'a.ts',
      `const credentials: Record<string, string> = { user: 'hunter2' }`,
      `const credentials: [masked]`,
    ],
    [
      'a.ts',
      `const token = Buffer.from([104, 117, 110])`,
      `const token = [masked]`,
    ],
    ['a.ts', `const password = 123456`, `const password = [masked]`],
    ['a.ts', `const password = /hunter2/`, `const password = [masked]`],
    ['a.ts', `const getToken = () => 'hunter2'`, `const getToken = [masked]`],
    [
      'a.ts',
      `const [user, token] = ['admin', 'hunter2']`,
      `const [user, token] = [masked]`,
    ],
    [
      'a.ts',
      `const [token, user] = ['hunter2', 'admin']`,
      `const [token, user] = [masked]`,
    ],
    [
      'a.tsx',
      `<Login password="hunter2" title="Sign in" />`,
      `<Login password=[masked] title=[masked] />`,
    ],
    [
      'a.tsx',
      `<Login password={ "hunter2" } title="Sign in" />`,
      `<Login password=[masked] title=[masked] />`,
    ],
    [
      'a.tsx',
      `<Login password={test ? "hunter2" : "hunter3"} title="Sign in" />`,
      `<Login password=[masked] title=[masked] />`,
    ],
    [
      'a.tsx',
      `<Login credentials={{ user: 'admin', pin: 'hunter2' }} />`,
      `<Login credentials=[masked] />`,
    ],
    ['a.tsx', `<p>Password: hunter2</p>`, `<p>Password: [masked]</p>`],
    [
      'a.vue',
      `<Login :password="'hunter2'" />`,
      `<Login :password=[masked] />`,
    ],
    ['a.vue', `<p>Password: hunter2</p>`, `<p>Password: [masked]</p>`],
    [
      'a.html',
      `<div data-token="hunter2" class="a"></div>`,
      `<div data-token=[masked]`,
    ],
    ['a.json', `  "apiKey": "hunter2",`, `  "apiKey": [masked]`],
    [
      'a.json',
      `{ "credentials": { "user": "admin", "pin": 7 }, "port": 1 }`,
      `{ "credentials": [masked]`,
    ],
    ['a.toml', `api_key = "hunter2"`, `api_key = [masked]`],
    ['a.css', `:root { --token: hunter2; }`, `:root { --token: [masked]; }`],
    [
      'a.swift',
      `  static let apiKey: String = "hunter2"`,
      `  static let apiKey: [masked]`,
    ],
    [
      'a.rs',
      `pub const API_KEY: &'static str = "hunter2";`,
      `pub const API_KEY: [masked];`,
    ],
    ['a.rs', `let token = r#"{"value":"hunter2"}"#;`, `let token = [masked];`],
    ['a.go', `apiKey := "hunter2"`, `apiKey := [masked]`],
    ['a.go', `user, token := "admin", "hunter2"`, `user, token := [masked]`],
    ['a.py', `TOKEN = "hunter2" if DEBUG else "hunter3"`, `TOKEN = [masked]`],
    [
      'a.py',
      `client(api_key="hunter2", model="large")`,
      `client(api_key=[masked], model=[masked])`,
    ],
    [
      'a.py',
      `if debug: config = {"password": "hunter2"}`,
      `if debug: config = {"password": [masked]}`,
    ],
    ['a.rb', `password = hunter2`, `password = [masked]`],
    [
      'scripts/run.sh',
      `export API_KEY=hunter2 NODE_ENV=test`,
      `export API_KEY=[masked]`,
    ],
    [
      'scripts/run.sh',
      `API_KEY=$(printf '%s' hunter2) node a.js`,
      `API_KEY=[masked]`,
    ],
    ['scripts/run.sh', `echo "\${API_KEY:-hunter2}"`, `echo [masked]`],
    ['scripts/run', `DB_PASSWORD="hunter2"`, `DB_PASSWORD=[masked]`],
    ['README.md', `AUTH_SECRET=my hunter2`, `AUTH_SECRET=[masked]`],
    ['README.md', `  password: hunter2 # local`, `  password: [masked]`],
    ['README.md', `- Password: \`hunter2\``, `- Password: [masked]`],
    ['README.md', `Set \`API_KEY=hunter2\` in the shell.`, 'Set [masked]'],
    ['a.ts', `run('API_KEY=hunter2 node')`, `run([masked])`],
    [
      'a.ts',
      `const body = '{"apiKey":"hunter2","region":"eu"}'`,
      `const body = [masked]`,
    ],
    ['a.ts', `// the password: hunter2 on it`, `// the password: [masked]`],
    ['a.ts', `/* password: 'hunter2' */ run()`, `/* password: [masked] run()`],
  ]

  // Act
  const masked = written.map(([path, line]) =>
    maskSecretSourceValues([line], path).join('\n'),
  )

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Bug: only the first line of a value was hidden, so a long key or the fields of a credentials object still left the machine.
test('a secret value that runs over several lines is masked to its end, and every line keeps its number', () => {
  // Arrange
  const source = [
    'export const apiKey =',
    "  'hunter2' +",
    "  'hunter3'",
    'const password = isTest',
    "  ? 'hunter2'",
    "  : 'hunter3'",
    'const credentials = {',
    "  user: 'hunter4',",
    "  nested: ['hunter5'],",
    '}',
    'const token = `hunter6',
    'hunter7`',
    'const secret = read()',
    "||'hunter2'",
    `const pem = \`${keyLine('BEGIN')}`,
    'hunter8',
    `${keyLine('END')}\``,
    "const rows = 'five'",
  ]

  // Act
  const masked = maskSecretSourceValues(source, 'src/config.ts')

  // Assert
  assert.deepEqual(masked, [
    'export const apiKey =',
    '  [masked]',
    '',
    'const password = [masked]',
    '',
    '',
    'const credentials = [masked]',
    '',
    '',
    '',
    'const token = [masked]',
    '',
    'const secret = [masked]',
    '',
    'const pem = `[masked]',
    '',
    '`',
    "const rows = 'five'",
  ])
})

// Bug: a bracket that never closes made the reader stop, and the rest of the value went out.
test('a value that cannot be read to its end is masked with everything after it', () => {
  // Act
  const masked = maskSecretSourceValues(
    ["const token = decode(['hunter2'", "const other = 'hunter3'"],
    'src/a.ts',
  )

  // Assert
  assert.deepEqual(masked, ['const token = [masked]', ''])
})

// Bug: masking by name alone would hide the code a learner asks about, such as how a session is made.
test('code whose structure shows that it holds no value stays readable: names, calls, types, the body of a function, comparisons with a name and labels', () => {
  // Arrange
  const source = [
    'export const getToken = async (id: string): Promise<string> => {',
    "  return read('cookie-name')",
    '}',
    'const makeToken = function* (size: number) {',
    '  yield size',
    '}',
    'function createSession(token: string, user: User) {',
    "  return sign('session', user)",
    '}',
    'if (token === closing) return',
    'const token = await getToken()',
    'const { token: ownToken, user } = await useSession()',
    'const [session, setSession] = useState<Session | null>(null)',
    'session: { user, expires: other.date },',
    "case 'password':",
    "  return 'Password'",
    "const tokenCount = 'five'",
    'let tokens: string[] = []',
    "let password = ''",
    'type Session = { id: string }',
    'const line = sid + other',
    'export const rows = `five`',
  ]

  // Act
  const masked = maskSecretSourceValues(source, 'src/auth.tsx')

  // Assert
  assert.deepEqual(masked, source)
})

// Bug: the password of `let (user, token) = …` went out.
test('a value given to several names at once is masked, wherever the secret stands among them', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    [
      'a.swift',
      `let (user, token) = ("admin", "hunter2")`,
      `let (user, token) = [masked]`,
    ],
    [
      'a.rs',
      `let (token, user) = ("hunter2", "admin");`,
      `let (token, user) = [masked];`,
    ],
    ['a.py', `(user, token) = "admin", "hunter2"`, `(user, token) = [masked]`],
    ['a.py', `token, user = "hunter2", "admin"`, `token, user = [masked]`],
    [
      'a.go',
      `func f() { token, user := "hunter2", "admin" }`,
      `func f() { token, user := [masked] }`,
    ],
    [
      'a.ts',
      `const [token, retries = 3] = ['hunter2', 4]`,
      `const [token, retries = [masked]] = [masked]`,
    ],
    [
      'a.ts',
      `function send(token, retries = 3, password = 'hunter2', backoff = 200) {}`,
      `function send(token, retries = [masked], password = [masked], backoff = [masked]) {}`,
    ],
    [
      'a.ts',
      `const send = ({ user, token = 'hunter2', retries = 3 }) => {}`,
      `const send = ({ user, token = [masked], retries = [masked] }) => {}`,
    ],
    [
      'a.ts',
      `const send = ({ token, retries = 3, backoff = 200 }) => {}`,
      `const send = ({ token, retries = [masked], backoff = [masked] }) => {}`,
    ],
    [
      'a.ts',
      `function read(token): string { return 'a' }`,
      `function read(token): string { return [masked] }`,
    ],
    ['a.py', `connect(token, retries=3)`, `connect(token, retries=[masked])`],
  ]

  // Act
  const masked = written.map(
    ([path, line]) => maskSecretSourceValues([line], path)[0],
  )

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Bug: a value went out whenever something else than the sign right behind the name gave it: the sign behind a list, a loop, the head of a function, a comparison; and the value of one name made the search pass over the default of the next.
test('a secret is masked in every way code gives it to its name', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    [
      'a.ts',
      `const { token, password = 'hunter2' } = props`,
      `const { token, password = [masked] } = props`,
    ],
    [
      'a.ts',
      `const { auth: [user, token] } = { auth: ['admin', 'hunter2'] }`,
      `const { auth: [user, token] } = [masked]`,
    ],
    [
      'a.ts',
      `const [token = '', user] = ['hunter2', 'admin']`,
      `const [token = '', user] = [masked]`,
    ],
    [
      'a.ts',
      `const { token } = decode('hunter2')`,
      `const { token } = [masked]`,
    ],
    [
      'a.swift',
      `let (user, token): (String, String) = ("admin", "hunter2")`,
      `let (user, token): (String, String) = [masked]`,
    ],
    [
      'a.ts',
      `for (const [user, token] of [['admin', 'hunter2']]) send('a')`,
      `for (const [user, token] of [masked]) send([masked])`,
    ],
    [
      'a.py',
      `for user, token in [("admin", "hunter2")]: send("a")`,
      `for user, token in [masked]: send([masked])`,
    ],
    [
      'a.swift',
      `for token in ["hunter2"] { send("a") }`,
      `for token in [masked] { send([masked]) }`,
    ],
    [
      'a.swift',
      `for token in tokens { send("a") }`,
      `for token in tokens { send([masked]) }`,
    ],
    [
      'a.swift',
      `tokens.map { token in send("a") }`,
      `tokens.map { token in send([masked]) }`,
    ],
    [
      'a.ts',
      `const token = test ? 'hunter2' : () => { return 1 }`,
      `const token = [masked] { return [masked] }`,
    ],
    [
      'a.ts',
      `const getToken = (seed = 'hunter2') => { return 1 }`,
      `const getToken = [masked] { return [masked] }`,
    ],
    [
      'a.ts',
      `const token = function () {} || { a: 'hunter2' }`,
      `const token = [masked]`,
    ],
    [
      'a.ts',
      `if (password === 'hunter2' && retries < 3) send('a')`,
      `if (password === [masked] && retries < [masked]) send([masked])`,
    ],
    [
      'a.ts',
      `if (typeof user.token === 'string' && token !== undefined) send('a')`,
      `if (typeof user.token === [masked] && token !== undefined) send([masked])`,
    ],
  ]

  // Act
  const masked = written.map(
    ([path, line]) => maskSecretSourceValues([line], path)[0],
  )

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Bug: each round of review found another nesting of patterns, lists and parameters whose value went out.
test('no nesting of patterns, tuples, parameters and objects lets a value of a secret name out, and a statement without such a name stays as it is', () => {
  // Arrange: programs written from a seed, so a failure names one that can be written again.
  const programs = Array.from({ length: 4_000 }, (_, seed) =>
    writeSecretProgram(seed),
  )

  // Act
  const masked = programs.map(({ lines }) =>
    maskSecretSourceValues(lines, 'src/a.ts').join('\n'),
  )

  // Assert
  const failures = programs.flatMap(
    ({ lines, secretValues, plainLines }, seed) => {
      const text = masked[seed]!
      const out = secretValues.filter((value) => text.includes(value))
      const lost = plainLines.filter((line) => !text.split('\n').includes(line))
      return out.length || lost.length
        ? [{ seed, out, lost, source: lines.join('\n'), text }]
        : []
    },
  )
  assert.deepEqual(failures.slice(0, 3), [])
  // The programs hold what they are for.
  assert.ok(
    programs.flatMap(({ secretValues }) => secretValues).length > 10_000,
  )
  assert.ok(programs.flatMap(({ plainLines }) => plainLines).length > 1_000)
})

// Bug: a last review found five more ways to write a secret that went out: an assignment without blanks, a comment before the sign, a comparison behind brackets, a key with a dot, and what a shell escapes.
test('the value goes with its line however it is written, and the name in quotes stays', () => {
  // Arrange
  const written: [path: string, line: string, masked: string][] = [
    [
      'a.js',
      `const password=await lookup("hunter2")`,
      `const password=await lookup([masked])`,
    ],
    [
      'a.ts',
      `const apiKey /* deprecated */ = "hunter2"`,
      `const apiKey /* deprecated */ = [masked]`,
    ],
    [
      'a.ts',
      `if (params['password'] === 'hunter2') return`,
      `if (params['password'] === [masked]) return`,
    ],
    ['a.json', `{"api.key":"hunter2","port":1}`, `{"api.key":[masked]`],
    ['a.json', `{"signing.key":"hunter2"}`, `{"signing.key":[masked]`],
    ['run.sh', String.raw`export TOKEN=hunter\ 2`, `export TOKEN=[masked]`],
    ['run.sh', `export TOKEN='$hunter2'`, `export TOKEN=[masked]`],
    ['a.ts', `login('hunter2', token, 5)`, `login([masked], token, [masked])`],
    ['a.ts', `run('five') // the token`, `run([masked]) // the token`],
    ['Dockerfile', `ENV TOKEN hunter2`, `ENV TOKEN [masked]`],
    [
      'a.html',
      `<input type="password" value="hunter2">`,
      `<input type="password" value=[masked]>`,
    ],
    [
      'a.md',
      'Set `API_KEY` to `hunter2` for 15 minutes.',
      'Set `API_KEY` to [masked] for [masked] minutes.',
    ],
  ]

  // Act
  const masked = written.map(
    ([path, line]) => maskSecretSourceValues([line], path)[0],
  )

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Bug: hiding whole functions and test files because their first line names a secret would leave nothing to explain.
test('the lines of a block are judged by themselves, and a list, an object or an argument that begins on the line of a secret goes with it', () => {
  // Arrange
  const written: [path: string, source: string, masked: string][] = [
    [
      'a.ts',
      `if (token) {\n  run('five')\n}`,
      `if (token) {\n  run('five')\n}`,
    ],
    [
      'a.ts',
      `async getToken(id: string): Promise<string> {\n  return run('five')\n}`,
      `async getToken(id: string): Promise<string> {\n  return run('five')\n}`,
    ],
    [
      'a.ts',
      `describe('token', () => {\n  run('five')\n}, 5)`,
      `describe('token', () => {\n  run('five')\n}, [masked])`,
    ],
    [
      'a.ts',
      `save(token, {\n  user: 'hunter2',\n}, [\n  5,\n])\nrun('five')`,
      `save(token, {\n  user: [masked],\n}, [\n  [masked],\n])\nrun('five')`,
    ],
    [
      'a.go',
      `save(token, []string{\n\t"hunter2",\n})\nrun("five")`,
      `save(token, []string{\n\t[masked],\n})\nrun("five")`,
    ],
    [
      'a.rs',
      `let login = Token {\n    value: "hunter2",\n};\nrun("five")`,
      `let login = Token {\n    value: [masked],\n};\nrun("five")`,
    ],
    [
      'run.sh',
      `save_token() {\n  run five\n}`,
      `save_token() {\n  run five\n}`,
    ],
    [
      'a.md',
      '```ts\nconst token = [\n  5,\n]\nrun("five")\n```',
      '```ts\nconst token = [masked]\n\n\nrun("five")\n```',
    ],
    // A quote inside a command does not end the text around the command.
    [
      'run.sh',
      `quote() {\n  print "$(sed "s/'/''/g")"\n}\nlogin "$DB_PASSWORD"\nrun five\n# don't`,
      `quote() {\n  print "$(sed "s/'/''/g")"\n}\nlogin "$DB_PASSWORD"\nrun five\n# don't`,
    ],
    // A value on another line than its name can still be sent.
    [
      'a.ts',
      `switch (token) {\n  case 'five':\n}`,
      `switch (token) {\n  case 'five':\n}`,
    ],
  ]

  // Act
  const masked = written.map(([path, source]) =>
    maskSecretSourceValues(source.split('\n'), path).join('\n'),
  )

  // Assert
  assert.deepEqual(
    masked,
    written.map(([, , expected]) => expected),
  )
})

// Bug: each round of review found another syntax that let a value out.
for (const path of SECRET_LINE_PATHS)
  test(`no value on a line that names a secret survives in ${path}, nor one that begins there and goes on, and other statements stay`, () => {
    // Arrange: sources written from a seed, so a failure names one that can be written again.
    const sources = Array.from({ length: 1_500 }, (_, seed) =>
      writeSecretLines(path, seed),
    )

    // Act
    const masked = sources.map(({ lines }) =>
      maskSecretSourceValues(lines, path),
    )

    // Assert
    const failures = sources.flatMap(
      ({ lines, secretValues, plainLines }, seed) => {
        const text = masked[seed]!.join('\n')
        const out = secretValues.filter((value) => text.includes(value))
        const lost = plainLines.filter((line) => !masked[seed]!.includes(line))
        return out.length || lost.length
          ? [{ seed, out, lost, source: lines.join('\n'), text }]
          : []
      },
    )
    assert.deepEqual(failures.slice(0, 2), [])
    // The sources hold what they are for.
    const count = sources.flatMap(({ secretValues }) => secretValues).length
    assert.ok(count > 4_000, `${count} values`)
  })

// Bug: a key of a known shape under a harmless name left the machine with the excerpt that held it.
test('a key of a known shape is masked under any name, in code and in a comment', () => {
  // Arrange
  const key = ['ghp', 'a'.repeat(24)].join('_')

  // Act
  const masked = maskSecretSourceValues(
    [`const value = '${key}'`, `// ${key}`],
    'src/a.ts',
  )

  // Assert
  assert.deepEqual(masked, ["const value = '[masked]'", '// [masked]'])
})

// Bug: a file built to be slow (one long line of names, quotes or blanks) stopped the editor's extension host.
test('a source of a megabyte in one line is masked at once, whatever it repeats', () => {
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
    `${name}.`.repeat(160_000),
  ]

  // Act: as code, as commands, as settings and as a document; the time of this process alone, so a busy machine changes little.
  const before = process.cpuUsage()
  const counts = ['src/a.ts', 'run.sh', 'a.json', 'a.md'].flatMap((path) =>
    lines.map((line) => maskSecretSourceValues([line], path).length),
  )
  const { user, system } = process.cpuUsage(before)

  // Assert
  assert.deepEqual(new Set(counts), new Set([1]))
  const usedMs = Math.round((user + system) / 1_000)
  // gstack-timing-ok: the bound is the contract; time that grows with the square of the line takes minutes here, and this takes a few seconds for all of them
  assert.ok(usedMs < 40_000, `masking took ${usedMs} ms`)
})
