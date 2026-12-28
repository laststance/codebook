import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  laravelRepositoryConfigSchema,
  liveRepositoryConfigSchema,
} from '../repositoryConfigSchemas'

/** The PHP stop behind the press of {@link configuration}. */
const PHP_STOP = {
  participant: 'server',
  source: {
    path: 'app/Http/Controllers/Social/OrderController.php',
    hash: 'b'.repeat(64),
    line: 33,
    column: 9,
  },
  anchorIndex: 1,
  inspections: [{ path: "$data['title']", mode: 'value', required: true }],
  afterOperation: 2,
}

/**
 * A valid `laravel-dev` configuration: a text, then a press that posts the form, with a stop in the page and one in PHP after the press; the caller replaces fields.
 * @example configuration({ phpServer: { env: { QUEUE_CONNECTION: 'sync' } } })
 */
function configuration(
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    version: 3,
    adapter: 'laravel-dev',
    book: { bookId: 'orders', revision: 1, nodeId: 'save', anchorIndex: 0 },
    source: {
      path: 'resources/js/pages/social/orders/form.tsx',
      hash: 'a'.repeat(64),
      line: 30,
      column: 22,
    },
    participant: 'browser',
    afterOperation: 2,
    entryPath: '/orders/create',
    signInPaths: ['/login'],
    before: [{ kind: 'visible', selector: 'form' }],
    after: [{ kind: 'visible', selector: 'article' }],
    operations: [
      { kind: 'text', title: 'Title', selector: '#title', text: 'Tea' },
      { kind: 'click', title: 'Save the entry', selector: '#save' },
    ],
    inspections: [{ path: 'form.data.title', mode: 'value', required: true }],
    additionalStops: [PHP_STOP],
    ...extra,
  }
}

/** The issues the schema of a `laravel-dev` run gives an input as `path: message` lines; none for an accepted one. */
function issuesOf(input: unknown): string[] {
  const result = laravelRepositoryConfigSchema.safeParse(input)
  return result.success
    ? []
    : result.error.issues.map(
        (issue) => `${issue.path.join('.')}: ${issue.message}`,
      )
}

// Value: protects=a chat can declare the press on a Laravel page with a stop in the page and one in the PHP behind it, at the root and below it, with settings for PHP and for Vite; fails_when=the schema refuses one of these forms or PHP's own spelling of a value; no_claim=the run that follows
test('a press on a Laravel page is declared with a page stop, a PHP stop and settings for both servers', () => {
  // Arrange
  const spellings = [
    configuration(),
    configuration({ packageRoot: '.' }),
    configuration({ packageRoot: 'apps/shop' }),
    configuration({ phpServer: { env: { QUEUE_CONNECTION: 'sync' } } }),
    configuration({ devServer: { command: 'vp dev' } }),
    configuration({ devServer: { env: { VITE_THEME: 'dark' } } }),
    configuration({ assets: 'built' }),
    configuration({ hold: 'record' }),
    configuration({
      additionalStops: [
        {
          ...PHP_STOP,
          inspections: [
            { path: '$this->total', mode: 'value', required: true },
            { path: "$rows[0]['a:b']", mode: 'type', required: false },
          ],
        },
      ],
    }),
  ]
  // Act
  const issues = spellings.map((spelling) => issuesOf(spelling))
  // Assert
  assert.deepEqual(issues, [[], [], [], [], [], [], [], [], []])
})

// Value: protects=a chat that asks for the built assets learns at once that settings for a dev server have no server then; fails_when=both are taken and one is ignored without a word, or another adapter takes the field; no_claim=whether the project has built assets, which the start asks
test('built assets are declared without a dev server, and under laravel-dev alone', () => {
  // Arrange
  const both = configuration({
    assets: 'built',
    devServer: { command: 'vite' },
  })
  const elsewhere = { ...configuration(), adapter: 'vite-dev', assets: 'built' }
  // Act
  const issues = issuesOf(both)
  const other = liveRepositoryConfigSchema.safeParse(elsewhere)
  // Assert
  assert.deepEqual(issues, [
    'devServer: devServer speaks to the Vite dev server, and assets "built" starts none. Declare one of the two.',
  ])
  assert.equal(other.success, false)
})

