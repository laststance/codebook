import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'

import type {
  PausedPhp,
  PhpFrame,
  PhpInspection,
  ShownPhpVariable,
} from '../phpDebugTypes'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import { PhpReaderFailure } from '../utils/askPhpReader'
import { readPhpStop } from '../utils/readPhpStop'

import { phpMaskOf } from './utils/phpMaskOf'

const SOURCE = '<?php\n$sum = 480;\n'

/** A value with members, which can be opened as often as somebody asks. */
const holding = (
  name: string,
  value: string,
  type: string,
  ...members: ShownPhpVariable[]
): ShownPhpVariable => ({
  name,
  value,
  type,
  open: () => Promise.resolve(members.map((member) => ({ ...member }))),
})

const number = (name: string, value: number): ShownPhpVariable => ({
  name,
  value: String(value),
  type: 'int',
})

const frameOf = (
  level: number,
  name: string,
  path: string,
  isDependency = false,
): PhpFrame => ({ level, name, path, line: level + 1, isDependency })

/** Reads a stop of a stand-in pause, for a run with a history. */
function readStop(input: {
  locals?: ShownPhpVariable[] | Error
  inspections?: Array<[path: string, inspection: PhpInspection, mode?: 'type']>
  frames?: PhpFrame[]
  dataSet?: string
  records?: boolean
}) {
  const { locals = [], inspections = [], frames, dataSet } = input
  const paused: PausedPhp = {
    generation: 1,
    process: { processId: 7, role: 'runner' },
    frames: frames ?? [frameOf(0, 'Cart->total', '/repo/src/Cart.php')],
    reader: {
      runningTest: () => Promise.resolve(undefined),
      scopes: () =>
        Promise.resolve([
          {
            name: 'Locals',
            read: () =>
              locals instanceof Error
                ? Promise.reject(locals)
                : Promise.resolve(locals),
          },
        ]),
      at: (path) =>
        Promise.resolve(
          inspections.find(([declared]) => declared === path)![1],
        ),
      keptSecrets: () => Promise.resolve([]),
    },
    runningTest: {
      testClass: 'CartTest',
      testName: 'testTotal',
      ...(dataSet === undefined ? {} : { dataSet }),
    },
  }
  return readPhpStop({
    paused,
    stop: {
      citedPath: 'src/Cart.php',
      hash: createHash('sha256').update(SOURCE).digest('hex'),
      inspections: inspections.map(([path, , mode]) => ({
        path,
        mode: mode ?? 'value',
        required: true,
      })),
    },
    sourceText: SOURCE,
    workspaceRoot: '/repo',
    mask: phpMaskOf('hunter2'),
    records: input.records ?? true,
  })
}

/** The recorded variables as a tree of texts. */
function treeOf(snapshot: ReplayDebugSnapshot | undefined): unknown {
  const nodeOf = (index: number): unknown => {
    const { name, value, children, unavailable } = snapshot!.variables[index]!
    const line = `${name} = ${value}${unavailable ? ` (${unavailable})` : ''}`
    return children.length > 0 ? [line, ...children.map(nodeOf)] : line
  }
  return snapshot?.frames[0]?.scopes.map(({ name, variables, unavailable }) => [
    unavailable ? `${name} (${unavailable})` : name,
    ...variables.map(nodeOf),
  ])
}

// Value: protects=the chat that decides what to do about a missing value; fails_when=a value that was only not set yet and one that Codebook cannot read are told alike, or a run without a history builds a replay; no_claim=the words of the reader
test('a stop tells its facts, what was not set, and why the rest could not be read', async () => {
  // Act
  const reading = await readStop({
    records: false,
    inspections: [
      ['$sum', { variable: number('$sum', 480) }],
      [
        '$cart',
        { variable: holding('$cart', 'App\\Cart', 'App\\Cart') },
        'type',
      ],
      ['$later', { missing: 'was not set at this stop' }],
      [
        '$repo->rows',
        { missing: 'could not be read: the step before it is no object' },
      ],
    ],
  })

  // Assert
  assert.deepEqual(reading, {
    facts: [
      { path: '$sum', mode: 'value', display: '480', type: 'int' },
      { path: '$cart', mode: 'type', display: 'App\\Cart', type: 'App\\Cart' },
    ],
    unavailable: ['value:$later', 'value:$repo->rows'],
    factsNotSet: ['value:$later'],
    unavailableReason:
      'value:$repo->rows could not be read: the step before it is no object.',
  })
})

