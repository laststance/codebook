import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StudyError } from '../errors'
import { findPestTest } from '../utils/findPestTest'
import { pestMethodName } from '../utils/pestMethodName'
import type { PestTest } from '../utils/readPhpTestFile'

const written = (
  title: string | null,
  blocks: Array<string | null> = [],
  isIt = true,
): PestTest => ({ title, isIt, blocks })

/** The name each declared one means among these tests; a refusal reads as its sentence. */
function meant(
  tests: PestTest[],
  declared: string[],
  doesNameAllBlocks = true,
): string[] {
  const file = { path: 'tests/TillTest.php', tests, doesNameAllBlocks }
  return declared.map((name) => {
    try {
      return findPestTest(file, name)
    } catch (error) {
      assert.ok(error instanceof StudyError)
      assert.equal(error.details?.reason, 'test-name')
      return error.message
    }
  })
}

// Value: protects=a chat names a test as the reader sees it in the file, or as Pest reports it; fails_when=one of these ways is refused, or leads to a neighbour with a similar name; no_claim=how the file is read (phpTestFile.test.ts)
test('a test is found by its title, with `it`, and behind the titles of its blocks', () => {
  // Arrange
  const tests = [
    written('adds two prices'),
    written('is quiet', [], false),
    written('keeps its money', ['a closed till', 'at night']),
  ]

  // Act
  const names = meant(tests, [
    'adds two prices',
    'it adds two prices',
    'is quiet',
    'keeps its money',
    'a closed till → at night → it keeps its money',
    'a closed till → at night → keeps its money',
    '`a closed till` → `at night` → it keeps its money',
  ])

  // Assert
  assert.deepEqual(names, [
    'it adds two prices',
    'it adds two prices',
    'is quiet',
    '`a closed till` → `at night` → it keeps its money',
    '`a closed till` → `at night` → it keeps its money',
    '`a closed till` → `at night` → it keeps its money',
    '`a closed till` → `at night` → it keeps its money',
  ])
})

// Value: protects=the one test the learner agrees to is the one that was meant; fails_when=the first of several tests with one title runs, or a name that Pest itself gives a test leads to another whose title it is; no_claim=none
test('a title that several tests have is refused with their names, and a name Pest reports means its own test', () => {
  // Arrange
  const tests = [
    written('adds', ['a till']),
    written('adds', ['another till']),
    written('is open'),
    written('is open', [], false),
  ]

  // Act
  const names = meant(tests, ['adds', 'another till → it adds', 'is open'])

  // Assert
  assert.deepEqual(names, [
    '"adds" can mean several tests of "tests/TillTest.php": "`a till` → it adds", "`another till` → it adds". Declare one of these names. Nothing of the project was run.',
    '`another till` → it adds',
    'is open',
  ])
})

// Value: protects=a project whose Pest is older than 3.5, which names a test after its innermost block alone; fails_when=the filter gets the titles of all blocks, so no test runs; no_claim=how the release is told (findPest.test.ts)
test('a Pest that names only the innermost block gets that name, however the test was declared', () => {
  // Act
  const names = meant(
    [written('keeps its money', ['a closed till', 'at night'])],
    [
      'keeps its money',
      'a closed till → at night → it keeps its money',
      'at night → keeps its money',
    ],
    false,
  )

  // Assert
  assert.deepEqual(names, [
    '`at night` → it keeps its money',
    '`at night` → it keeps its money',
    '`at night` → it keeps its money',
  ])
})

// Value: protects=tests that a loop or a variable names, which only running the file would list; fails_when=such a test cannot be named at all, or its block's name is lost; no_claim=that the declared name exists, which Pest's report says
test('a test whose name the program puts together is taken by the name Pest reports', () => {
  // Arrange
  const tests = [
    written(null),
    written(null, ['a till'], false),
    written('is open', [null]),
  ]

  // Act
  const names = meant(tests, [
    'it sells `tea`',
    'sells tea',
    'a till → is red',
    'the red till → it is open',
  ])

  // Assert
  assert.deepEqual(names, [
    'it sells `tea`',
    'it sells tea',
    '`a till` → is red',
    '`the red till` → it is open',
  ])
})

// Value: protects=a wrong name is refused before the learner is asked, also in a file whose program puts another test's name together; fails_when=the name of a test in a written block passes for the unknown title of a test outside of it, so that the learner agrees and Pest finds no test; no_claim=a wrong name that begins with no block of the file
test('a name behind a block of the file never means a test outside of that block', () => {
  // Arrange
  const tests = [
    written('keeps its money', ['a closed till']),
    written(null),
    written(null, [null]),
  ]

  // Act
  const [inBlock, wrong, outside] = meant(tests, [
    'a closed till → keeps its money',
    'a closed till → loses its money',
    'an open till → counts',
  ])

  // Assert
  assert.equal(inBlock, '`a closed till` → it keeps its money')
  assert.match(
    wrong ?? '',
    /declares no Pest test "a closed till → loses its money"\. Its tests are "`a closed till` → it keeps its money"\./,
  )
  assert.equal(outside, '`an open till` → it counts')
})

// Value: protects=a chat corrects a wrong name from one answer; fails_when=the refusal lists nothing, or hides that some names are not written in the file; no_claim=none
test('a name that no test has is refused with the names there are', () => {
  // Arrange
  const many = Array.from({ length: 22 }, (_, index) => written(`${index}`))

  // Act
  const refusals = [
    ...meant([written('adds'), written(null, ['a till'])], ['takes']),
    ...meant([written(null, ['a till']), written(null, ['a till'])], ['takes']),
    ...meant(many, ['takes']),
  ]

  // Assert
  const ran = 'Nothing of the project was run.'
  const none = '"tests/TillTest.php" declares no Pest test "takes".'
  const how =
    'together while it runs: declare such a test as Pest\'s report names it, behind the titles of its blocks, as in "a block → it adds tea".'
  assert.deepEqual(refusals, [
    `${none} Its tests are "it adds". The program puts one name ${how} ${ran}`,
    `${none} The program puts 2 names ${how} ${ran}`,
    `${none} Its tests are ${Array.from({ length: 20 }, (_, index) => `"it ${index}"`).join(', ')} and 2 more. ${ran}`,
  ])
})

// Value: protects=a stop is known to be in the chosen test: PHPUnit tells the method Pest made for it; fails_when=a sign, an underscore or a letter beyond ASCII is written otherwise than Pest writes it, so that every stop counts as passed outside of the test; no_claim=a Pest with another rule
test('the method of a test is named as Pest names it', () => {
  // Act
  const names = [
    'it adds two_prices (late)',
    '`a till\'s "end"` → it is 100% 日本',
  ].map(pestMethodName)

  // Assert
  assert.deepEqual(names, [
    '__pest_evaluable_it_adds_two__prices__late_',
    '__pest_evaluable__a_till_s__end___→_it_is_100__日本',
  ])
})