// Value: protects=a learner who asks for the moment the page opens reads what to declare instead, in the words the design fixed; fails_when=a stop is accepted that can never pause, or its refusal names another field; no_claim=whether the declared line holds code, which PHP is asked at the start
test('a stop that can never pause is refused at its own field with the way out', () => {
  // Arrange
  const entryLoad = configuration({
    participant: 'server',
    source: PHP_STOP.source,
    inspections: PHP_STOP.inspections,
    afterOperation: 0,
    additionalStops: undefined,
  })
  const pageEntryLoad = configuration({ afterOperation: 0 })
  // Act
  const issues = [entryLoad, pageEntryLoad].map((input) => issuesOf(input))
  // Assert
  assert.deepEqual(issues, [
    [
      'afterOperation: configuration.afterOperation is 0 for a stop under adapter "laravel-dev". A stop there follows an operation: declare 1 or more, for example the press on the link that opens the page.',
    ],
    [
      'afterOperation: configuration.afterOperation is 0 for a stop under adapter "laravel-dev". A stop there follows an operation: declare 1 or more, for example the press on the link that opens the page.',
    ],
  ])
})

// Value: protects=a stop declared for the wrong half of the press is refused before anything starts, naming the half it belongs to; fails_when=a script is asked of PHP or a class of the browser; no_claim=files whose half their ending does not tell
test('a stop declared for the wrong half of the press names the participant to declare', () => {
  // Arrange
  const scriptInPhp = configuration({
    additionalStops: [
      {
        ...PHP_STOP,
        source: { ...PHP_STOP.source, path: 'resources/js/app.tsx' },
      },
    ],
  })
  const phpInPage = configuration({
    source: { ...PHP_STOP.source, path: 'app/Models/Order.php' },
    additionalStops: undefined,
  })
  // Act
  const issues = [issuesOf(scriptInPhp), issuesOf(phpInPage)]
  // Assert
  assert.deepEqual(issues, [
    [
      'additionalStops.0.source.path: A server stop of a laravel-dev run lies in a PHP file; resources/js/app.tsx is declared at configuration.additionalStops.0.source.path. Declare participant "browser" for a stop in the page\'s own code.',
    ],
    [
      'source.path: A browser stop of a laravel-dev run lies in a file of the page; app/Models/Order.php is declared at configuration.source.path. Declare participant "server" for a stop in PHP.',
    ],
  ])
})

// Value: protects=each half names its values in its own language, so a wrong path is refused before the learner is asked and never read as nothing at the pause; fails_when=a page stop takes PHP's `$data['title']`, a PHP stop takes `data.title`, or a superglobal full of secrets can be asked for; no_claim=whether the variable exists there
test('a value is named in the language of its stop', () => {
  // Arrange
  const inspect = (path: string): object[] => [
    { path, mode: 'value', required: true },
  ]
  const phpPathInPage = configuration({
    inspections: inspect("$data['title']"),
    additionalStops: undefined,
  })
  const pagePathInPhp = configuration({
    additionalStops: [{ ...PHP_STOP, inspections: inspect('data.title') }],
  })
  const superglobal = configuration({
    additionalStops: [
      { ...PHP_STOP, inspections: inspect("$_SESSION['user']") },
    ],
  })
  // Act
  const [page, php, secret] = [phpPathInPage, pagePathInPhp, superglobal].map(
    (input) => issuesOf(input),
  )
  // Assert
  assert.equal(page?.length, 1)
  assert.match(page?.[0] ?? '', /^inspections\.0\.path: /)
  assert.deepEqual(php, [
    "additionalStops.0.inspections.0.path: Use a variable such as `$sum`, with up to three members, such as `$data['title']`, `$this->total` or `$lines[0]->name`.",
  ])
  assert.deepEqual(secret, [
    'additionalStops.0.inspections.0.path: Codebook does not read $_SERVER, $_ENV, $_COOKIE, $_SESSION and the other superglobals of PHP, which hold secrets. Use the variable the paused function has the value in.',
  ])
})

// Value: protects=no key of the application and no password reaches the saved configuration, the run's resource or the study through phpServer.env, also Laravel's own two names, which look ordinary; fails_when=one of them is accepted, or the refusal repeats the value; no_claim=a secret under an ordinary name with an ordinary shape
test('a secret for PHP is refused by its name and its value is not repeated', () => {
  // Arrange
  const value = ['only', 'in', 'this', 'test'].join('-')
  const names = ['APP_KEY', 'APP_PREVIOUS_KEYS', 'DB_PASSWORD', 'app_key']
  // Act
  const issues = names.map((name) =>
    issuesOf(configuration({ phpServer: { env: { [name]: value } } })),
  )
  // Assert
  assert.deepEqual(issues, [
    [
      "phpServer.env.APP_KEY: configuration.phpServer.env.APP_KEY is a secret name. This configuration is saved; put the value into the project's .env file.",
    ],
    [
      "phpServer.env.APP_PREVIOUS_KEYS: configuration.phpServer.env.APP_PREVIOUS_KEYS is a secret name. This configuration is saved; put the value into the project's .env file.",
    ],
    [
      "phpServer.env.DB_PASSWORD: configuration.phpServer.env.DB_PASSWORD is a secret name. This configuration is saved; put the value into the project's .env file.",
    ],
    [
      "phpServer.env.app_key: configuration.phpServer.env.app_key is a secret name. This configuration is saved; put the value into the project's .env file.",
    ],
  ])
})

