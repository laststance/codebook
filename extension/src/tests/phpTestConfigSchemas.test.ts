import assert from 'node:assert/strict'
import { test } from 'node:test'

import { phpTestConfigSchema } from '../phpTestConfigSchemas'

import { phpTestDeclaration } from './utils/phpTestFixture'

/** The messages of the issues a refused declaration reports. */
function refusalMessages(overrides: Record<string, unknown>): string[] {
  const result = phpTestConfigSchema.safeParse(phpTestDeclaration(overrides))
  assert.equal(result.success, false, 'the declaration was accepted')
  return result.error?.issues.map((issue) => issue.message) ?? []
}

/** One required value inspection per path. */
function valuesAt(...paths: string[]) {
  return paths.map((path) => ({ path, mode: 'value', required: true }))
}

// Value: protects=a chat starts one PHPUnit test with the fields the help shows; fails_when=a field is dropped, or one the chat may leave out is demanded; no_claim=whether the test exists
test('a declaration that names a test and one stop is accepted, with the repository as its folder and exit code 0', () => {
  // Arrange
  const { packageRoot, expectedExitCode, ...short } = phpTestDeclaration()

  // Act
  const parsed = phpTestConfigSchema.parse(short)

  // Assert
  assert.deepEqual([packageRoot, expectedExitCode], ['.', 0])
  assert.deepEqual(parsed, phpTestDeclaration())
})

// Value: protects=a learner's question about a property, an array of a request or a Japanese name can be asked for; fails_when=a path PHP's values have is refused; no_claim=that the program holds a value there
test('a stop can ask for a variable and up to three of its members', () => {
  // Arrange
  const paths = [
    '$this',
    "$data['title']",
    '$lines[0]->name',
    '$this->app->items[-1]',
    "$map['it\\'s']['a]b']",
    '$日記->題名',
  ]

  // Act
  const parsed = phpTestConfigSchema.parse(
    phpTestDeclaration({ inspections: valuesAt(...paths) }),
  )

  // Assert
  assert.deepEqual(
    parsed.inspections.map(({ path }) => path),
    [
      '$this',
      "$data['title']",
      '$lines[0]->name',
      '$this->app->items[-1]',
      "$map['it\\'s']['a]b']",
      '$日記->題名',
    ],
  )
})

// Value: protects=the learner's program from a look that runs code of it; fails_when=a call, a static member, an expression or a double-quoted key with a variable in it is taken for a path; no_claim=what the reader does with a path
test('a stop cannot ask for a call, a static member, an expression or a fourth member', () => {
  for (const path of [
    'sum',
    '$cart->total()',
    '$cart::$count',
    'Cart::LIMIT',
    '$a + 1',
    '$$name',
    '$map["$key"]',
    '$map[key]',
    '$list[01]',
    '$cart->{$name}',
    "$map['a\nb']",
    "$map['open]",
    '$a->b->c->d->e',
  ])
    assert.deepEqual(
      refusalMessages({ inspections: valuesAt(path) }),
      [
        "Use a variable such as `$sum`, with up to three members, such as `$data['title']`, `$this->total` or `$lines[0]->name`.",
      ],
      path,
    )
})

// Value: protects=the environment, the cookies and the session of the learner's program; fails_when=a declared path reaches one of them, whole or by a key; no_claim=a value that the program copied into a variable of its own
test('a stop cannot ask for a superglobal, and can for a variable that only begins like one', () => {
  for (const path of [
    '$_SERVER',
    "$_ENV['APP_KEY']",
    "$_SESSION['user']",
    "$_COOKIE['sid']",
    "$GLOBALS['db']",
    "$_POST['password']",
  ])
    assert.deepEqual(
      refusalMessages({ inspections: valuesAt(path) }),
      [
        'Codebook does not read $_SERVER, $_ENV, $_COOKIE, $_SESSION and the other superglobals of PHP, which hold secrets. Use the variable the paused function has the value in.',
      ],
      path,
    )
  assert.equal(
    phpTestConfigSchema.parse(
      phpTestDeclaration({ inspections: valuesAt('$_SERVERS', '$_env') }),
    ).inspections.length,
    2,
  )
})

