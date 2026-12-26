import assert from 'node:assert/strict'
import { test } from 'node:test'

import { giverOf } from '../utils/giverOf'
import { looseTextOf } from '../utils/looseTextOf'
import { textRegionsOf } from '../utils/textRegionsOf'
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

// Value: protects=the reader of the code beside a password: what can be told from a secret stays; fails_when=the reach of a value does not follow from who gives it; why_new=the search hides whole lines, and most of what they hold is no secret; seam=none
test('a text is hidden everywhere, in code or only beside another version, by who gives it', () => {
  // Act
  const values = {
    given: valuesOf('a.ts', `const ${NAME} = 'sunflower'`),
    passed: valuesOf('a.ts', `connect('winter-lake', 'pin-77', ${NAME})`),
    class: valuesOf('a.tsx', `<A ${NAME}={p} className="pin-77" />`),
    label: valuesOf('a.tsx', `<A ${NAME}={p} label="winter-lake" />`),
    module: valuesOf('a.ts', `import { ${NAME} } from './winter-lake'`),
    kind: valuesOf('a.ts', `const ${NAME} = 'string'`),
    small: valuesOf('a.ts', `const ${NAME} = 'dev'`),
    again: valuesOf('a.ts', `ask(${NAME}Of(x), 'Try')`, "say('Try')"),
  }

  // Assert
  assert.deepEqual(values, {
    given: ['sunflower | everywhere'],
    passed: ['winter-lake | code', 'pin-77 | everywhere'],
    class: [],
    label: ['winter-lake | versions'],
    module: [],
    kind: [],
    small: ['dev | versions'],
    again: [],
  })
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

// Value: protects=the decision which text of a hidden line is the secret; fails_when=the name of another field, the argument of another function or a type between a name and its sign is taken for the giver; why_new=the reach of every value rests on it; seam=the reading by itself
test('the name that gives a value is found through types, choices, arrows, lists and calls', () => {
  // Arrange: the value is '@'.
  const cases: [text: string, giver: string][] = [
    [`const ${NAME} = '@'`, 'secret'],
    [`const ${NAME}: string = '@'`, 'secret'],
    [`const ${NAME} = isOld ? 'a' : '@'`, 'secret'],
    [`const ${NAME} = () => '@'`, 'secret'],
    [`const ${NAME} =\n  'a' +\n  '@'`, 'secret'],
    [`login(${NAME}, '@')`, 'secret'],
    [`set${NAME}('@')`, 'nobody'],
    [`set_${NAME}('@')`, 'secret'],
    [`if (${NAME} === '@') open()`, 'secret'],
    ["headers.set('x-api-key', '@')", 'secret'],
    [`<A ${NAME}={'@'} />`, 'secret'],
    ["const tokens = { room: 'a', door: '@' }", 'under'],
    [`<A ${NAME} = "a" label="@" />`, 'other'],
    [`<A ${NAME}="a" class="@" />`, 'public'],
    [`<A ${NAME} type="a" value="@" />`, 'nobody'],
    [`connect('admin', '@', ${NAME})`, 'nobody'],
    [`const ${NAME} = 'a'; log('@')`, 'nobody'],
  ]

  // Act
  const givers = cases.map(([text]) => {
    const ends = new Map(
      textRegionsOf(text, 'a.tsx').map((region) => [region.end, region]),
    )
    return giverOf(text, text.indexOf('@') - 1, (end) => ends.get(end))
  })

  // Assert
  assert.deepEqual(
    givers,
    cases.map(([, giver]) => giver),
  )
})
