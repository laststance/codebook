import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceFlowOf } from '../utils/sourceFlowOf'

/** The function of each line, by the line it begins on and its name; `-` for a line outside every function. */
const functionsOf = (lines: string[], path: string): string[] => {
  const flow = sourceFlowOf(lines, path)
  return lines.map((_line, index) => {
    const found = flow.functionAt(index + 1)
    return found ? `${found.firstLine} ${found.name ?? '?'}` : '-'
  })
}

// Value: protects=the reader of a tour: two lines count as one call only when they run in one function; fails_when=a block of an `if`, a type, an object or a bracket in a text is taken for a function, or a method, an arrow function or parameters over several lines are not recognised; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:230); seam=none (the real tokens)
test('the function a line runs in is told by the tokens of TypeScript, not by its brackets', () => {
  // Act
  const functions = functionsOf(
    [
      'export default async function Page({',
      '  query,',
      '}: { query: string }) {',
      '  const send = useCallback((term: string) => {',
      "    if (term !== '{') {",
      '      replace(term)',
      '    }',
      '  }, [])',
      '  const options = { a: 1 }',
      '  return send',
      '}',
      'export const config = {',
      '  authorized({ auth }): boolean {',
      '    return auth',
      '  },',
      '}',
    ],
    'app/page.tsx',
  )

  // Assert
  assert.deepEqual(functions, [
    '-',
    '-',
    '-',
    '1 Page',
    '4 send',
    '4 send',
    '4 send',
    '4 send',
    '1 Page',
    '1 Page',
    '1 Page',
    '-',
    '-',
    '13 authorized',
    '13 authorized',
    '-',
  ])
})

// Value: protects=the same reader in the other languages of a Wiki; fails_when=a function of Rust, Swift, Go, shell or Python is not recognised or an arm of a match is taken for one; why_new=Cycle 0198; seam=none (the real tokens)
test('the function a line runs in is told in Rust, Swift, Go, shell and Python', () => {
  // Act
  const functions = [
    functionsOf(
      [
        'fn run(x: i32) -> Result<(), E> {',
        '  match x {',
        '    1 => {',
        '      go()',
        '    }',
        '  }',
        '}',
      ],
      'src/main.rs',
    )[3],
    functionsOf(
      [
        'func open(_ door: Door) throws -> Bool {',
        '  guard door.isShut else { return true }',
        '}',
      ],
      'Sources/Door.swift',
    )[1],
    functionsOf(
      ['func (s *Server) Handle(w Writer) error {', '  return nil', '}'],
      'server.go',
    )[1],
    functionsOf(['build() {', '  return 1', '}'], 'scripts/dw')[1],
    functionsOf(
      [
        'class A:',
        '    def load(self):',
        '        if self.a:',
        '            return 1',
      ],
      'a.py',
    )[3],
  ]

  // Assert
  assert.deepEqual(functions, [
    '1 run',
    '1 open',
    '1 Handle',
    '1 build',
    '2 load',
  ])
})

// Value: protects=the reader of a tour: a line that ended its function is known as one; fails_when=a bracket or a word in a text or a comment decides, a property or a method named return counts, or a return over several lines ends too early; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:230); seam=none (the real tokens)
test('a return and a throw are found where they are statements, with the lines they reach', () => {
  // Arrange
  const lines = [
    'function work(rows) {',
    "  const text = 'return {'",
    '  // return early',
    '  const options = { return: 1 }',
    '  rows.map((row) => { return row })',
    "  return '{';",
    '  return rows.map((row) => ({',
    '    ...row,',
    '  }))',
    '  return rows',
    '    .length',
    '  throw stop',
    '  rows.return(1)',
    '}',
  ]
  const flow = sourceFlowOf(lines, 'src/work.ts')

  // Act
  const exits = lines.map((line, index) => {
    const exit = flow.exitIn({ line: index + 1, has: line.trim() })
    return exit ? `${exit.line}-${exit.lastLine}` : '-'
  })

  // Assert
  assert.deepEqual(exits, [
    '-',
    '-',
    '-',
    '-',
    '-',
    '6-6',
    '7-9',
    '-',
    '-',
    '10-11',
    '-',
    '12-12',
    '-',
    '-',
  ])
})