// Value: protects=the name of a data set, which a project can call after a secret; fails_when=the name is cut before the secret in it is hidden, so half of it stays; no_claim=what the run's mask knows
test('the name of a data set is hidden first and cut then', async () => {
  // Act
  const readings = await Promise.all(
    ['"one tea"', `"${'x'.repeat(195)}hunter2"`, undefined].map((dataSet) =>
      readStop({ records: false, ...(dataSet ? { dataSet } : {}) }),
    ),
  )

  // Assert
  assert.deepEqual(
    readings.map(({ dataSet }) => dataSet),
    ['"one tea"', `"${'x'.repeat(195)}[ma…`, undefined],
  )
})

// Value: protects=the replay of a stop: what the article asks for, then $this, then the rest, three levels deep; fails_when=a declared member is not recorded, a value that was left out does not say so, or a value is asked for its members twice; no_claim=how the replay draws it
test('a replay keeps what the article asks for first, and three levels of the rest', async () => {
  // Arrange
  let opened = 0
  const line = holding(
    '[0]',
    'Line',
    'Line',
    holding('cents', 'array(1)', 'array', number('[0]', 480)),
  )
  const lines: ShownPhpVariable = {
    ...holding('lines:private', 'array(1)', 'array', line),
  }
  const cart: ShownPhpVariable = {
    name: '$this',
    value: 'Cart',
    type: 'Cart',
    open: () => {
      opened++
      return Promise.resolve([lines])
    },
  }

  // Act
  const { replaySnapshot } = await readStop({
    locals: [cart, number('$sum', 480)],
    inspections: [
      ['$this->lines', { variable: { ...lines, name: '$this->lines' } }],
      [
        '$this->lines',
        { variable: { ...lines, name: '$this->lines' } },
        'type',
      ],
      ['$sum', { variable: number('$sum', 480) }],
    ],
  })

  // Assert
  assert.deepEqual(treeOf(replaySnapshot), [
    [
      'Locals',
      [
        '$this = Cart',
        [
          'lines:private = array(1)',
          '[0] = Line (Its members were not recorded.)',
        ],
      ],
      '$sum = 480',
    ],
    [
      'Declared values',
      [
        '$this->lines = array(1)',
        ['[0] = Line', 'cents = array(1) (Its members were not recorded.)'],
      ],
    ],
  ])
  assert.equal(opened, 1)
  assert.deepEqual(replaySnapshot?.frames[0]?.source, {
    text: SOURCE,
    hash: createHash('sha256').update(SOURCE).digest('hex'),
    line: 1,
    name: 'src/Cart.php',
  })
})

// Value: protects=the declared values of a stop with very many others; fails_when=the other variables take the places of what the article asks for, or a long list seems to be whole; no_claim=which of the others are kept
test('two hundred large values beside it do not push a declared value out of the replay', async () => {
  // Arrange
  const many = Array.from({ length: 300 }, (_, index) =>
    holding(
      `$list${index}`,
      'array(40)',
      'array',
      ...Array.from({ length: 40 }, (_, place) => number(`[${place}]`, place)),
    ),
  )
  const wanted = holding(
    '$wanted',
    'array(40)',
    'array',
    ...Array.from({ length: 40 }, (_, place) => number(`[${place}]`, place)),
  )

  // Act
  const { replaySnapshot } = await readStop({
    locals: [...many, wanted],
    inspections: [
      ['$wanted', { variable: { ...wanted } }],
      ['$wanted[39]', { variable: number('$wanted[39]', 39) }],
    ],
  })

  // Assert
  const recorded = replaySnapshot!.variables
  assert.equal(recorded.length, 256)
  assert.deepEqual(
    recorded.slice(0, 3).map(({ name, unavailable }) => [name, unavailable]),
    [
      ['$wanted', 'Only its first 16 members were recorded.'],
      ['$wanted[39]', undefined],
      ['[0]', undefined],
    ],
  )
  assert.equal(
    replaySnapshot!.frames[0]!.scopes[0]!.unavailable,
    'More variables stood here than Codebook records.',
  )
})

