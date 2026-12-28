import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import { PhpRunSecrets } from '../phpRunSecrets'
import { createKnownValueMaskStage } from '../utils/createKnownValueMaskStage'
import { decodePhpBytes } from '../utils/decodePhpBytes'
import type { PhpunitSetting } from '../utils/readPhpunitSettings'

import { folderWith } from './utils/folderWith'
import { NO_PHP } from './utils/phpOnThisMachine'

/** The mask of a run in a repository with these files, or the refusal. */
async function maskWith(
  context: TestContext,
  files: Record<string, string>,
  settings: PhpunitSetting[] = [],
  folders: string[] = [],
) {
  const repository = await folderWith(files)
  context.after(() => repository.dispose())
  for (const folder of folders)
    await mkdir(repository.at(folder), { recursive: true })
  const secrets = new PhpRunSecrets((text) => text, 'f00dfeed'.repeat(4))
  await secrets.read({
    root: repository.folder,
    packageRoot: repository.folder,
    settings,
  })
  return secrets.mask
}

/** A secret with every sign that one of PHP's functions writes otherwise. */
const ODD = `pw/1+2 é~"it's"*<&>\\\u2028!`

// Value: protects=a secret in the JSON of a response, in HTML, in an address and in PHPUnit's report; fails_when=PHP writes a sign of it as an escape, such as `\/`, and the text is not found; no_claim=a secret that PHP encodes twice in other ways than JSON
test(
  'a secret is hidden in every way PHP writes it',
  { skip: NO_PHP },
  async (context) => {
    // Arrange
    const mask = await maskWith(context, {}, [
      { element: 'env', name: 'DB_PASSWORD', value: ODD, file: '' },
    ])
    const program = `
$secret = stream_get_contents(STDIN);
$page = ['x' => $secret];
echo json_encode([
  'json_encode' => json_encode($page),
  'JSON_UNESCAPED_SLASHES' => json_encode($page, JSON_UNESCAPED_SLASHES),
  'JSON_UNESCAPED_UNICODE' => json_encode($page, JSON_UNESCAPED_UNICODE),
  'JsonResponse of Symfony' => json_encode($page, JSON_HEX_TAG | JSON_HEX_APOS | JSON_HEX_AMP | JSON_HEX_QUOT),
  'JSON in JSON' => json_encode(['page' => json_encode($page)]),
  'JSON in HTML' => htmlspecialchars(json_encode($page)),
  'JSON in quotes' => var_export(json_encode($page), true),
  'htmlspecialchars' => htmlspecialchars($secret),
  'var_export' => var_export($secret, true),
  'urlencode' => urlencode($secret),
  'rawurlencode' => rawurlencode($secret),
  'http_build_query' => http_build_query($page),
  'JSON_HEX_TAG alone' => json_encode($page, JSON_HEX_TAG),
  'JSON_HEX_AMP and JSON_UNESCAPED_UNICODE' => json_encode($page, JSON_HEX_AMP | JSON_UNESCAPED_UNICODE),
  'ENT_HTML5' => htmlspecialchars($secret, ENT_QUOTES | ENT_HTML5),
  'htmlentities' => htmlentities($secret, ENT_NOQUOTES),
  'getTraceAsString' => strstr(explode(PHP_EOL, (fn($argument) => (new Exception)->getTraceAsString())($secret))[0], "('"),
]);`

    // Act
    const written: Record<string, string> = JSON.parse(
      execFileSync(
        'php',
        [
          '-n',
          '-d',
          'zend.exception_ignore_args=0',
          '-d',
          'zend.exception_string_param_max_len=1000',
          '-r',
          program,
        ],
        { input: ODD, encoding: 'utf8' },
      ),
    )
    const shown = Object.fromEntries(
      Object.entries(written).map(([way, text]) => [way, mask.hide(text)]),
    )

    // Assert
    assert.deepEqual(shown, {
      json_encode: '{"x":"[masked]"}',
      JSON_UNESCAPED_SLASHES: '{"x":"[masked]"}',
      JSON_UNESCAPED_UNICODE: '{"x":"[masked]"}',
      'JsonResponse of Symfony': '{"x":"[masked]"}',
      'JSON in JSON': String.raw`{"page":"{\"x\":\"[masked]\"}"}`,
      'JSON in HTML': '{&quot;x&quot;:&quot;[masked]&quot;}',
      'JSON in quotes': `'{"x":"[masked]"}'`,
      htmlspecialchars: '[masked]',
      var_export: "'[masked]'",
      urlencode: '[masked]',
      rawurlencode: '[masked]',
      http_build_query: 'x=[masked]',
      'JSON_HEX_TAG alone': '{"x":"[masked]"}',
      'JSON_HEX_AMP and JSON_UNESCAPED_UNICODE': '{"x":"[masked]"}',
      ENT_HTML5: '[masked]',
      htmlentities: '[masked]',
      getTraceAsString: "('[masked]')",
    })
  },
)