// Value: protects=the author of a tour whose path passes a guard, and the reader of one that does not; fails_when=a guard whose return the author cited lets the path go on, one whose condition alone is cited ends it, or a lit return below its condition counts as passed; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:236); seam=none (the real tokens)
test('a guard ends its function only where the cited piece reaches its return', () => {
  // Arrange
  const flow = sourceFlowOf(
    [
      'function load(user) {',
      '  if (!user) return null',
      '  if (!user.name) {',
      '    return undefined',
      '  }',
      '  log(user)',
      '  if (user.isOld) return 0',
      '  return user.name',
      '}',
    ],
    'src/load.ts',
  )

  // Act
  const ends = [
    flow.exitIn({ line: 2, has: 'if (!user)' }),
    flow.exitIn({ line: 2, has: 'if (!user) return null' }),
    flow.exitIn({ line: 2, has: 'return null' }),
    flow.exitIn({ line: 3, has: 'if (!user.name) {' }),
    flow.exitIn({ line: 3, endLine: 5, has: 'if (!user.name) {' }),
    flow.exitIn({ line: 6, endLine: 7, has: 'log(user)' }),
  ].map((exit) => exit?.line)

  // Assert
  assert.deepEqual(ends, [undefined, 2, 2, undefined, 4, 7])
})

// Value: protects=the reader of a tour that enters a function again; fails_when=the declaration of a function, its name in a text or another function counts as its call, or the call by an element does not; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:236); seam=none (the real tokens)
test('a cited line calls a function when it writes its name with brackets or as an element', () => {
  // Arrange
  const lines = [
    'function Row(props) {',
    '  return Row.name',
    '}',
    'const a = Row({ id: 1 })',
    'const b = <Row id={1} />',
    "const c = 'Row(1)'",
    'const d = [Row]',
  ]
  const flow = sourceFlowOf(lines, 'src/row.tsx')

  // Act
  const calls = lines.map((line, index) =>
    flow.isCallIn({ line: index + 1, has: line }, 'Row'),
  )

  // Assert
  assert.deepEqual(calls, [false, false, false, true, true, false, false])
})

// Value: protects=the reader of a Decision Table: yes and no are not swapped where the line itself tells; fails_when=a negation is read the wrong way round, or a condition that is only part of the line's, or a line with two returns, is judged; why_new=outside review of Cycle 0198 (P1, explainer-patterns.mjs:178); seam=none (the real tokens)
test('a line tells what the piece of its own condition has to be for its return, and nothing about any other piece', () => {
  // Arrange
  const typescript = sourceFlowOf(
    [
      'function may(user, isOk) {',
      '  if (isOk) return 1',
      '  if (!(user)) { return 2 }',
      '  if (user && isOk) return 3',
      '  if (isOk) return 4; else return 5',
      '  return 6',
      '}',
    ],
    'src/may.ts',
  )
  const swift = sourceFlowOf(
    ['func may() {', '  guard isOk else { return }', '}'],
    'may.swift',
  )

  // Act
  const needed = [
    typescript.truthNeededBy({ line: 2, has: 'return 1' }, 'isOk'),
    typescript.truthNeededBy({ line: 2, has: 'if (isOk)' }, 'isOk'),
    typescript.truthNeededBy({ line: 3, has: 'return 2' }, 'user'),
    typescript.truthNeededBy({ line: 3, has: 'return 2' }, '!user'),
    typescript.truthNeededBy({ line: 4, has: 'return 3' }, 'isOk'),
    typescript.truthNeededBy({ line: 5, has: 'return 5' }, 'isOk'),
    typescript.truthNeededBy({ line: 6, has: 'return 6' }, 'isOk'),
    swift.truthNeededBy({ line: 2, has: 'return' }, 'isOk'),
  ]

  // Assert
  assert.deepEqual(needed, [
    true,
    undefined,
    false,
    true,
    undefined,
    undefined,
    undefined,
    false,
  ])
})

