import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { LineOrder, PieceLines } from '../utils/lineOrder'
import { lineOrderOf } from '../utils/lineOrderOf'
import { sourceFlowOf } from '../utils/sourceFlowOf'

/** What the source shows about two pieces: `free`, `open`, or why they are bound. */
const orderIn = (
  path: string,
  lines: readonly string[],
  [earlier, later]: readonly [PieceLines, PieceLines] = [
    { line: 2 },
    { line: 3 },
  ],
): string => {
  const order: LineOrder = lineOrderOf(lines, path, {
    flow: sourceFlowOf(lines, path),
    isHidden: (written) => written.includes('horn'),
  }).between(earlier, later)
  return order.kind === 'bound' ? order.because : order.kind
}
/** The same for the lines 2 and 3 of a function of TypeScript. */
const orderOf = (...body: string[]): string =>
  orderIn('src/a.tsx', ['async function* f(user, rows, house) {', ...body, '}'])

// Value: protects=the learner whose other order is right, without a reason the author has to give; fails_when=two values that nothing connects are called open, or a word of a text, a type or a page counts as a name; why_new=review of Cycle 0211 (finding on `anyOrder`); seam=none
test('two lines are free when neither calls anything the other could meet and neither touches what the other sets', () => {
  // Act / Assert
  assert.equal(orderOf('const a = 1', 'const b = rows'), 'free')
  assert.equal(
    orderOf('const status = 1', 'const p = <p title="status">status</p>'),
    'free',
  )
  assert.equal(orderOf('const limit = 5', 'await load()'), 'free')
  assert.equal(
    orderOf('type Row = { user: string }', 'let one: Row | undefined'),
    'free',
  )
  assert.equal(
    orderOf('const size = house.size', 'const name = user.name'),
    'free',
  )
  assert.equal(
    orderIn('src/a.ts', [
      'class House { constructor(user) {',
      'this.a = user.a',
      'this.b = user.b',
      '} }',
    ]),
    'free',
  )
  // A function can be called above its line.
  assert.equal(orderOf('function g() {}', 'g()'), 'free')
})

// Value: protects=the learner who would be told that a proved order is wrong, and the reader who would take a guess for a fact; fails_when=two calls, a call and a value it could change, or a property behind two names is called free or bound; why_new=review of Cycle 0211 (finding on `anyOrder`); seam=none
test('two lines stay open when the source does not show what a call does or what a function reads later', () => {
  // Act / Assert
  assert.equal(orderOf('await house.doors()', 'await house.windows()'), 'open')
  assert.equal(
    orderOf('const user = load()', 'const all = rows.map((user) => user.id)'),
    'open',
  )
  assert.equal(orderOf('sort(rows)', 'const first = rows[0]'), 'open')
  assert.equal(orderOf('user.x = 1', 'const y = house.x'), 'open')
  assert.equal(orderOf('user.x = 1', 'const copy = { ...house }'), 'open')
  assert.equal(orderOf('const total = 5', 'const f = () => total'), 'open')
  assert.equal(
    orderOf('const limit = 5', 'report()', 'function report() { log(limit) }'),
    'open',
  )
  assert.equal(orderOf('yield 1', 'yield 2'), 'open')
  // Its own loop is all that such a `break` ends.
  assert.equal(
    orderOf('for (const row of rows) { if (row) break }', 'save()'),
    'open',
  )
})