// Value: protects=the key of a Laravel application in a JSON response, on a machine without PHP too; fails_when=its slash is written as `\/` and the key stays readable; no_claim=the other ways, which the test above has
test('a Base64 key with a slash is hidden in JSON, and where the program took its prefix away', async (context) => {
  // Arrange
  const mask = await maskWith(context, {
    '.env': 'APP_KEY=base64:q1w2/3r4t5y6=\n',
  })

  // Act
  const shown = mask.hide(
    String.raw`{"x":"base64:q1w2\/3r4t5y6="} base64_decode('q1w2/3r4t5y6=')`,
  )

  // Assert
  assert.equal(shown, `{"x":"[masked]"} base64_decode('[masked]')`)
})

// Value: protects=the file of settings that a test really loads: a project names its environment itself (`APP_ENV=acceptance`); fails_when=only the usual names are read, a reference to another file is not resolved, or a folder named .env (an environment of Python) refuses the run; no_claim=a file in another folder
test('every .env file is read whatever its environment is called, and a folder of that name is none', async (context) => {
  // Arrange
  const mask = await maskWith(
    context,
    {
      '.env': 'HOST_PART=mail.example\n',
      '.env.acceptance': 'STRIPE_SECRET=acc-hunter2\n',
      '.env.ci.local': 'REPORT_TO=${HOST_PART}.hunter2\n',
      '.env.local.php':
        "<?php\n\n// This file was generated by running \"composer dump-env test\"\n\nreturn array (\n  'APP_DEBUG' => 1,\n  'MAILER_KEY' => 'it\\'s-hunter2',\n);\n",
      '.environment': 'NOT_READ=other-hunter2\n',
    },
    [],
    ['.env.d'],
  )
  const withFolder = await maskWith(context, {}, [], ['.env'])

  // Act
  const shown = [
    'acc-hunter2',
    'mail.example.hunter2',
    "it's-hunter2",
    'other-hunter2',
  ].map((text) => mask.hide(text))

  // Assert
  assert.deepEqual(shown, ['[masked]', '[masked]', '[masked]', 'other-hunter2'])
  assert.equal(withFolder.hide('nothing to hide'), 'nothing to hide')
})

// Value: protects=a mask without a hole: PHP can compute the values of its settings file; fails_when=a .env.local.php of another shape is passed over in silence, or the refusal quotes a value; no_claim=how often projects write such files
test('a .env.local.php that is no plain array refuses the run', async (context) => {
  // Arrange
  const texts = [
    "<?php\nreturn ['A' => getenv('B')];\n",
    "<?php\nreturn ['A' => 'hunter2'.'long'];\n",
    "<?php\n$a = 'hunter2-long';\nreturn ['A' => $a];\n",
  ]

  // Act
  const refusals = await Promise.all(
    texts.map((text) =>
      maskWith(context, { '.env.local.php': text }).then(
        () => 'read',
        (error: unknown) =>
          error instanceof StudyError
            ? [error.details?.reason, error.message]
            : error,
      ),
    ),
  )

  // Assert
  const refused = [
    'settings-unreadable',
    'Codebook could not read ".env.local.php": it is not the plain array that `composer dump-env` writes. It holds settings of the test, and Codebook hides the secrets in them; without it a secret could be shown. Make the file readable, then start again. Nothing of the project was run.',
  ]
  assert.deepEqual(refusals, [refused, refused, refused])
})

// Value: protects=the password of a database that a Symfony project keeps in an address alone; fails_when=it is shown once the program has taken the address apart, as it is written or decoded; no_claim=one shorter than eight characters, and the user's name
test('the password inside an address is hidden by itself', async (context) => {
  // Arrange
  /** An address with a login, put together here: the scan before a push takes a whole one for a real one. */
  const login = (scheme: string, name: string, password: string): string =>
    `${scheme}://${name}:${password}@`
  const mask = await maskWith(context, {
    '.env': [
      `DATABASE_URL="${login('postgresql', 'shop-user', 's3cret%2Fpw')}db.example:5432/shop?serverVersion=16"`,
      'REDIS_URL=redis://cache.example?auth=redis-hunter2&timeout=2',
      `MAILER_DSN="failover(${login('smtp', 'a', 'first-hunter2')}one.example ${login('smtp', 'b', 'second-hunter2')}two.example)"`,
    ].join('\n'),
  })

  // Act
  const shown = mask.hide(
    's3cret%2Fpw s3cret/pw redis-hunter2 first-hunter2 second-hunter2 shop-user db.example',
  )

  // Assert
  assert.equal(
    shown,
    '[masked] [masked] [masked] [masked] [masked] shop-user db.example',
  )
})