// Value: protects=the reader of a tour through a function with functions in it: a return of the inner one ends that one alone; fails_when=a type or an object written in braces hides where an inner function begins, or an object behind a call is taken for a function; why_new=review of 0.2.196 (functionBodiesOf.ts:48); seam=none (the real tokens)
test('an inner function is known whatever type it returns, and an object behind a call is none', () => {
  // Act
  const typescript = functionsOf(
    [
      'export function createStore(cache) {',
      '  function read(id: string): { value: number } {',
      '    return cache.get(id)',
      '  }',
      '  async function load(): Promise<{ value: number }> {',
      '    return cache.first',
      '  }',
      '  async function find(): Promise<',
      '    { value: number } | undefined',
      '  > {',
      '    return cache.last',
      '  }',
      '  send(urlOf(cache), {',
      '    body: 1,',
      '  })',
      '  return {',
      '    match<T>(path: T) {',
      '      return path',
      '    },',
      '  }',
      '}',
    ],
    'src/store.ts',
  )
  const rust = functionsOf(
    [
      'fn serve(x: u32) {',
      '    spawn(async move {',
      '        return;',
      '    });',
      '    let double = |y: u32| -> u32 {',
      '        return y;',
      '    };',
      '    match x {',
      '        1 | 2 => {',
      '            listen();',
      '        }',
      '    }',
      '}',
    ],
    'src/main.rs',
  )

  // Assert
  assert.deepEqual(
    [3, 6, 11, 14, 16, 18, 20].map((line) => typescript[line - 1]),
    [
      '2 read',
      '5 load',
      '8 find',
      '1 createStore',
      '1 createStore',
      '17 match',
      '1 createStore',
    ],
  )
  assert.deepEqual(
    [3, 5, 6, 10].map((line) => rust[line - 1]),
    ['2 ?', '1 serve', '5 double', '1 serve'],
  )
})

// Value: protects=the author of a true tour in a language or a layout this reader knows little of: it says nothing instead of something wrong; fails_when=a return inside a brace nobody can read ends the function around it; why_new=review of 0.2.196 (functionBodiesOf.ts:125); seam=none (the real tokens)
test('a return inside a brace the reader cannot read ends no function it knows', () => {
  // Arrange
  const flow = sourceFlowOf(
    [
      'int load(int x) {',
      '  run(x)',
      '  {',
      '    return 1;',
      '  }',
      '  return 2;',
      '}',
    ],
    'src/load.c',
  )

  // Act
  const ends = [
    flow.exitIn({ line: 4, has: 'return 1' }),
    flow.exitIn({ line: 6, has: 'return 2' }),
  ].map((exit) => exit?.line)

  // Assert
  assert.deepEqual(ends, [undefined, 6])
})

// Value: protects=the reader of a tour that passes a shell check, and of one that enters a function again by a call with types; fails_when=`|| { …; return 1; }` ends the function although its command went well, or a call with the types it is given is none; why_new=review of 0.2.196 (sourceFlowOf.ts:134); seam=none (the real tokens)
test('a group behind || ends its function only where the cited piece reaches it, and a call may carry types', () => {
  // Arrange
  const shell = sourceFlowOf(
    [
      'save() {',
      '  mkdir -p "$dir" || { echo "no folder"; return 1; }',
      '  cp note "$dir"',
      '}',
    ],
    'bin/save.sh',
  )
  const calls = sourceFlowOf(
    ['load<User>(id)', 'load::<User>(id)', 'if (load < most) run(id)'],
    'src/a.ts',
  )

  // Act
  const ends = ['mkdir -p', 'return 1'].map(
    (has) => shell.exitIn({ line: 2, has })?.line,
  )
  const isCall = [1, 2, 3].map((line) =>
    calls.isCallIn({ line, has: 'load' }, 'load'),
  )

  // Assert
  assert.deepEqual(ends, [undefined, 2])
  assert.deepEqual(isCall, [true, true, false])
})