// Value: protects=the learner agrees to one test and only that one runs; fails_when=a name can carry a pattern, a class or a data set into PHPUnit's filter; no_claim=how the filter is built
test('a test name is the name of a method alone', () => {
  for (const testName of [
    'CartTest::testTotal',
    'testTotal with data set "one"',
    'test.*',
    'testTotal|testOther',
    '',
  ])
    assert.ok(refusalMessages({ testName }).length > 0, testName)
  assert.equal(
    phpTestConfigSchema.parse(
      phpTestDeclaration({ testName: 'test_日記を書ける' }),
    ).testName,
    'test_日記を書ける',
  )
})

// Value: protects=a chat names a test of Pest by the sentence the file has, and learns which adapter takes one; fails_when=a title with signs, quotes or an arrow is refused, a title of several lines goes into the editor's question, or the refusal for PHPUnit does not say where such a name belongs; no_claim=whether the file has that test
test('with adapter "pest" a test is named by its title, which PHPUnit refuses with the adapter to declare', () => {
  // Arrange
  const titles = [
    'adds two prices',
    '`a till\'s discount` → it takes 1/2 off ("late")',
    '合計を出す',
    'testTotal',
  ]

  // Act
  const taken = titles.map(
    (testName) =>
      phpTestConfigSchema.parse(
        phpTestDeclaration({ adapter: 'pest', testName }),
      ).testName,
  )

  // Assert
  assert.deepEqual(taken, titles)
  assert.deepEqual(refusalMessages({ adapter: 'pest', testName: 'a\nb' }), [
    'Write the name of the test on one line.',
  ])
  assert.deepEqual(refusalMessages({ testName: 'adds two prices' }), [
    'Use the name of the test method alone, such as `testTotal`, without its class or a data set. A test written with `it()` or `test()` needs `adapter: "pest"`.',
  ])
})

// Value: protects=PHPUnit starts in the folder that holds the test; fails_when=a test of another package, or a file PHP would read as an option, is started; no_claim=whether the folder holds a PHPUnit
test('a test file has to be a PHP file below the folder PHPUnit starts in', () => {
  assert.deepEqual(refusalMessages({ packageRoot: 'apps/api' }), [
    'testFile has to lie below packageRoot "apps/api".',
  ])
  assert.deepEqual(refusalMessages({ testFile: 'tests/CartTest.ts' }), [
    'Select a PHP source file ending with ".php".',
  ])
  assert.deepEqual(refusalMessages({ testFile: '-d.php' }), [
    'The path cannot begin with "-".',
  ])
  assert.equal(
    phpTestConfigSchema.parse(
      phpTestDeclaration({
        packageRoot: 'apps/api',
        testFile: 'apps/api/tests/CartTest.php',
      }),
    ).packageRoot,
    'apps/api',
  )
})

// Value: protects=eight stops as every run under a debugger has them, each with a value to explain; fails_when=a ninth stop is taken, or a stop shows only types; no_claim=which lines hold code
test('a run takes seven stops beside the first one, and each asks for a value', () => {
  // Arrange
  const stop = {
    path: 'src/Cart.php',
    hash: 'a'.repeat(64),
    line: 14,
    column: 9,
    anchorIndex: 0,
    inspections: valuesAt('$sum'),
  }
  const stopsOf = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...stop, line: 14 + index }))

  // Act
  const seven = phpTestConfigSchema.parse(
    phpTestDeclaration({ additionalStops: stopsOf(7) }),
  )
  const eight = refusalMessages({ additionalStops: stopsOf(8) })
  const typesOnly = refusalMessages({
    inspections: [{ path: '$sum', mode: 'type', required: true }],
  })

  // Assert
  assert.equal(seven.additionalStops?.length, 7)
  assert.equal(eight.length, 1)
  assert.match(typesOnly[0] ?? '', /declares only type inspections/)
})

// Value: protects=nothing a chat writes becomes a command of PHP or PHPUnit; fails_when=a declaration can carry an option, an environment or a program; no_claim=what the run itself passes to PHP
test('a declaration cannot carry options, an environment or another program', () => {
  for (const extra of [
    { args: ['--bootstrap', 'evil.php'] },
    { env: { APP_ENV: 'production' } },
    { php: '/tmp/php' },
    { filter: '/.*/' },
  ])
    assert.match(refusalMessages(extra)[0] ?? '', /Unrecognized key/)
})
