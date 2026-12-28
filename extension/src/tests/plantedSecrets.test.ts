import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import { maskSecretSourceValues } from '../utils/maskSecretSourceValues'

/** A text that looks drawn at random, made when the test runs, so no scan takes this file for one that holds a key. @example randomText('a', 16) */
const randomText = (seed: string, length: number): string =>
  createHash('sha256')
    .update(seed)
    .digest('base64')
    .replace(/[+/=]/g, 'x')
    .slice(0, length)
/** Random texts as keys are written: short, long, and in hexadecimal digits. */
const RANDOM_VALUES = [
  randomText('a', 16),
  randomText('b', 24),
  randomText('c', 40),
  createHash('md5').update('d').digest('hex'),
]
/** What people write as a password by hand: a word, words, a word with a digit. */
const WRITTEN_VALUES = ['orchardlane', 'plum-orchard', 'plum2']

/** A line, or several, of a file; `§` is where the secret stands. */
type Planted = readonly [path: string, code: string]

/** The planted lines that still show one of the values, or have another number of lines than before. */
const shownIn = (
  planted: readonly Planted[],
  values: readonly string[],
): string[] =>
  planted.flatMap(([path, code]) =>
    values.flatMap((value) => {
      const lines = code.replaceAll('§', value).split('\n')
      const masked = maskSecretSourceValues(lines, path)
      const isHidden =
        masked.length === lines.length && !masked.join('\n').includes(value)
      return isHidden ? [] : [`${path}: ${masked.join('⏎')}`]
    }),
  )

