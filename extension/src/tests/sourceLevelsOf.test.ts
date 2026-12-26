import assert from 'node:assert/strict'
import { test } from 'node:test'

import { sourceLevelsOf } from '../utils/sourceLevelsOf'

/** Each line behind its level, so an expectation shows the code it speaks of. */
const leveled = (lines: string[], path: string): string[] => {
  const { levels } = sourceLevelsOf(lines, path)
  return lines.map((line, index) => `${levels[index]} ${line}`)
}

// Protects: the reader who takes the first level for the list of what a file offers, and the second for what it calls. Fails when a name, a call or the statement around a call is shown too late, or a line that only calculates is shown too early.
test('a TypeScript file shows its names first, then its calls and results with the statements around them, then everything', () => {
  // Act
  const lines = leveled(
    [
      "import { load } from './load'",
      '',
      'export const LIMIT = 3',
      'type Row = {',
      '  id: string',
      '}',
      'interface Reader {',
      '  read(id: string): Row',
      '}',
      'export async function first(',
      '  id: string,',
      ') {',
      '  const name = id.trim()',
      '  if (name) {',
      '    const row = await load(name)',
      '    log = String(row)',
      '    return row',
      '  }',
      '  tell(name)',
      '}',
      'const tell = (name: string) =>',
      '  write(name.length)',
    ],
    'src/a.ts',
  )

  // Assert
  assert.deepEqual(lines, [
    "3 import { load } from './load'",
    '3 ',
    '1 export const LIMIT = 3',
    '1 type Row = {',
    '3   id: string',
    '3 }',
    '1 interface Reader {',
    '3   read(id: string): Row',
    '3 }',
    '1 export async function first(',
    '2   id: string,',
    '2 ) {',
    '3   const name = id.trim()',
    '2   if (name) {',
    '2     const row = await load(name)',
    '3     log = String(row)',
    '2     return row',
    '3   }',
    '2   tell(name)',
    '3 }',
    '1 const tell = (name: string) =>',
    '2   write(name.length)',
  ])
})

// Protects: the reader of a React component. Fails when a handler given to a hook has no name, a tag of the page counts as a call, or a list that is made of rows counts as a function.
test('in a component a handler has a name and a child component is a call, while tags and lists are neither', () => {
  // Act
  const lines = leveled(
    [
      "import { Table } from './table'",
      'export default function Page({ rows }) {',
      '  const send = useCallback(() => {',
      '    save(rows)',
      '  }, [])',
      '  const names = rows.map((row) => {',
      '    const { name } = row',
      '    return name',
      '  })',
      '  return (',
      '    <main onClick={send}>',
      '      <Table names={names} />',
      '    </main>',
      '  )',
      '}',
    ],
    'app/page.tsx',
  )

  // Assert
  assert.deepEqual(lines, [
    "3 import { Table } from './table'",
    '1 export default function Page({ rows }) {',
    '1   const send = useCallback(() => {',
    '2     save(rows)',
    '3   }, [])',
    '2   const names = rows.map((row) => {',
    '3     const { name } = row',
    '2     return name',
    '3   })',
    '2   return (',
    '3     <main onClick={send}>',
    '2       <Table names={names} />',
    '3     </main>',
    '3   )',
    '3 }',
  ])
})

// Protects: the reader of a class or a slice, whose methods stand inside another statement. Fails when a method is shown without the class or the object it belongs to.
test('a name inside a class or an object brings the lines it stands in', () => {
  // Act
  const lines = leveled(
    [
      'export class Bell {',
      '  tone = 440',
      '  ring() {',
      '    this.sound(this.tone)',
      '  }',
      '}',
      'const slice = createSlice({',
      "  name: 'bell',",
      '  reducers: {',
      '    quiet: (state) => {',
      '      state.tone = 0',
      '    },',
      '  },',
      '})',
    ],
    'src/bell.ts',
  )

  // Assert
  assert.deepEqual(lines, [
    '1 export class Bell {',
    '3   tone = 440',
    '1   ring() {',
    '3     this.sound(this.tone)',
    '3   }',
    '3 }',
    '1 const slice = createSlice({',
    "3   name: 'bell',",
    '1   reducers: {',
    '1     quiet: (state) => {',
    '3       state.tone = 0',
    '3     },',
    '3   },',
    '3 })',
  ])
})

// Protects: the reader of a Python file, whose structure is its indentation. Fails when a method loses its class, or a word of the language counts as a call.
test('a Python file is read by its indentation', () => {
  // Act
  const lines = leveled(
    [
      'from bells import ring',
      '',
      'class Door:',
      '    def open(self, who):',
      '        size = len(who)',
      '        for name in who:',
      '            ring(name)',
      '        return size',
    ],
    'door.py',
  )

  // Assert
  assert.deepEqual(lines, [
    '3 from bells import ring',
    '3 ',
    '1 class Door:',
    '1     def open(self, who):',
    '3         size = len(who)',
    '2         for name in who:',
    '2             ring(name)',
    '2         return size',
  ])
})

