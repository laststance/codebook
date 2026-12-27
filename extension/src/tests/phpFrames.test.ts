import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isPhpDependencyPath } from '../utils/isPhpDependencyPath'
import { phpFramesOf } from '../utils/phpFramesOf'

/** How one frame Xdebug names reads in the call stack. */
const nameOf = (where: string): string | undefined =>
  phpFramesOf(
    [{ level: 0, where, path: '/shop/src/Cart.php', line: 1 }],
    '/shop',
  )[0]?.name

// Value: protects=the call stack names functions as PHP code does, without a folder of the learner's machine; fails_when=a closure or an anonymous class shows its file's path, or its line is lost; no_claim=the frames' order.
for (const [what, where, name] of [
  ['a method', 'Shop\\Cart->total', 'Shop\\Cart->total'],
  [
    'an inherited method by the class it is written in',
    'Shop\\SharedCase->testInherited',
    'Shop\\SharedCase->testInherited',
  ],
  ['an included file', 'include', 'include'],
  ['the top level', '{main}', '{main}'],
  ['a function with a Japanese name', '店\\合計', '店\\合計'],
  [
    'a closure by the line it begins on',
    'Shop\\Cart->{closure:/Users/ada/shop/src/Cart.php:12-14}',
    'Shop\\Cart->{closure:12}',
  ],
  [
    'a closure by its function, as PHP 8.4 names it',
    '{closure:Shop\\Cart::total():12}',
    '{closure:12}',
  ],
  [
    'a closure inside a closure',
    '{closure:{closure:/Users/ada/shop/src/Cart.php:12}:13}',
    '{closure:13}',
  ],
  [
    'a method of an anonymous class',
    '{anonymous-class:/Users/ada/shop/src/Cart.php:14-20}->run',
    'class@anonymous->run',
  ],
  [
    'a closure in an anonymous class',
    '{anonymous-class:/Users/ada/shop/a.php:14-20}->{closure:/Users/ada/shop/a.php:15-16}',
    'class@anonymous->{closure:15}',
  ],
  [
    'a method of an anonymous class as PHP itself names it',
    'Shop\\Base@anonymous\0/Users/ada/shop/a.php:14$0->run',
    'Shop\\Base@anonymous->run',
  ],
  [
    'a name that still holds a folder',
    '{something-new:/Users/ada/shop/a.php}',
    '{unnamed}',
  ],
] as const)
  test(`the call stack names ${what}`, () => {
    assert.equal(nameOf(where), name)
  })

// Value: protects=the learner tells the project's own frames from those of its packages; fails_when=a frame below vendor/ or .phpunit/, of another folder or without a file reads as the project's own, or an own one as a package's; no_claim=how the editor folds them (phpDebugServer.test.ts).
test('only the frames of the project itself are its own', () => {
  // Arrange
  const paths = [
    '/shop/src/Cart.php',
    '/shop/src/Vendor/vendor.php',
    '/shop/vendor/phpunit/phpunit/src/Framework/TestCase.php',
    '/shop/.phpunit/phpunit-9.6-0/src/TestCase.php',
    '/shop/packages/tax/vendor/acme/Rate.php',
    '/shop-two/src/Cart.php',
    undefined,
  ]

  // Act
  const frames = phpFramesOf(
    paths.map((path, level) => ({
      level,
      where: 'run',
      line: 1,
      ...(path === undefined ? {} : { path }),
    })),
    '/shop',
  )

  // Assert
  assert.deepEqual(
    frames.map(({ isDependency }) => isDependency),
    [false, false, true, true, true, true, true],
  )
})

// Value: protects=the replay tells a package's file by its path in the project; fails_when=a file named vendor, or a folder that only begins so, counts; no_claim=nothing more.
test('a file belongs to a package below a folder named vendor or .phpunit', () => {
  assert.deepEqual(
    [
      'vendor/laravel/a.php',
      'app/vendor/a.php',
      '.phpunit/phpunit/a.php',
      'vendored/a.php',
      'src/vendor',
    ].map(isPhpDependencyPath),
    [true, true, true, false, false],
  )
})