// Value: protects=the reader of a tour through a failure in Python and Ruby: which lines can follow is told by the indentation; fails_when=the `else` of a `try`, which runs without an error, follows one, or a `retry` or a loop does not lead back into the block; why_new=review of 0.2.196 (explainer-patterns.mjs:308); seam=none (the real lines)
test('behind a caught error a function goes on after the try, and in its block only where a loop or a retry begins it again', () => {
  // Arrange
  const python = [
    'def save(note):',
    '    try:',
    '        raise stop',
    '    except Stop:',
    '        report()',
    '    else:',
    '        send()',
    '    finally:',
    '        close()',
    '    log()',
  ]
  const looped = [
    'def save(notes):',
    '    for note in notes:',
    ...python.slice(1, 5).map((line) => `    ${line}`),
  ]
  const ruby = [
    'def save(note)',
    '  begin',
    '    raise stop',
    '  rescue Stop',
    '    wait',
    '    retry if again',
    '  end',
    'end',
  ]
  const handlersAt = (lines: string[], path: string, line: number) =>
    sourceFlowOf(lines, path).exitIn({ line, has: 'raise stop' })?.handlers

  // Act
  const caught = handlersAt(python, 'src/save.py', 3)?.find(
    ({ firstLine }) => firstLine === 4,
  )
  const repeats = [
    handlersAt(python, 'src/save.py', 3),
    handlersAt(looped, 'src/save.py', 4),
    handlersAt(ruby, 'lib/save.rb', 3),
  ].map((handlers) => handlers?.some((handler) => handler.repeats))

  // Assert
  assert.deepEqual(
    caught?.goesOn.map(({ firstLine, lastLine }) => [firstLine, lastLine]),
    [
      [4, 5],
      [8, 9],
      [10, Infinity],
    ],
  )
  assert.deepEqual(repeats, [false, true, true])
})

// Value: protects=the author of a tour through a function written on one line; fails_when=the whole line of a declaration hides the call behind it, or the declaration itself counts as a call; why_new=hosted review of 0.2.196 (sourceFlowOf.ts:286); seam=none (the real tokens)
test('a function written on one line is called where it calls itself, and its declaration alone is no call', () => {
  // Arrange
  const lines = [
    'function work(n) { if (n) work(n - 1) }',
    'function rest(n) { return n }',
  ]
  const flow = sourceFlowOf(lines, 'src/work.ts')
  const recursive = { line: 1, has: 'work(n - 1)' }
  const plain = { line: 2, has: 'function rest' }

  // Act
  const calls = [
    flow.isCallIn(recursive, 'work'),
    flow.isOwnCallIn(recursive, 'work'),
    flow.isCallIn(plain, 'rest'),
    flow.isOwnCallIn(plain, 'rest'),
  ]

  // Assert
  assert.deepEqual(calls, [true, true, false, false])
})

// Value: protects=the reader of a tour through `work` that calls `queue.work()`, and the author of one that calls itself by an arrow or a joined text; fails_when=white space or a comment beside the dot makes the queue's function the same one, `this` on the line before belongs to another, or a sign that only looks like a member access does; why_new=hosted review of 0.2.196 (sourceFlowOf.ts:303); seam=none (the real tokens)
test('what a called name belongs to is found over white space, comments and lines, by the signs of its language', () => {
  // Arrange
  const isOwn = (path: string, ...call: string[]): boolean =>
    sourceFlowOf(['function work() {', ...call, '}'], path).isOwnCallIn(
      { line: 2, endLine: 1 + call.length, has: 'work' },
      'work',
    )

  // Act
  const others = [
    isOwn('src/a.ts', 'queue . work()'),
    isOwn('src/a.ts', 'queue./* the next one */work()'),
    isOwn('src/a.ts', 'queue', '  ?.work()'),
    isOwn('src/a.ts', 'load().work()'),
    isOwn('src/a.rs', 'Queue :: work()'),
    isOwn('src/a.php', '$queue -> work()'),
  ]
  const own = [
    isOwn('src/a.ts', 'work()'),
    isOwn('src/a.ts', 'this.work()'),
    isOwn('src/a.ts', 'this', '  .work()'),
    isOwn('src/a.ts', 'sum(... work())'),
    isOwn('src/a.ts', 'isDone ? 0 : work()'),
    isOwn('src/a.php', '$this -> work()'),
    // Here the dot joins two texts, and the arrow leads to what a lambda answers.
    isOwn('src/a.php', '$name . work()'),
    isOwn('src/A.java', 'rows.map(row->work(row))'),
  ]

  // Assert
  assert.deepEqual(others, [false, false, false, false, false, false])
  assert.deepEqual(own, [true, true, true, true, true, true, true, true])
})