// Value: protects=the learner who puts a line before the one it needs and is told that every line stands right; fails_when=a dependency through a property, a pattern, a callback, a line between, a block or an exit is not seen; why_new=review of Cycle 0211 (finding on `anyOrder`); seam=none
test('two lines are bound when one uses what the other sets, stands inside it, or can leave, and the sentence names both', () => {
  // Act / Assert
  assert.equal(
    orderOf('house.isArmed = true', 'save(house)'),
    'line 3 uses “house”, which line 2 sets',
  )
  assert.equal(
    orderOf('const { a, b: size = 1 } = load()', 'say(size)'),
    'line 3 uses “size”, which line 2 sets',
  )
  assert.equal(
    orderOf('const total = 5', 'rows.map((row) => row + total)'),
    'line 3 uses “total”, which line 2 sets',
  )
  assert.equal(
    orderOf('const old = now', 'now = next()'),
    'line 2 uses “now”, which line 3 sets',
  )
  assert.equal(
    orderOf('count += 1', 'count += 2'),
    'line 3 uses “count”, which line 2 sets',
  )
  assert.equal(
    orderOf('if (!user) throw new Error()', 'charge(user)'),
    'line 2 can end the function or a turn of its loop',
  )
  assert.equal(
    orderOf('if (user) {', 'go()', '}'),
    'line 3 stands inside what line 2 begins',
  )
  const branches = [
    'function f() {',
    'if (a) {',
    'go()',
    '} else {',
    'stop()',
    '}',
    'log()',
    '}',
  ]
  assert.equal(
    orderIn('src/a.ts', branches, [{ line: 3 }, { line: 5 }]),
    'lines 3 and 5 stand in two blocks',
  )
  assert.equal(
    orderIn('src/a.ts', branches, [{ line: 4 }, { line: 7 }]),
    'line 4 is a part of what line 2 begins',
  )
  const steps = [
    'function f() {',
    'const rows = load()',
    'const row = rows[0]',
    'say(row)',
    '}',
  ]
  assert.equal(
    orderIn('src/a.ts', steps, [{ line: 2 }, { line: 4 }]),
    'line 4 needs line 3, which needs line 2',
  )
  const exits = [
    'function f(user) {',
    'open()',
    'if (!user) return',
    'close()',
    '}',
  ]
  assert.equal(
    orderIn('src/a.ts', exits, [{ line: 2 }, { line: 4 }]),
    'line 4 needs line 3, which needs line 2',
  )
})

// Value: protects=the learner of a TypeScript project who swaps a write and its read; fails_when=a type around what gets a value turns the write into a read; why_new=outside review of the joined tree: `list!.length = 0` and `list.length` were free; seam=none
test('a type or brackets around what gets a value change nothing: the write is still one', () => {
  // Act / Assert
  assert.equal(
    orderOf('list!.length = 0', 'const size = list.length'),
    'line 3 uses “list.length”, which line 2 sets',
  )
  assert.equal(
    orderOf('(house as Any).door.isOpen = true', 'save(house.door)'),
    'line 3 uses “house.door”, which line 2 sets',
  )
  const usesTotal = 'line 3 uses “total”, which line 2 sets'
  assert.equal(orderOf('(total as number) = 5', 'say(total)'), usesTotal)
  assert.equal(orderOf('(total satisfies number) = 5', 'say(total)'), usesTotal)
  assert.equal(orderOf('total!++', 'say(total)'), usesTotal)
  assert.equal(orderOf('[total!] = rows', 'say(total)'), usesTotal)
  assert.equal(
    orderIn('src/a.ts', [
      'function f() {',
      '(<any>total) = 5',
      'say(total)',
      '}',
    ]),
    usesTotal,
  )
  // What has no name of its own is changed as well.
  assert.equal(
    orderOf('(isOpen ? doors : rows).length = 0', 'const size = rows.length'),
    'open',
  )
})

// Value: protects=the learner of a TypeScript project whose `enum`, `namespace`, `import =` or class runs code where it stands; fails_when=what one of them reads, calls or declares is passed over; why_new=outside review of the joined tree: the values of an enumeration were never read; seam=none
test('what only TypeScript or a class writes is read as the code it runs', () => {
  // Arrange
  const atTop = (one: string, two: string): string =>
    orderIn('src/a.ts', ['', one, two])
  const usesFirst = 'line 3 uses “first”, which line 2 sets'

  // Act / Assert
  assert.equal(
    atTop('const first = 1', 'enum Size { small = first }'),
    usesFirst,
  )
  assert.equal(
    atTop('const small = 1', 'enum Size { small = 1, large = small }'),
    'free',
  )
  assert.equal(
    atTop('const first = 1', 'namespace Shop { export const x = first }'),
    usesFirst,
  )
  assert.equal(
    atTop('namespace Shop { export const x = 1 }', 'say(Shop.x)'),
    'line 3 uses “Shop”, which line 2 sets',
  )
  assert.equal(
    atTop("import shop = require('./shop')", 'const a = shop'),
    'line 3 uses “shop”, which line 2 sets',
  )
  assert.equal(atTop("import shop = require('./shop')", 'load()'), 'open')
  assert.equal(atTop('const first = 1', 'export = first'), usesFirst)
  assert.equal(
    atTop('const first = 1', 'class A { static { say(first) } }'),
    usesFirst,
  )
  assert.equal(atTop('const first = 1', 'class A { [first]() {} }'), usesFirst)
  assert.equal(
    atTop('const first = 1', 'class A { constructor(@Take(first) a) {} }'),
    usesFirst,
  )
  assert.equal(atTop('const B = 1', 'const a = class B {}'), 'free')
  assert.equal(atTop('declare const first: string', 'const a = 1'), 'free')
  assert.equal(orderOf('using a = rows', 'using b = house'), 'open')
})

