import assert from 'node:assert/strict'
import { test } from 'node:test'

import { phpPathSteps } from '../utils/phpPathSteps'

/** The steps with their names read back. */
const stepsOf = (path: string): string[] =>
  phpPathSteps(path).map((step) =>
    step.kind === 'index'
      ? `index ${step.index}`
      : `${step.kind} ${Buffer.from(step.name, 'base64').toString()}`,
  )

// Value: protects=the value a chat asks for by its path; fails_when=a quote, a backslash, a bracket or an arrow inside a key ends the key, a number becomes a text, one in quotes is taken for another element than PHP reads, or a name beyond ASCII is lost; no_claim=whether the program holds a value there
test('a declared path is cut into the variable, properties, keys and numbers it names', () => {
  // Act
  const steps = [
    '$this->passable',
    "$data['title'][0]->name",
    "$map['it\\'s \\\\ a]b->c[\\'']",
    '$list[-1]',
    '$bücher->größe',
    "$a['']",
    '$a[9223372036854775807]',
    // PHP takes the digits of a whole number in quotes for the number, and every other text for itself.
    "$a['1']['-7']['0']",
    "$a['01']['-0']['1.0']",
    "$a['9223372036854775807']['9223372036854775808']",
  ].map(stepsOf)

  // Assert
  assert.deepEqual(steps, [
    ['variable this', 'property passable'],
    ['variable data', 'key title', 'index 0', 'property name'],
    ['variable map', "key it's \\ a]b->c['"],
    ['variable list', 'index -1'],
    ['variable bücher', 'property größe'],
    ['variable a', 'key '],
    // PHP reads the digits as the number; JavaScript could not hold it.
    ['variable a', 'key 9223372036854775807'],
    ['variable a', 'index 1', 'index -7', 'index 0'],
    ['variable a', 'key 01', 'key -0', 'key 1.0'],
    ['variable a', 'key 9223372036854775807', 'key 9223372036854775808'],
  ])
})

// Value: protects=the program: only a path of names ever reaches the reader; fails_when=a call, code or a text without a variable is passed on as a step; no_claim=the wording of the refusal a chat reads, which the declaration's schema gives
test('a text that is no path of names is refused', () => {
  // Arrange
  const texts = [
    '$a->b()',
    '$a[$i]',
    'sum',
    "$a['b",
    '$a->b$c',
    '->name',
    '$a::$b',
  ]

  // Act / Assert
  for (const text of texts)
    assert.throws(() => phpPathSteps(text), /No path of a PHP value/, text)
})