// Value: protects=the author of a right table row whose condition begins with a negation; fails_when=`!!a || b` is read as the opposite of `!a || b`, so the right row is refused, or a doubled negation of a whole expression is no longer understood; why_new=hosted review of 0.2.196 (truthOfPiece.ts:33); seam=none (the real tokens)
test('a negation turns a condition round only when it holds for all of it', () => {
  // Arrange
  const neededBy = (condition: string, piece: string) =>
    sourceFlowOf(
      ['function may(a, b) {', `  if (${condition}) return 1`, '}'],
      'src/may.ts',
    ).truthNeededBy({ line: 2, has: 'return 1' }, piece)

  // Act
  const partly = [
    neededBy('!!a || b', '!a || b'),
    neededBy('!a || b', 'a || b'),
  ]
  const whole = [
    neededBy('!!a', 'a'),
    neededBy('!!a', '!a'),
    neededBy('!(a || b)', 'a || b'),
    neededBy('!!(a || b)', 'a || b'),
    neededBy("!a.has(')')", "a.has(')')"),
  ]

  // Assert
  assert.deepEqual(partly, [undefined, undefined])
  assert.deepEqual(whole, [true, false, false, true, false])
})

// Value: protects=the reader of a table whose condition compares a text; fails_when=two texts that differ in their white space count as one condition, or white space between the words of the code tells two apart; why_new=hosted review of 0.2.196 (truthOfPiece.ts:62); seam=none (the real tokens)
test('white space inside a text tells two conditions apart, and between the words of the code it does not', () => {
  // Arrange
  const neededBy = (condition: string, piece: string) =>
    sourceFlowOf(
      ['function may(kind) {', `  if (${condition}) return 1`, '}'],
      'src/may.ts',
    ).truthNeededBy({ line: 2, has: 'return 1' }, piece)

  // Act
  const needed = [
    neededBy('kind === "a  b"', 'kind === "a b"'),
    neededBy('kind === `a  b`', 'kind === `a b`'),
    neededBy('/a  b/.test(kind)', '/a b/.test(kind)'),
    neededBy('kind === "a  b"', 'kind  ===   "a  b"'),
    neededBy('kind  ===  1', 'kind === 1'),
  ]

  // Assert
  assert.deepEqual(needed, [undefined, undefined, undefined, true, true])
})