// Value: protects=the names of the project's own classes and files; fails_when=APP_NAME blanks `Bookshelf` in a frame, a path or a class, a driver in quotes blanks the word in JSON, or a password that is the application's name is shown; no_claim=other settings that hold an ordinary word
test("the application's name and a driver in quotes stay readable, a password never", async (context) => {
  // Arrange
  const env = [
    'APP_NAME=Bookshelf',
    'MAIL_FROM_NAME="${APP_NAME}"',
    'VITE_APP_NAME="${APP_NAME}"',
    'SESSION_DRIVER="database"',
  ].join('\n')
  const mask = await maskWith(context, { '.env': env })
  const secret = await maskWith(context, {
    '.env': `${env}\nDB_PASSWORD=Bookshelf`,
  })
  const text = String.raw`App\Models\Bookshelf->add {"driver":"database"}`

  // Act
  const shown = [mask.hide(text), secret.hide(text)]

  // Assert
  assert.deepEqual(shown, [
    text,
    String.raw`App\Models\[masked]->add {"driver":"database"}`,
  ])
})

// Value: protects=the question before a start names the project, and a path its folder; fails_when=a database that is called as the application or its folder, in small letters or with another sign between the words, blanks that name; no_claim=a database of another name
test('a database that is called as the project hides no name of it', async (context) => {
  // Arrange
  const env = [
    'APP_NAME="Order Desk"',
    'DB_DATABASE=order_desk',
    'QUEUE_NAME=shop-floor',
    'CACHE_PREFIX=other_shop',
  ].join('\n')
  const repository = await folderWith({ 'shop_floor/.env': env })
  context.after(() => repository.dispose())
  const secrets = new PhpRunSecrets((text) => text, 'f00dfeed'.repeat(4))
  await secrets.read({
    root: repository.folder,
    packageRoot: repository.at('shop_floor'),
    settings: [],
  })
  const secret = await maskWith(context, {
    '.env': `${env}\nDB_PASSWORD=order-desk`,
  })

  // Act
  const shown = [
    secrets.mask.hide(
      'Start order_desk? /work/shop-floor/app.php of other_shop',
    ),
    secret.hide('Start order-desk?'),
  ]

  // Assert
  assert.deepEqual(shown, [
    'Start order_desk? /work/shop-floor/app.php of [masked]',
    'Start [masked]?',
  ])
})

// Value: protects=the keys a Laravel application used before, which still open its old cookies and records; fails_when=of `APP_PREVIOUS_KEYS` only the whole list or its last key is hidden, and a key by itself, or without its `base64:`, is shown; no_claim=a key shorter than eight characters
test('each earlier key of a Laravel application is hidden by itself, with and without its prefix', async (context) => {
  // Arrange
  const first = 'q1w2/3r4t5y6='
  const second = 'z9x8+7c6v5b4='
  const raw = 'an-old-key-in-plain-text'
  const mask = await maskWith(context, {
    '.env': `APP_PREVIOUS_KEYS="base64:${first},base64:${second},${raw}"\n`,
  })

  // Act
  const shown = [
    `config('app.previous_keys')[0] = base64:${first}`,
    `base64_decode('${first}')`,
    `base64:${second} ${second}`,
    `"${raw}"`,
  ].map((text) => mask.hide(text))

  // Assert
  assert.deepEqual(shown, [
    "config('app.previous_keys')[0] = [masked]",
    "base64_decode('[masked]')",
    '[masked] [masked]',
    '"[masked]"',
  ])
})

// Value: protects=a password whose name stands in quotes in the .env file, as phpdotenv allows; fails_when=the line is passed over because of its quotes, `export` before them, a value of several lines or a reference to it; no_claim=which names Symfony's Dotenv takes, which refuses quotes
test('a value is hidden also when its name stands in quotes', async (context) => {
  // Arrange
  const mask = await maskWith(context, {
    '.env': [
      '"DB_PASSWORD"=ice-blue-7490',
      "export 'MAIL_PASSWORD' = 'sea-green-7490'",
      '"CERTIFICATE"="first-line-7490',
      'second-line-7490"',
      'REPORT_TO=${DB_PASSWORD}-report',
      'GRÜN=moss-green-7490',
      '# "OLD_PASSWORD"=not-a-setting',
    ].join('\n'),
  })

  // Act
  const shown = [
    'ice-blue-7490',
    'sea-green-7490',
    'first-line-7490',
    'second-line-7490',
    'ice-blue-7490-report',
    'moss-green-7490',
    'not-a-setting',
  ].map((text) => mask.hide(text))

  // Assert
  assert.deepEqual(shown, [
    '[masked]',
    '[masked]',
    '[masked]',
    '[masked]',
    '[masked]',
    '[masked]',
    'not-a-setting',
  ])
})