// Value: protects=the learner who is told that two lines are free although one property hangs on the other; fails_when=two properties of one thing count as unconnected where reading or writing one can run code, or a name another module can change counts as fixed; why_new=look for siblings of the outside review: `url.host = …` changes `url.href`; seam=none
test('a property that is written leaves another one open, except fields of a class that only hold values', () => {
  // Arrange
  const inClass = (head: string): string =>
    orderIn('src/a.ts', [
      `${head} open() {`,
      'this.count = 1',
      'const twice = this.double',
      '} }',
    ])

  // Act / Assert
  assert.equal(orderOf("url.host = 'a'", 'const all = url.href'), 'open')
  assert.equal(
    orderOf('box.style.width = wide', 'const height = page.scrollHeight'),
    'open',
  )
  assert.equal(inClass('class House {'), 'free')
  assert.equal(
    inClass('class House { get double() { return this.count * 2 }'),
    'open',
  )
  assert.equal(inClass('class House extends Home {'), 'open')
  assert.equal(
    orderIn('src/a.ts', [
      "import { count } from './count'",
      'const before = count',
      'increase()',
    ]),
    'open',
  )
})

// Value: protects=the learner of a component file and of a script the parser cannot read; fails_when=the lines of a component are counted from its script, or a file with a mistake is said to have free lines; why_new=review of Cycle 0211 (finding on `anyOrder`); seam=none
test('the scripts of a component are read at their own lines, and a script with a mistake proves no line free', () => {
  // Arrange
  const component = [
    '<template><p /></template>',
    '<script setup>',
    'const a = 1',
    'const b = a',
    '</script>',
  ]
  const lines = [{ line: 3 }, { line: 4 }] as const

  // Act / Assert
  assert.equal(
    orderIn('A.vue', component, lines),
    'line 4 uses “a”, which line 3 sets',
  )
  assert.equal(
    orderIn('src/a.ts', ['function f( {', 'const a = 1', 'const b = 2', '}']),
    'open',
  )
})

// Value: protects=the learner of a project in another language than JavaScript; fails_when=a name behind `$`, in a text, in a pattern or behind a type is not read, or a label, a closure's own name or a comment counts as one; why_new=review of Cycle 0211: `//` of Python was a comment, and no name of Bash was read; seam=none
test('in other languages a line is bound by the names its words show, and nothing is ever called free', () => {
  // Arrange
  const inFunction = (head: string, one: string, two: string): string[] => [
    head,
    one,
    two,
    '}',
  ]
  const usesRows = 'line 3 uses “rows”, which line 2 sets'

  // Act / Assert
  assert.equal(
    orderIn('a.sh', inFunction('f() {', 'rows=$(load)', 'echo "${rows}"')),
    usesRows,
  )
  assert.equal(
    orderIn('a.sh', inFunction('f() {', 'rows=$(load)', "echo '$rows' rows")),
    'open',
  )
  assert.equal(
    orderIn('a.py', [
      'def f(n):',
      '    rows, b = load(n)',
      '    print(f"{rows}")',
    ]),
    usesRows,
  )
  assert.equal(
    orderIn('a.py', [
      'def f(n):',
      '    rows = load(n)',
      '    half = 9 // rows',
    ]),
    usesRows,
  )
  assert.equal(
    orderIn('a.py', [
      'def f(n):',
      '    rows = load(n)',
      '    b = load(rows=5)  #rows',
    ]),
    'open',
  )
  assert.equal(
    orderIn(
      'a.go',
      inFunction('func f() {', 'rows, err := load()', 'say(rows)'),
    ),
    usesRows,
  )
  assert.equal(
    orderIn(
      'a.rs',
      inFunction(
        'fn f() {',
        'let (rows, b) = load();',
        'println!("{rows:?}");',
      ),
    ),
    usesRows,
  )
  assert.equal(
    orderIn(
      'a.rs',
      inFunction(
        'fn f() {',
        'let rows = load();',
        'all.map(|rows| rows.len());',
      ),
    ),
    'open',
  )
  assert.equal(
    orderIn(
      'a.swift',
      inFunction('func f() {', 'let rows = load()', 'print("\\(rows)")'),
    ),
    usesRows,
  )
  assert.equal(
    orderIn(
      'A.java',
      inFunction('void f() {', 'Map<String, Row> rows = load();', 'say(rows);'),
    ),
    usesRows,
  )
  assert.equal(
    orderIn(
      'a.php',
      inFunction('<?php function f() {', '$rows = load();', 'echo $rows;'),
    ),
    'line 3 uses “$rows”, which line 2 sets',
  )
  assert.equal(
    orderIn(
      'a.py',
      ['def f(n):', '    if not n:', '        return', '    save(n)'],
      [{ line: 2 }, { line: 4 }],
    ),
    'line 2 can end the function or a turn of its loop',
  )
  assert.equal(
    orderIn(
      'a.swift',
      inFunction('func f(x: Int?) {', 'guard let x else { return }', 'save(x)'),
    ),
    'line 2 can end the function or a turn of its loop',
  )
})

