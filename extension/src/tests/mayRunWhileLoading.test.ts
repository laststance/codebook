import assert from 'node:assert/strict'
import { test } from 'node:test'

import { mayRunWhileLoading } from '../utils/mayRunWhileLoading'

const COMPONENT = `import { rows } from './rows'

export const revalidate = 60

export default async function Shop({ page = 1 }: { page?: number }) {
  const shown = rows.slice(0, page)
  return <ul>{shown.map((row) => <li key={row}>{row}</li>)}</ul>
}
`

// Value: protects=the quick start of a run whose stops lie inside a component or a function; fails_when=their first compile gets the halt before each script; no_claim=what the halts cost
test('a line inside a component of a file that only declares runs with a render, not with the load', () => {
  // Act
  const lines = [6, 7].map((line) =>
    mayRunWhileLoading(COMPONENT, 'app/shop/page.tsx', line),
  )

  // Assert
  assert.deepEqual(lines, [false, false])
})

for (const [what, text, path, line] of [
  ['a line outside every function', COMPONENT, 'app/shop/page.tsx', 3],
  ['the first line of a function', COMPONENT, 'app/shop/page.tsx', 5],
  ['the last line of a function', COMPONENT, 'app/shop/page.tsx', 8],
  [
    'a function that the file calls as it loads',
    'const client = connect()\nfunction connect() {\n  return { isOpen: true }\n}',
    'lib/client.ts',
    3,
  ],
  [
    'a function handed to another one as the file loads',
    'export const orders = cache(async () => {\n  return [1]\n})',
    'lib/orders.ts',
    2,
  ],
  [
    'a function called where the file builds a class',
    'function next() {\n  return 1\n}\nclass Counter {\n  static first = next()\n}',
    'lib/counter.ts',
    2,
  ],
  [
    'a getter that the file reads as it loads',
    'const box = {\n  get size() {\n    return 1\n  },\n}\nexport const size = box.size',
    'lib/box.ts',
    3,
  ],
  [
    'an iterator that the file spreads as it loads',
    'const box = {\n  *[Symbol.iterator]() {\n    yield 1\n  },\n}\nexport const all = [...box]',
    'lib/box.ts',
    3,
  ],
  [
    'a setter of a class that the file writes to as it loads',
    'class Box {\n  static set size(value: number) {\n    log = value\n  }\n}\nlet log = 0\nBox.size = 2',
    'lib/box.ts',
    3,
  ],
  [
    'an arrow function that an object keeps as its text',
    'const box = {\n  toString: () => {\n    return "box"\n  },\n}\nexport const name = `${box}`',
    'lib/box.ts',
    3,
  ],
  ['a file that cannot be read', 'function (', 'lib/broken.ts', 1],
  ['a file of another language', 'def a():\n  return 1\n', 'lib/a.py', 2],
] as const)
  // Value: protects=a stop that is met only while its file loads; fails_when=the run attaches without the halt that places it in time; no_claim=none
  test(`${what} may run while the file loads`, () => {
    // Act
    const mayRun = mayRunWhileLoading(text, path, line)

    // Assert
    assert.equal(mayRun, true)
  })
