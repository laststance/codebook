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

for (const [what, text, line] of [
  [
    'a component that the file exports below it',
    'const Shop = () => {\n  return 1\n}\nexport default Shop',
    2,
  ],
  [
    'a component of a list of exports',
    'function Shop() {\n  return 1\n}\nexport { Shop as Page }',
    2,
  ],
  [
    'a component with a type of its own',
    'const Shop = (() => {\n  return 1\n}) satisfies Page\ntype Props = Parameters<typeof Shop>\nexport default Shop as Page',
    2,
  ],
  [
    'a component that gets a name for the tools',
    "export function Shop() {\n  return 1\n}\nShop.displayName = 'Shop'",
    2,
  ],
  [
    'a component that another one of the file draws',
    'export default function Shop() {\n  return <Row />\n}\nfunction Row() {\n  return 1\n}',
    5,
  ],
  [
    'a component of a file that calls something else as it loads',
    "const inter = Inter({ subsets: ['latin'] })\nexport default function Layout() {\n  return inter.className\n}",
    3,
  ],
  [
    'a default export without a name',
    'export const dynamic = read()\nexport default async () => {\n  return 1\n}',
    3,
  ],
  [
    'an overloaded function',
    'export function read(id: string): string\nexport function read(id: number): string\nexport function read(id: unknown) {\n  return String(id)\n}',
    4,
  ],
] as const)
  // Value: protects=the quick start of a run that explains a component, where most stops stand; fails_when=an export, a type or a call of something else counts as a way into it, so the first compile of its page takes about five times as long; no_claim=what the halts cost
  test(`a line inside ${what} runs with a render, not with the load`, () => {
    // Act
    const mayRun = mayRunWhileLoading(text, 'app/shop/page.tsx', line)

    // Assert
    assert.equal(mayRun, false)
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
  [
    'a function that an object holds as its iterator, by its name',
    'function* iterator() {\n  yield 1\n}\nconst items = { [Symbol.iterator]: iterator }\nexport const values = [...items]',
    'lib/items.ts',
    2,
  ],
  [
    'a function that the file hands on by its name',
    'const load = async () => {\n  return [1]\n}\nexport const orders = cache(load)',
    'lib/orders.ts',
    2,
  ],
  [
    'a function that one uses which the file calls as it loads',
    'export const rows = list()\nfunction list() {\n  return [row()]\n}\nfunction row() {\n  return 1\n}',
    'lib/rows.ts',
    6,
  ],
  [
    'a component whose element the file makes as it loads',
    'function Mark() {\n  return 1\n}\nexport const mark = <Mark />',
    'lib/mark.tsx',
    2,
  ],
  [
    'a component that the file wraps as it exports it',
    'function Shop() {\n  return 1\n}\nexport default memo(Shop)',
    'app/shop/page.tsx',
    2,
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