// Protects: the reader of a project in another language. Fails when a case of a match, a closure behind a call, an empty struct or an attribute is taken for something with a name.
test('Rust, Swift, Go and shell code show their functions and types, and nothing that only looks like one', () => {
  // Act
  const names = {
    rust: sourceLevelsOf(
      [
        '#[derive(Clone)]',
        'pub(crate) struct Door {',
        '    open: bool,',
        '}',
        'impl Door {',
        '    fn state(&self) -> &str {',
        '        match self.open {',
        '            true => "open",',
        '            false => { "shut" }',
        '        }',
        '    }',
        '}',
      ],
      'src/door.rs',
    ).names,
    swift: sourceLevelsOf(
      [
        'struct Panel: View {',
        '  var body: some View {',
        '    VStack(spacing: 4) {',
        '      row()',
        '    }',
        '  }',
        '  private func row() -> some View {',
        '    Text("a")',
        '  }',
        '}',
      ],
      'Panel.swift',
    ).names,
    go: sourceLevelsOf(
      [
        'type door struct {',
        '\tdone chan struct{}',
        '}',
        'func (d *door) shut() {',
        '\tclose(d.done)',
        '}',
      ],
      'door.go',
    ).names,
    shell: sourceLevelsOf(
      ['ring() {', '  echo "$1"', '}', 'ring "front"'],
      'bell.sh',
    ),
  }

  // Assert
  assert.deepEqual(names, {
    rust: [2, 5, 6],
    swift: [1, 2, 7],
    go: [1, 4],
    // The last line calls the function without brackets.
    shell: { isRead: true, levels: [1, 3, 3, 2], names: [1] },
  })
})

// Protects: the reader of a file whose heads do not fit on one line, as Prettier, rustfmt and the style of PHP write them. Fails when the first level shows a brace alone and not the class or the function it opens.
test('a class, an interface and a function are names, however their heads are broken', () => {
  // Act
  const script = leveled(
    [
      'export class Rows',
      '  extends Base<Row>',
      '  implements Store<Row>',
      '{',
      '  find(id: string) {',
      '    return this.load(id)',
      '  }',
      '}',
      'interface Props extends React.ComponentProps<Row> {',
      '  size: number',
      '}',
    ],
    'src/rows.tsx',
  )
  const names = {
    rust: sourceLevelsOf(
      [
        'pub fn walk<F>(paths: &[Path], visit: F) -> usize',
        'where',
        '    F: Fn(&Path) -> bool,',
        '{',
        '    count(paths)',
        '}',
      ],
      'src/walk.rs',
    ).names,
    php: sourceLevelsOf(
      [
        '<?php',
        'final class Dock extends Base',
        '{',
        '    public function ring(Ship $ship): bool',
        '    {',
        '        return true;',
        '    }',
        '}',
      ],
      'src/Dock.php',
    ).names,
    swift: sourceLevelsOf(
      ['static func settle(raw: Row,', '  now: Date)', '  -> Row? {', '}'],
      'Rows.swift',
    ).names,
    c: sourceLevelsOf(
      ['static int count(int n)', '{', '    return n;', '}'],
      'count.c',
    ).names,
  }

  // Assert
  assert.deepEqual(script, [
    '1 export class Rows',
    '2   extends Base<Row>',
    '2   implements Store<Row>',
    '2 {',
    '1   find(id: string) {',
    '2     return this.load(id)',
    '3   }',
    '3 }',
    '1 interface Props extends React.ComponentProps<Row> {',
    '3   size: number',
    '3 }',
  ])
  assert.deepEqual(names, { rust: [1], php: [2, 4], swift: [1], c: [1] })
})

// Protects: the reader who takes the first level for what a file offers. Fails when code in a comment or a text, an old version or an example, is shown as a name.
test('code in a comment or a text is no name', () => {
  // Act
  const names = {
    script: sourceLevelsOf(
      [
        '/*',
        'export const OLD_LIMIT = 3',
        '*/',
        'const template = `',
        'export const fake = 1',
        '`',
        'function real() {}',
      ],
      'src/a.ts',
    ).names,
    python: sourceLevelsOf(
      [
        '"""Helpers.',
        'class names are written in capitals',
        '"""',
        'def real():',
        '    """',
        '    def example(): is no function',
        '    """',
      ],
      'a.py',
    ).names,
    ruby: sourceLevelsOf(
      ['=begin', 'class Old', '=end', 'class Real', 'end'],
      'a.rb',
    ).names,
  }

  // Assert
  assert.deepEqual(names, { script: [7], python: [4], ruby: [4] })
})

// Protects: the chat that says what a module gives to others. Fails when an exported value that is taken apart, a default export or a type without braces has no line a sentence can stand at.
test('every value a module exports and every type it declares is a name', () => {
  // Act
  const { names } = sourceLevelsOf(
    [
      'const slice = createSlice({ name })',
      'export const { login, logout } = slice.actions',
      "type Keys = 'a' | 'b'",
      'export default connect(slice)',
      'const count = 3',
    ],
    'src/a.ts',
  )

  // Assert
  assert.deepEqual(names, [2, 3, 4])
})

// Protects: the reader of branches. Fails when a call is shown without the branch it stands in, or with every line of the other one.
test('a call in a branch brings the head of its branch', () => {
  // Act
  const lines = leveled(
    [
      'function pay(user) {',
      '  if (user.isNew) {',
      '    count = 1',
      '  } else {',
      '    charge(user)',
      '  }',
      '  switch (user.kind) {',
      "    case 'guest':",
      '      greet(user)',
      '      break',
      '  }',
      '  try {',
      '    count = 2',
      '  } catch {',
      '    throw new Fault()',
      '  }',
      '}',
    ],
    'src/pay.ts',
  )

  // Assert
  assert.deepEqual(lines, [
    '1 function pay(user) {',
    '2   if (user.isNew) {',
    '3     count = 1',
    '2   } else {',
    '2     charge(user)',
    '3   }',
    '2   switch (user.kind) {',
    "2     case 'guest':",
    '2       greet(user)',
    '3       break',
    '3   }',
    '2   try {',
    '3     count = 2',
    '2   } catch {',
    '2     throw new Fault()',
    '3   }',
    '3 }',
  ])
})