// Value: protects=the reader of a tour through code whose braces stand on their own lines, as in every PHP project; fails_when=such a function is unknown, so nothing behind its return is refused, or an arrow function is taken for a part of the function around it; why_new=hosted review of 0.2.196 (functionBodiesOf.ts:84); seam=none (the real tokens)
test('a function whose brace stands on the next line is known with its returns', () => {
  // Arrange
  const typescript = [
    'export function load(): Row',
    '{',
    '  const send = (row) =>',
    '  {',
    '    log(row)',
    '  }',
    '  return send(1)',
    '}',
  ]
  const php = [
    'class Door',
    '{',
    '    public function open(int $angle): bool // turns it',
    '    {',
    '        return true;',
    '    }',
    '}',
  ]

  // Act
  const functions = [
    functionsOf(typescript, 'src/load.ts'),
    functionsOf(php, 'src/Door.php'),
  ]
  const ends = [
    sourceFlowOf(typescript, 'src/load.ts').exitIn({ line: 7, has: 'return' }),
    sourceFlowOf(php, 'src/Door.php').exitIn({ line: 5, has: 'return' }),
  ].map((exit) => exit?.line)

  // Assert
  assert.deepEqual(functions, [
    ['-', '-', '1 load', '1 load', '3 send', '3 send', '1 load', '1 load'],
    ['-', '-', '-', '-', '3 open', '3 open', '-'],
  ])
  assert.deepEqual(ends, [7, 5])
})

// Value: protects=the author of a true tour through a block that begins its line behind a finished statement; fails_when=the statement before the block is taken for the head of a function, so the block's return ends no longer the function around it or a function nobody wrote; why_new=hosted review of 0.2.196 (functionBodiesOf.ts:84), the case the rule for a brace on its own line protects; seam=none (the real tokens)
test('a block or an object that begins its line behind a statement or an argument opens no function', () => {
  // Arrange
  const functionOfBlockBehind = (...statement: string[]) =>
    functionsOf(
      ['function load(x) {', ...statement, '  {', '    log(x)', '  }', '}'],
      'src/load.js',
    )[2 + statement.length]

  // Act
  const blocks = [
    functionOfBlockBehind('  run(x)'),
    functionOfBlockBehind('  fn(x)'),
    functionOfBlockBehind('  func.call(x)'),
    functionOfBlockBehind('  run(function () { return 1 })'),
    functionOfBlockBehind('  const run = function () { return 1 }'),
    functionOfBlockBehind('  let stop = (): void => {}'),
    // Words of a page can speak of a function.
    functionOfBlockBehind('  return <p>The function load (x) is'),
    functionOfBlockBehind('  function read(): Row { return 1 }'),
    functionOfBlockBehind('  run(x);'),
  ]
  const inArgument = functionsOf(
    [
      'function load(x) {',
      '  close(',
      '    x ? undefined : (): Promise<void> => stop(),',
      '    {',
      '      retried: x,',
      '    },',
      '  )',
      '}',
    ],
    'src/load.ts',
  )[4]
  // What `=` gives is the whole function, so the brace begins the lambda of that call.
  const inLambda = functionsOf(
    ['fun load(x: Int): Int = read(x)', '{', '  log(1)', '}'],
    'src/Load.kt',
  )[2]

  // Assert
  assert.deepEqual(blocks, [
    '-',
    '-',
    '-',
    '-',
    '1 load',
    '1 load',
    '-',
    '-',
    '1 load',
  ])
  assert.equal(inArgument, '1 load')
  assert.equal(inLambda, '2 ?')
})

// Value: protects=the author of a true tour that leaves a function and then cites a method written in it; fails_when=a method whose brace stands on the next line behind the type it returns is read as a part of the function around it, so its lines count as lines behind that function's return; why_new=found while fixing the hosted review of 0.2.196 (functionBodiesOf.ts:84) by a comparison with the TypeScript compiler; seam=none (the real tokens)
test('a method whose brace stands on the next line is no part of the function around it', () => {
  // Arrange
  const functionInMethod = (...head: string[]) =>
    functionsOf(
      [
        'function createStore() {',
        '  return {',
        ...head,
        '    {',
        '      log(1)',
        '    },',
        '  }',
        '}',
      ],
      'src/store.ts',
    )[3 + head.length]

  // Act
  const functions = [
    functionInMethod('    async load(): Promise<Row>'),
    functionInMethod('    load(): { value: number }'),
    functionInMethod(
      '    load(',
      '      id: string,',
      '    ): Promise<{ id: string }>',
    ),
    functionInMethod('    load(id: string)'),
  ]

  // Assert
  assert.deepEqual(functions, ['-', '-', '-', '-'])
})