/** Every way below, by the language it is written in. The name of the secret gives the value, so also a plain word is hidden. */
const GIVEN: Readonly<Record<string, readonly Planted[]>> = {
  'TypeScript and JavaScript': [
    ['a.ts', "const password = '§'"],
    ['a.ts', 'export const API_KEY = "§";'],
    ['a.ts', 'const dbPassword: string = `§`'],
    ['a.ts', "let token = '§', user = 'ann'"],
    ['a.ts', "const config = { user: 'ann', password: '§', port: 1 }"],
    ['a.ts', "const config = {\n  'api-key': '§',\n}"],
    ['a.ts', "this.apiKey = '§'"],
    ['a.ts', "settings.auth.password = '§'"],
    ['a.ts', "password.value = '§'"],
    ['a.ts', "const token = process.env.API_TOKEN ?? '§'"],
    ['a.ts', "const token = process.env.API_TOKEN || '§'"],
    ['a.ts', "connect(process.env.DB_PASSWORD ?? '§')"],
    ['a.ts', "const { password = '§' } = options"],
    ['a.ts', "function login(user, password = '§') {}"],
    ['a.ts', "function login({ user, token = '§' }: Options) {}"],
    ['a.ts', "if (password === '§') open()"],
    ['a.ts', "if ('§' === password) open()"],
    ['a.ts', "return secret !== '§'"],
    ['a.ts', "headers['x-api-key'] = '§'"],
    ['a.ts', "headers.set('x-api-key', '§')"],
    ['a.ts', "const headers = { 'X-Api-Key': '§' }"],
    ['a.ts', "const headers = { Authorization: '§' }"],
    ['a.ts', "const password = isOld ? '§' : read()"],
    ['a.ts', "const password = isOld ? read() : '§'"],
    ['a.ts', "const password =\n  '§'"],
    ['a.ts', "const passwords = ['§', 'ann']"],
    ['a.ts', "const [user, password] = ['ann', '§']"],
    ['a.ts', "const apiKeys = { maps: '§' }"],
    ['a.ts', "process.env.API_KEY = '§'"],
    ['a.ts', "vi.stubEnv('API_KEY', '§')"],
    ['a.ts', "class A {\n  private readonly secret = '§'\n}"],
    ['a.ts', "client.setPassword('§')"],
    ['a.ts', "const [password, setPassword] = useState('§')"],
    ['a.ts', "const schema = { API_KEY: z.string().default('§') }"],
    ['a.ts', "const secret = Buffer.from('§')"],
    ['a.ts', "const secret = new TextEncoder().encode('§')"],
    ['a.ts', "const headers = { Authorization: `Bearer ${token ?? '§'}` }"],
    ['a.ts', "const env = [{ name: 'API_KEY', value: '§' }]"],
    ['a.ts', "const env = [{ value: '§', name: 'API_KEY' }]"],
    ['a.ts', "const token = '§' as const"],
    ['a.ts', "const token = ('§')"],
    ['a.ts', "const token = () => '§'"],
    ['a.ts', "await page.getByLabel('Password').fill('§')"],
    ['a.ts', "await page.fill('#password', '§')"],
    ['a.test.ts', "const user = { email: 'a@b.example', password: '§' }"],
    ['a.js', "module.exports = { secret: '§' }"],
    ['a.js', "app.use(session({ secret: '§', resave: false }))"],
    ['a.js', "jwt.sign({ id: 1 }, process.env.JWT_SECRET || '§')"],
    ['a.js', "jwt.sign(payload, '§')"],
    ['a.js', "jwt.verify(token, '§', { algorithms: ['HS256'] })"],
  ],
  'markup and components': [
    ['a.tsx', '<Login password="§" wide />'],
    ['a.tsx', "<Login password={'§'} />"],
    ['a.tsx', '<Login\n  user="ann"\n  password="§"\n/>'],
    ['a.vue', '<Login password="§" />'],
    ['a.vue', `<Login :password="'§'" />`],
    ['a.svelte', "<Login password={'§'} />"],
    ['a.html', '<input type="password" name="password" value="§">'],
    ['a.html', '<input name=password value=§>'],
    ['a.html', '<input type="password" value="§">'],
    ['a.html', '<input value="§" type="password">'],
    ['a.tsx', '<input type="password" defaultValue="§" />'],
    ['a.tsx', '<input\n  defaultValue="§"\n  type="password"\n/>'],
    ['a.vue', '<input type="password" value="§" />'],
    ['a.svelte', '<input\n  type="password"\n  value="§"\n/>'],
  ],
  Python: [
    ['a.py', 'PASSWORD = "§"'],
    ['a.py', "client(api_key='§', size=5)"],
    ['a.py', "def login(user, password='§'):\n    pass"],
    ['a.py', "key = os.environ.get('API_KEY', '§')"],
    ['a.py', "key = os.getenv('API_KEY') or '§'"],
    ['a.py', "os.environ['API_KEY'] = '§'"],
    ['a.py', "DATABASES = {'default': {'PASSWORD': '§'}}"],
    ['a.py', "if password == '§':\n    pass"],
    ['a.py', 'user, password = "ann", "§"'],
    ['a.py', 'SECRET_KEY = b"§"'],
    ['a.py', 'token: str = "§"'],
    ['a.py', "secret = '''§'''"],
    ['a.py', 'jwt.encode(payload, "§", algorithm="HS256")'],
  ],
  Go: [
    ['a.go', 'apiKey := "§"'],
    ['a.go', 'const APIKey = "§"'],
    ['a.go', 'var password string = "§"'],
    ['a.go', 'var jwtSecret = []byte("§")'],
    ['a.go', 'cfg := Config{User: "ann", Password: "§"}'],
    ['a.go', 'os.Setenv("API_KEY", "§")'],
    ['a.go', 'password := flag.String("password", "§", "of the shop")'],
    ['a.go', 'user, password := "ann", "§"'],
    ['a.go', 'req.Header.Set("X-Api-Key", "§")'],
    ['a.go', 'token := `§`'],
  ],
  Rust: [
    ['a.rs', 'const API_KEY: &str = "§";'],
    ['a.rs', 'pub static API_KEY: &\'static str = "§";'],
    ['a.rs', 'let token = r#"§"#;'],
    ['a.rs', 'let password = String::from("§");'],
    ['a.rs', 'let password = "§".to_string();'],
    ['a.rs', 'let key = env::var("API_KEY").unwrap_or("§".to_string());'],
    ['a.rs', 'let key = env::var("API_KEY").unwrap_or_else(|_| "§".into());'],
    ['a.rs', 'Config { user: "ann".into(), password: "§".into() }'],
    ['a.rs', 'let password: Option<&str> = Some("§");'],
  ],
  'Swift, Kotlin, Java, C# and C': [
    ['a.swift', 'let apiKey = "§"'],
    ['a.swift', 'static let apiKey: String = "§"'],
    ['a.swift', 'login(user: "ann", password: "§")'],
    ['a.swift', 'let key = info.environment["API_KEY"] ?? "§"'],
    ['a.kt', 'val apiKey: String = "§"'],
    ['a.kt', 'val key = System.getenv("API_KEY") ?: "§"'],
    ['a.java', 'private static final String API_KEY = "§";'],
    ['a.java', 'props.setProperty("password", "§");'],
    ['a.cs', 'string password = "§";'],
    ['a.cs', 'var c = "Server=x;Password=§;";'],
    ['a.c', '#define API_KEY "§"'],
    ['a.c', 'const char *password = "§";'],
    ['a.c', 'char password[] = "§";'],
  ],
  'PHP and Ruby': [
    ['a.php', "<?php\n$password = '§';"],
    ['a.php', "<?php\nreturn ['password' => '§'];"],
    ['a.php', "<?php\nreturn ['password' =>\n  '§'];"],
    ['a.php', "<?php\ndefine('API_KEY', '§');"],
    ['a.php', "<?php\nconst API_KEY = '§';"],
    ['a.php', "<?php\n$key = env('APP_KEY', '§');"],
    ['a.php', "<?php\n$key = getenv('API_KEY') ?: '§';"],
    ['a.php', "<?php\n$key = $_ENV['API_KEY'] ?? '§';"],
    ['a.php', '<?php\n$token = <<<EOT\n  §\n  EOT;'],
    ['a.php', "<?php\nclass A { private string $password = '§'; }"],
    ['a.php', '<?php\n$this->appKey = "§";'],
    ['a.php', "<?php\nJWT::encode($payload, '§', 'HS256');"],
    ['a.rb', "password = '§'"],
    ['a.rb', "config.secret_key_base = '§'"],
    ['a.rb', "key = ENV.fetch('API_KEY', '§')"],
    ['a.rb', "key = ENV['API_KEY'] || '§'"],
    ['a.rb', "{ :password => '§' }"],
    ['a.rb', "{ password: '§' }"],
    ['a.rb', "password '§'"],
  ],
  'SQL and files of other tools': [
    ['a.sql', "CREATE USER ann WITH PASSWORD '§';"],
    ['a.sql', "ALTER USER ann IDENTIFIED BY '§';"],
    ['a.gradle', 'storePassword "§"'],
    ['a.lua', 'local token = "§"'],
    ['a.dart', "const apiKey = '§';"],
    ['a.tf', 'password = "§"'],
    ['a.ps1', '$password = "§"'],
  ],
  'commands and containers': [
    ['a.sh', 'export DB_PASSWORD=§'],
    ['a.sh', 'DB_PASSWORD="§" ./run'],
    ['a.sh', "TOKEN='§'"],
    ['a.sh', 'TOKEN=${TOKEN:-§}'],
    ['a.sh', 'mysql --password=§ db'],
    ['a.sh', 'login --token §'],
    ['a.sh', 'curl -H "X-Api-Key: §" https://host.example'],
    ['bin/run', '#!/bin/bash\nexport API_KEY=§'],
    ['Dockerfile', 'ENV DB_PASSWORD=§ USER=x'],
    ['Dockerfile', 'ENV DB_PASSWORD §'],
    ['Dockerfile', 'ARG API_KEY=§'],
    ['Caddyfile', 'basicauth password § admin'],
  ],
  settings: [
    ['a.json', '{ "password": "§", "user": "x" }'],
    ['a.json', '{\n  "db": {\n    "apiKey": "§"\n  }\n}'],
    ['a.json', '{ "apiKeys": ["§"] }'],
    ['a.jsonc', '"password": "§", // change'],
    ['a.toml', 'password = "§" # old'],
    ['a.toml', 'secret = """\n§"""'],
    ['a.toml', 'db = { password = "§" }'],
    ['a.ini', 'password=§ ; note'],
    ['a.ini', 'password = §'],
    ['a.cfg', 'password = §'],
    ['a.conf', 'password §'],
    ['a.properties', 'db.password=§'],
    ['a.properties', 'db.password: §'],
    ['.env.sample', 'DB_PASSWORD=§'],
    ['a.xml', '<add key="password" value="§" />'],
    ['a.xml', '<password>§</password>'],
    ['a.plist', '<key>API_KEY</key>\n<string>§</string>'],
    ['a.yml', 'password: § # change me'],
    ['a.yml', 'password: "§"'],
    ['a.yml', '{ password: §, user: x }'],
    ['a.yml', 'env:\n  - name: DB_PASSWORD\n    value: §'],
    ['a.yml', 'password: |\n  §'],
    ['a.yml', 'run: |\n  TOKEN=§ ./run'],
    ['a.yml', 'environment:\n  - DB_PASSWORD=§'],
    ['a.yml', 'command: ["run", "--password", "§"]'],
    ['a.yml', '{{- if .a }}\n- name: DB_PASSWORD\n  value: §\n{{- end }}'],
  ],
  'comments, documents and texts inside texts': [
    ['a.ts', '// password: §'],
    ['a.ts', "// the old one: apiKey = '§'"],
    ['a.ts', "/* token='§' */"],
    ['a.ts', '/**\n * password: §\n */'],
    ['a.py', '# password: §'],
    ['a.sh', '# TOKEN=§'],
    ['a.ts', "connect('user=admin password=§ port=1')"],
    ['a.ts', "run('mysql --password § db')"],
    ['a.ts', "open('https://host.example/?token=§&x=1')"],
    ['README.md', '```\nDB_PASSWORD=§\n```'],
    ['README.md', 'The password is `§`.'],
    ['README.md', 'Run `mysql --password §`.'],
  ],
}