// Value: protects=the replay's call stack: with 77 frames of a framework the test's own frame has to be there; fails_when=the frames are cut from the top alone, also where all of them are the project's own, what was left out is not said, or a path reads otherwise than where the file is cited; no_claim=how the editor folds them
test("a replay keeps the first frames and below them the project's own", async () => {
  // Arrange
  const frames = [
    frameOf(0, 'Pipeline->then', '/repo/src/Pipeline.php'),
    ...Array.from({ length: 74 }, (_, index) =>
      frameOf(
        index + 1,
        `Kernel->step${index}`,
        '/repo/vendor/laravel/Kernel.php',
        true,
      ),
    ),
    frameOf(75, 'CartTest->testTotal', '/repo/tests/CartTest.php'),
    frameOf(76, '{main}', '/repo/vendor/bin/phpunit', true),
  ]

  // Act
  const { replaySnapshot } = await readStop({ frames })
  const outside = await readStop({
    frames: [
      ...frames.slice(0, 16),
      frameOf(16, 'TestCase->run', '/repo/.phpunit/TestCase.php', true),
    ],
  })
  const own = await readStop({
    frames: Array.from({ length: 40 }, (_, level) =>
      frameOf(level, `walk${level}`, '/repo/src/Tree.php'),
    ),
  })
  const deepOwn = await readStop({
    frames: [
      ...Array.from({ length: 41 }, (_, level) =>
        frameOf(level, `Kernel->step${level}`, '/repo/src/hunter2/Kernel.php'),
      ),
      frameOf(41, 'KernelTest->testBoot hunter2', '/repo/tests/KernelTest.php'),
    ],
  })

  // Assert
  assert.equal(replaySnapshot!.frames.length, 17)
  assert.deepEqual(replaySnapshot!.frames.at(-1), {
    name: 'CartTest->testTotal',
    line: 76,
    column: 1,
    recordedLocation: { name: 'CartTest.php', path: 'tests/CartTest.php' },
    scopes: [],
  })
  assert.deepEqual(
    [replaySnapshot, outside.replaySnapshot, own.replaySnapshot].map(
      (snapshot) => snapshot!.limitations,
    ),
    [
      [
        'Values were recorded for the paused function only.',
        '60 frames below vendor/ were left out.',
      ],
      [
        'Values were recorded for the paused function only.',
        '1 frame below vendor/ or outside the project was left out.',
      ],
      [
        'Values were recorded for the paused function only.',
        '8 frames of the project above the last one were left out.',
      ],
    ],
  )
  assert.equal(own.replaySnapshot!.frames.length, 32)
  assert.deepEqual(
    deepOwn
      .replaySnapshot!.frames.slice(-2)
      .map(({ name, recordedLocation }) => [name, recordedLocation?.path]),
    [
      ['Kernel->step30', 'src/hunter2/Kernel.php'],
      ['KernelTest->testBoot [masked]', 'tests/KernelTest.php'],
    ],
  )
})

// Value: protects=a stop whose variables the reader cannot give; fails_when=the replay shows an empty list as if the function had no variables, the whole stop is lost for one value, or a pause that is over is recorded; no_claim=why the reader failed
test('a replay says which values the reader could not give', async () => {
  // Arrange
  const failure = new PhpReaderFailure('PHP reported Error in line 9')

  // Act
  const none = await readStop({ locals: failure })
  const one = await readStop({
    locals: [
      {
        ...holding('$cart', 'Cart', 'Cart'),
        open: () => Promise.reject(failure),
      },
      number('$sum', 480),
    ],
  })

  // Assert
  assert.deepEqual(
    [none, one].map(({ replaySnapshot }) => treeOf(replaySnapshot)),
    [
      [
        [
          'Locals (The variables could not be read: PHP reported Error in line 9.)',
        ],
      ],
      [
        [
          'Locals',
          '$cart = Cart (Its members could not be read: PHP reported Error in line 9.)',
          '$sum = 480',
        ],
      ],
    ],
  )
  await assert.rejects(
    readStop({ locals: new Error('PHP went on.') }),
    /PHP went on/,
  )
})