// Value: protects=a declaration cannot move the page to another address, take the debugger away or load settings from elsewhere; fails_when=a name Codebook or PHP's start depends on is accepted; no_claim=what Codebook sets these to
test('a variable that Codebook sets for PHP itself is refused', () => {
  // Arrange
  const names = [
    'APP_URL',
    'PHP_CLI_SERVER_WORKERS',
    'PHP_INI_SCAN_DIR',
    'HERD_PHP_85_INI_SCAN_DIR',
    'DBGP_COOKIE',
    'PHPRC',
    'XDEBUG_CONFIG',
    'XDEBUG_SESSION',
  ]
  // Act
  const issues = names.map((name) =>
    issuesOf(configuration({ phpServer: { env: { [name]: 'x' } } })),
  )
  // Assert
  assert.deepEqual(
    issues,
    names.map((name) => [
      `phpServer.env.${name}: expected a variable the app itself reads: Codebook sets ${name} for the run.`,
    ]),
  )
})

// Value: protects=an empty or endless declaration for PHP is refused with the bound; fails_when=none or 17 variables pass; no_claim=their use
test('phpServer declares 1 to 16 variables', () => {
  // Arrange
  const variables = (count: number): Record<string, string> =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`FEATURE_${index}`, 'on']),
    )
  // Act
  const issues = [0, 1, 16, 17].map((count) =>
    issuesOf(configuration({ phpServer: { env: variables(count) } })),
  )
  // Assert
  assert.deepEqual(issues, [
    ['phpServer.env: expected 1 to 16 variables.'],
    [],
    [],
    ['phpServer.env: expected 1 to 16 variables.'],
  ])
})

// Value: protects=a declaration that only another kind of run understands is refused and not silently left out; fails_when=apiServer or library pass, a proxy passes, or Vite's command is read by another grammar; no_claim=what those runs do with them
test('a declaration of another kind of run is refused under laravel-dev', () => {
  // Arrange
  const apiServer = {
    packageRoot: 'api',
    entry: 'api/index.ts',
    port: 4000,
  }
  const inputs = [
    configuration({ apiServer }),
    configuration({ library: { packageRoot: 'packages/lib' } }),
    configuration({
      reverseProxy: { origin: 'https://app.example.test', upstreamPort: 4310 },
    }),
    configuration({ devServer: { command: 'php artisan serve' } }),
  ]
  // Act
  const issues = inputs.map((input) => issuesOf(input))
  // Assert
  assert.deepEqual(issues[0], [': Unrecognized key: "apiServer"'])
  assert.deepEqual(issues[1], [': Unrecognized key: "library"'])
  assert.equal(issues[2]?.length, 1)
  assert.match(issues[2]?.[0] ?? '', /^reverseProxy: /)
  assert.equal(issues[3]?.length, 1)
  assert.match(
    issues[3]?.[0] ?? '',
    /^devServer\.command: expected the one command that starts the server, such as "vite" or "vp dev"; /,
  )
})

// Value: protects=a chat that left the operations out is told to declare them, and not to use the entry load, which this adapter refuses too; fails_when=the advice sends it from one refusal into the next; no_claim=other adapters, whose server stops may stand at the entry load
test('a PHP stop without operations is told to declare them', () => {
  // Arrange
  const input = configuration({
    participant: 'server',
    source: PHP_STOP.source,
    inspections: PHP_STOP.inspections,
    afterOperation: 1,
    operations: undefined,
    additionalStops: undefined,
  })
  // Act
  const issues = issuesOf(input)
  // Assert
  assert.deepEqual(issues, [
    'afterOperation: afterOperation 1 is declared at configuration.afterOperation, but operations is omitted; declare the operations.',
  ])
})

// Value: protects=phpServer speaks to the PHP of a Laravel page and is no field of another run; fails_when=a vite-dev run takes it and leaves it unused; no_claim=how the refusal is worded in a union of versions
test('phpServer is refused beside every other adapter', () => {
  // Arrange
  const input = {
    ...configuration({
      adapter: 'vite-dev',
      additionalStops: undefined,
    }),
    phpServer: { env: { QUEUE_CONNECTION: 'sync' } },
  }
  // Act
  const result = liveRepositoryConfigSchema.safeParse(input)
  // Assert
  assert.equal(result.success, false)
  assert.match(
    JSON.stringify(result.error?.issues),
    /Unrecognized key: \\?"phpServer/,
  )
})
