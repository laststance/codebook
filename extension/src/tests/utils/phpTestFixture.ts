/** A valid `php-test` declaration with one stop; a test names the fields it changes. */
export function phpTestDeclaration(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    adapter: 'phpunit',
    book: {
      bookId: 'cart-book',
      revision: 1,
      nodeId: 'total',
      anchorIndex: 0,
    },
    packageRoot: '.',
    testFile: 'tests/CartTest.php',
    testName: 'testTotal',
    source: {
      path: 'src/Cart.php',
      hash: 'a'.repeat(64),
      line: 12,
      column: 9,
    },
    inspections: [{ path: '$sum', mode: 'value', required: true }],
    expectedExitCode: 0,
    ...overrides,
  }
}