// Value: protects=the password in the parameter of a database address, as `parse_str` hands it to Laravel; fails_when=its plus sign is kept and the text with the blank is shown, or the percent form no longer counts; no_claim=the password before the host, in which a plus sign is one
test('a password among the parameters of an address is hidden as the program decodes it', async (context) => {
  // Arrange
  const mask = await maskWith(context, {
    '.env': 'DATABASE_URL=mysql://db.example/shop?password=blue+river%217\n',
  })

  // Act
  const shown = ['blue river!7', 'blue+river!7', 'blue+river%217'].map((text) =>
    mask.hide(text),
  )

  // Assert
  assert.deepEqual(shown, ['[masked]', '[masked]', '[masked]'])
})

// Value: protects=the key by which a Laravel application encrypts its cookies, in each form in which the framework holds it: as it stands in .env, without its prefix, and as bytes, in a value, in a trace, in JSON and in the log; fails_when=the bytes of the key show, since no text of the .env file looks like them; no_claim=a key that the program changed otherwise, as by bin2hex
test(
  'the key of a Laravel application is hidden as the bytes it stands for, too',
  { skip: NO_PHP },
  async (context) => {
    // Arrange: every byte a key can hold comes once.
    const keys = Array.from({ length: 8 }, (_, part) =>
      Buffer.from(Array.from({ length: 32 }, (_each, at) => part * 32 + at)),
    )
    const [current = '', ...previous] = keys.map(
      (key) => `base64:${key.toString('base64')}`,
    )
    const mask = await maskWith(context, {
      '.env': `APP_KEY=${current}\nAPP_PREVIOUS_KEYS="${previous.join(',')}"\n`,
    })
    const program = `
foreach (json_decode(stream_get_contents(STDIN)) as $key) {
  $bytes = base64_decode(substr($key, 7));
  $trace = (fn($argument) => (new Exception)->getTraceAsString())($bytes);
  $written[] = base64_encode($bytes);
  $written[] = base64_encode('trace '.substr($trace, strpos($trace, "('") + 2, strpos($trace, "')\\n") - strpos($trace, "('") - 2));
  $written[] = base64_encode('json '.json_encode($bytes, JSON_PARTIAL_OUTPUT_ON_ERROR));
}
echo json_encode($written);`
    const written: string[] = JSON.parse(
      execFileSync(
        'php',
        ['-n', '-d', 'zend.exception_ignore_args=0', '-r', program],
        { input: JSON.stringify([current, ...previous]), encoding: 'utf8' },
      ),
    )

    // Act
    const values = written.map((text) => mask.hide(decodePhpBytes(text)))
    const inLog = keys.map((key) => mask.hide(`key ${key.toString('utf8')}.`))
    const inFile = [current, ...previous].map((key) =>
      mask.hide(`APP_KEY is ${key.slice(7)}`),
    )

    // Assert
    assert.deepEqual(
      new Set(values),
      new Set([
        '[masked]',
        'trace [masked]',
        // Bytes that are no UTF-8 are nothing that JSON holds.
        'json null',
        'json "[masked]"',
      ]),
    )
    assert.deepEqual(new Set(inLog), new Set(['key [masked].']))
    assert.deepEqual(new Set(inFile), new Set(['APP_KEY is [masked]']))
  },
)

// Value: protects=the learner's session while a page's run goes on: the cookies of a request and what they typed are hidden from the moment they are known, in the values and in output that comes in pieces; fails_when=only what the .env files hold is hidden, or a short word they typed stays; no_claim=which cookies the run adds (phpRequestDebugServer.test.ts)
test('what a request brings is hidden as soon as the run knows it', async (context) => {
  // Arrange
  const repository = await folderWith({})
  context.after(() => repository.dispose())
  const secrets = new PhpRunSecrets(
    (text) => text.replaceAll('/Users/ada', '~'),
    'f00dfeed'.repeat(4),
  )
  const stage = createKnownValueMaskStage(secrets.mask.knownOutput, undefined)
  const text = 'session=eyJpdiI6%2Bvalue%3D pin 4711 path ~/shop/.secret'

  // Act
  const before = secrets.mask.hide(text)
  secrets.add(['eyJpdiI6+value=', '4711', '', '/Users/ada/shop/.secret'])
  const after = secrets.mask.hide(text)
  secrets.add(['codebook-request-7f0c'])
  const output =
    stage.write('X-Codebook-Request: codebook-req') + stage.write('uest-7f0c\n')

  // Assert
  assert.equal(before, text)
  assert.equal(after, 'session=[masked] pin [masked] path [masked]')
  assert.equal(output, 'X-Codebook-Request: [masked]\n')
})