for (const [language, planted] of Object.entries(GIVEN))
  // Value: protects=the learner's own credential, written into a file by hand in one of the ways people write it in this language; fails_when=the name no longer reaches its value there, so it goes to a model or stands in a figure; no_claim=a secret whose name does not say that it is one
  test(`a secret stays hidden in every way ${language} gives it to its name, also when it is a plain word`, () => {
    // Act
    const shown = shownIn(planted, [...WRITTEN_VALUES, ...RANDOM_VALUES])

    // Assert
    assert.deepEqual(shown, [])
  })

// Value: protects=a key that stands beside the name of a secret and not behind it: another argument, the value of a session, a text in a conversion; fails_when=the look of a random text no longer counts there; no_claim=a password of plain words in such a place, which nothing tells from a message
test('a text that looks random is hidden wherever its statement names a secret', () => {
  // Arrange
  const planted: Planted[] = [
    ['a.ts', "login(token, '§')"],
    ['a.ts', "login('§', token)"],
    ['a.ts', "cookies.set('session', '§')"],
    ['a.ts', "cookies.set(\n  'session',\n  '§',\n)"],
    ['a.ts', "const session = '§'"],
    ['a.ts', "const key = Buffer.from('§', 'base64')"],
    ['a.ts', "const key = crypto.createSecretKey(Buffer.from('§'))"],
    ['a.ts', "const credentials = { shop: '§' }"],
    ['a.ts', "const token = decode('§')"],
    ['a.ts', '// the token § is old'],
    ['a.swift', 'request.setValue("§", forHTTPHeaderField: "Authorization")'],
    ['a.py', "sign(payload, key='§')"],
    ['a.go', 'jwtKey := []byte("§")'],
    ['a.php', "<?php\n$cipher->setKey('§');"],
    ['a.rs', 'let key = "§";'],
    ['a.sh', 'KEY=§'],
    ['a.yml', 'key: §'],
    ['a.json', '{ "key": "§" }'],
    ['a.toml', 'key = "§"'],
    ['a.properties', 'key=§'],
    ['README.md', 'The token is §.'],
    ['README.md', 'Its password: §, on this machine.'],
  ]

  // Act
  const shown = shownIn(planted, RANDOM_VALUES)

  // Assert
  assert.deepEqual(shown, [])
})
