import assert from 'node:assert/strict'
import { test } from 'node:test'

import { looseTextOf } from '../utils/looseTextOf'
import { readFigureSource } from '../wikiFigureSource'

/** A name that stands for a secret, in pieces, so that no scan takes this file for one that holds one. */
const NAME = ['pass', 'word'].join('')
/** The values a source hides, each with where no figure may show it. */
const valuesOf = (path: string, ...lines: string[]): string[] =>
  readFigureSource(lines, path)
    .guarded()
    .values.map(({ written, reach }) => `${written} | ${reach}`)

// Value: protects=a value in a setting, a script or a document, where no quote mark says where it ends; fails_when=only what stands in quotes is read, or the comment behind a value is taken as a part of it; why_new=the values of a source are listed once for all of its figures; seam=none
test('the value of a password is read in every language a project writes one in, with its signs', () => {
  // Act
  const missed = [
    ['a.sh', `DB_${NAME.toUpperCase()}=ab#1-c ./run`],
    ['a.sh', `mysql --${NAME} "ab#1-c" db`],
    ['a.sh', `X="\${DB_${NAME.toUpperCase()}:-ab#1-c}"`],
    ['a.yml', `${NAME}: ab#1-c # the local one`],
    ['a.yml', `${NAME}: >\n  ab#1-c`],
    ['a.toml', `${NAME} = "ab#1-c"`],
    ['a.json', `{ "${NAME}": "ab#1-c", "user": "x" }`],
    ['a.md', `The ${NAME} is \`ab#1-c\`.`],
    ['a.md', `Its ${NAME}: ab#1-c, on this machine.`],
    ['a.html', `<input name=${NAME} value=ab#1-c>`],
    ['a.py', `${NAME} = "ab#1-c"  # old`],
    ['a.rs', `let ${NAME}: &str = "ab#1-c";`],
    ['a.go', `${NAME} := "ab#1-c"`],
    ['a.php', `$a = ['${NAME}' => 'ab#1-c'];`],
    ['a.ts', `// ${NAME}: ab#1-c is the local one`],
    ['a.ts', `connect('user=admin ${NAME}=ab#1-c port=1')`],
  ].filter(
    ([path = '', text = '']) =>
      !valuesOf(path, ...text.split('\n')).some((value) =>
        value.startsWith('ab#1-c |'),
      ),
  )

  // Assert
  assert.deepEqual(missed, [])
})

// Value: protects=the reader of the code beside a password: what can be told from a secret stays; fails_when=a short word that is a password hides every line of the project that holds it, or a text beside the password counts as one; why_new=the search hides whole lines, and most of what they hold is no secret; seam=none
test('a password is hidden everywhere, a short one only beside another version of its file, and the texts beside it nowhere', () => {
  // Act
  const values = {
    given: valuesOf('a.ts', `const ${NAME} = 'sunflower'`),
    small: valuesOf('a.ts', `const ${NAME} = 'dev'`),
    number: valuesOf('a.py', `${NAME} = '777'`),
    shownElsewhere: valuesOf('a.ts', `const ${NAME} = 'admin'`, "is('admin')"),
    passed: valuesOf('a.ts', `connect('winter-lake', 'pin-77', ${NAME})`),
    class: valuesOf('a.tsx', `<A ${NAME}={p} className="pin-77" />`),
    label: valuesOf('a.tsx', `<A ${NAME}={p} label="winter-lake" />`),
    module: valuesOf('a.ts', `import { ${NAME} } from './winter-lake'`),
    kind: valuesOf('a.ts', `const ${NAME} = 'string'`),
  }

  // Assert
  assert.deepEqual(values, {
    given: ['sunflower | everywhere'],
    small: ['dev | versions'],
    number: ['777 | versions'],
    shownElsewhere: [],
    passed: [],
    class: [],
    label: [],
    module: [],
    kind: [],
  })
})

// Value: protects=a password that the code puts together from pieces; fails_when=only the pieces are looked for, so another file shows the whole of it; why_new=each piece is hidden by itself since the code around it stays; seam=none
test('a password written in pieces is known as a whole, too', () => {
  // Act
  const values = valuesOf('a.ts', `const ${NAME} = 'winter-' + 'lake-77'`)

  // Assert
  assert.deepEqual(values, [
    'winter- | everywhere',
    'lake-77 | everywhere',
    'winter-lake-77 | everywhere',
  ])
})