// Value: protects=the chat whose true set would be refused with a sentence that is not true; fails_when=an option of a command, a condition before a colon, an argument of an earlier value or a chain on another line counts as a name that is set; why_new=review of Cycle 0211: a false “uses” sends a chat in circles; seam=none
test('in other languages only what stands left of its own sign on its line is set', () => {
  // Act / Assert
  assert.equal(
    orderIn('a.sh', ['f() {', 'git log --format=short', 'echo "$format"', '}']),
    'open',
  )
  assert.equal(
    orderIn('a.py', ['def f(n):', '    if ready: b = 1', '    save(ready)']),
    'open',
  )
  assert.equal(
    orderIn('a.py', ['def f(n):', '    if ready: b = 1', '    save(b)']),
    'line 3 uses “b”, which line 2 sets',
  )
  assert.equal(
    orderIn('a.c', ['void f() {', 'int a = g(n), b = 2;', 'say(n);', '}']),
    'open',
  )
  assert.equal(
    orderIn(
      'a.py',
      [
        'def f(n):',
        '    if n:',
        '        n.x = 1',
        '        b = 2',
        '    say(b)',
      ],
      [{ line: 2 }, { line: 5 }],
    ),
    'line 5 uses “b”, which line 2 sets',
  )
})

// Value: protects=the learner of a project in another language whose exercise leaves the middle line out; fails_when=the first and the last of three lines that hang on each other stay open, so a reason of the author can let them change places; why_new=outside review of the joined tree: only the two lines themselves were compared; seam=none
test('in other languages a line is bound through the lines between, also when one of them stands on several lines', () => {
  // Arrange
  const first = { line: 2 }
  const rust = [
    'fn f() {',
    '    let a = 1;',
    '    let b = a + 1;',
    '    let c = b + 1;',
    '}',
  ]
  const python = [
    'def f():',
    '    a = 1',
    '    b = load(',
    '        a)',
    '    c = b',
  ]
  const shell = ['f() {', '  if x; then', '    go_on', '  fi', '  stop', '}']

  // Act / Assert
  assert.equal(
    orderIn('a.rs', rust, [first, { line: 4 }]),
    'line 4 needs line 3, which needs line 2',
  )
  assert.equal(
    orderIn('a.py', python, [first, { line: 5 }]),
    'line 5 needs line 3, which needs line 2',
  )
  assert.equal(
    orderIn('a.rs', rust.with(2, '    let b = 2;'), [first, { line: 4 }]),
    'open',
  )
  // A line that a tool wrote can be longer than any pattern may be.
  assert.equal(
    orderIn('a.py', [
      'def f(n):',
      `    if n: return [${'1, '.repeat(50_000)}]`,
      '    save(n)',
    ]),
    'line 2 can end the function or a turn of its loop',
  )
  // The block of a shell stands in no braces.
  assert.equal(
    orderIn('a.sh', shell, [first, { line: 3 }]),
    'line 3 stands inside what line 2 begins',
  )
  assert.equal(
    orderIn('a.sh', shell, [{ line: 3 }, { line: 5 }]),
    'lines 3 and 5 stand in two blocks',
  )
})

// Value: protects=a possible secret of the learner's source; fails_when=the sentence about an order says a name that repeats something hidden; why_new=the sentence is Codebook's own, so no check of the record sees it; seam=what is hidden is given
test('a name that repeats something hidden is not said', () => {
  // Act / Assert
  assert.equal(
    orderOf('const horn = load()', 'say(horn)'),
    'line 3 hangs on line 2',
  )
})