// Value: protects=the figures of a project that holds a very long hidden text, such as a key or a whole page in a string; fails_when=a pattern is built from the text and the engine refuses it, so no figure of the page can be drawn; why_new=found by a probe over this repository; seam=none
test('a hidden text of a megabyte is read and compared like any other', () => {
  // Arrange
  const long = `x-1 ${'winter lake '.repeat(100_000)}`
  const source = readFigureSource(
    [`const ${NAME} = '${long}'`, 'start()'],
    'a.ts',
  )

  // Act / Assert
  assert.deepEqual(source.shown, [`const ${NAME} = [masked]`, 'start()'])
  assert.equal(source.isRepeatedByLine(`open('${long}')`), true)
  assert.equal(source.repeatsHidden('It is fine.'), false)
})

// Value: protects=a value that code writes in pieces or with escaped characters; fails_when=a joining sign or an escape stays in the text that is compared, or a sign of the value is lost with them; why_new=each writing was a leak of its own; seam=the reading by itself
test('a text is read without what joins and escapes it, and keeps the signs that are its own', () => {
  // Act
  const joined = [
    `'ab-' + "cd"`,
    "'ab-' . 'cd'",
    "`ab-${'cd'}`",
    "'ab-',\n  'cd'",
    'ab\\u002dcd',
    'ab\\x2dcd',
    'ab%2Dcd',
    'ab%252Dcd',
    'ab&#45;cd',
    'ab&#x2d;cd',
  ].map((text) => looseTextOf(text).joined)

  // Assert
  assert.deepEqual(joined, Array(10).fill('ab-cd'))
  assert.equal(looseTextOf("'#12=3&4'").joined, '#12=3&4')
  assert.equal(looseTextOf('50% of %zz').decoded, '50% of %zz')
  // The place of an escaped sign is that of its first character.
  assert.deepEqual(looseTextOf('a%23b').places, [0, 1, 4, 5])
})

// Value: protects=the decision which text of a line is the secret; fails_when=a type, a choice, an arrow or a call between a name and its text hides the giver, or the argument of another function or the text of another field is taken for a secret; why_new=what is hidden rests on it; seam=none
test('the text that the name of a secret gives is found through types, choices, arrows, lists and calls, and no other text is taken for one', () => {
  // Arrange
  const given = [
    `const ${NAME} = 'sunflower'`,
    `const ${NAME}: string = 'sunflower'`,
    `const ${NAME} = isOld ? 'a' : 'sunflower'`,
    `const ${NAME} = () => 'sunflower'`,
    `const ${NAME} =\n  'a' +\n  'sunflower'`,
    `set${NAME[0]!.toUpperCase()}${NAME.slice(1)}('sunflower')`,
    `set_${NAME}('sunflower')`,
    `if (${NAME} === 'sunflower') open()`,
    "headers.set('x-api-key', 'sunflower')",
    `<A ${NAME}={'sunflower'} />`,
    `const ${NAME}s = { room: 'a', door: 'sunflower' }`,
  ]
  const beside = [
    `login(${NAME}, 'sunflower')`,
    `<A ${NAME} = "a" label="sunflower" />`,
    `<A ${NAME}="a" class="sunflower" />`,
    `<A ${NAME} type="a" title="sunflower" />`,
    `connect('admin', 'sunflower', ${NAME})`,
    `const ${NAME} = 'a'; log('sunflower')`,
    `const ${NAME} = read('sunflower')`,
    `if (${NAME}) open('sunflower')`,
  ]
  const isHidden = (text: string): boolean =>
    valuesOf('a.tsx', ...text.split('\n')).some((value) =>
      value.startsWith('sunflower'),
    )

  // Act
  const missed = given.filter((text) => !isHidden(text))
  const taken = beside.filter(isHidden)

  // Assert
  assert.deepEqual(missed, [])
  assert.deepEqual(taken, [])
})
