import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { PHP_READER_FUNCTIONS } from '../constants'
import type { PhpEvaluator } from '../phpDebugTypes'
import { PHP_READER_PATH } from '../phpReaderPath'
import type { PhpReadAnswer } from '../phpReaderSchemas'
import { PhpValueReader } from '../phpValueReader'

import { phpMaskOf } from './utils/phpMaskOf'

const base64 = (text: string): string => Buffer.from(text).toString('base64')

/** A pause that answers each question to the reader with the next answer, and keeps what it was asked. Before each one it is asked for its memory. */
function pauseWith(...answers: Array<PhpReadAnswer | string | Error>) {
  const questions: Array<Record<string, unknown>> = []
  const expressions: string[] = []
  const evaluator: PhpEvaluator = {
    stack: [],
    evaluate: (expression) => {
      if (expression.startsWith("\\ini_get('memory_limit')"))
        return Promise.resolve('-1 2097152 400000')
      expressions.push(expression)
      const [, question = ''] = /\}\)\('([\w+/=]+)', /.exec(expression) ?? []
      questions.push(JSON.parse(Buffer.from(question, 'base64').toString()))
      const answer = answers.shift() ?? new Error('No further question.')
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(
            typeof answer === 'string' ? answer : JSON.stringify(answer),
          )
    },
  }
  return {
    questions,
    expressions,
    reader: new PhpValueReader(evaluator, { mask: phpMaskOf('hunter2') }),
  }
}

/** The answer that a path has a value. */
const valueOf = (
  value: Extract<PhpReadAnswer, { kind: 'value' }>['value'],
  naming: Array<Record<string, string>> = [],
): PhpReadAnswer => ({ kind: 'value', value, naming, isCut: false })

/** The answer that a path has none. */
const missing = (
  why: 'not-set' | 'answered-by-code' | 'no-such-member' | 'lazy-object',
  walked = 0,
): PhpReadAnswer => ({
  kind: 'value',
  missing: why,
  naming: Array.from({ length: walked }, () => ({})),
  isCut: false,
})

const tea = { kind: 'string', size: 3, bytes: base64('tea') } as const

// Value: protects=the program from code of its own that stands behind the name of one of PHP's functions; fails_when=the reader calls a function that PHP_READER_FUNCTIONS does not list, so a PHP that turns it off is not refused, or calls one without its leading backslash, so a function of the program's namespace runs; no_claim=what the listed functions do
test("the reader calls PHP's own functions alone, and each of them is listed", () => {
  // Arrange
  const code = readFileSync(PHP_READER_PATH, 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
  const words = new Set(
    'array catch elseif fn for foreach function if isset return static string use while'.split(
      ' ',
    ),
  )

  // Act
  const called = new Set(
    Array.from(code.matchAll(/\\([a-z_\d]+)\(/g), ([, name]) => name),
  )
  const unqualified = Array.from(
    code.matchAll(/(?<![\\\w$>:])([a-z_]\w*)\s*\(/g),
    ([, name]) => name!,
  ).filter((name) => !words.has(name))

  // Assert
  assert.deepEqual([...called].sort(), [...PHP_READER_FUNCTIONS].sort())
  assert.deepEqual(unqualified, [])
})

// Value: protects=the program from what a declaration says; fails_when=a path, a bound or a superglobal's name gets into PHP code, or a question leaves without its bounds; no_claim=what the reader does with them
test('a path goes to the reader as data, with the bounds of an answer', async () => {
  // Arrange
  const { reader, questions, expressions } = pauseWith(valueOf(tea, [{}]))

  // Act
  await reader.at("$data['x\\'); evil(\\'']")

  // Assert
  assert.equal(expressions[0]!.includes('evil'), false)
  assert.deepEqual(questions, [
    {
      kind: 'value',
      level: 0,
      path: [
        { kind: 'variable', name: base64('data') },
        { kind: 'key', name: base64("x'); evil('") },
      ],
      depth: 0,
      offset: 0,
      page: 100,
      textBytes: 4096,
      nameBytes: 1000,
      maxValues: 2000,
      maxBytes: 1_048_576,
      superglobals: [
        'GLOBALS',
        '_SERVER',
        '_GET',
        '_POST',
        '_FILES',
        '_COOKIE',
        '_SESSION',
        '_REQUEST',
        '_ENV',
      ],
      secretHolders: [
        'Illuminate\\Encryption\\Encrypter',
        'Illuminate\\Session\\Store',
      ],
    },
  ])
})

// Value: protects=the chat that asks for a value the program does not hold, or that Codebook cannot read; fails_when=the two are told in the same words, or the sentence names another step than the one that failed; no_claim=what the chat does next
test('a declared path without a value says why, at the step that has none', async () => {
  // Arrange
  const asked: Array<[path: string, answer: PhpReadAnswer | string]> = [
    ['$sum', missing('not-set')],
    ["$sum['a']", missing('no-such-member')],
    ['$data[0]->title', missing('no-such-member', 1)],
    ["$this->lines['a']", missing('no-such-member', 1)],
    ['$repo->rows', missing('lazy-object')],
    ['$cart->total', valueOf({ kind: 'property-hook' }, [{}])],
    ['$sum', { kind: 'failed', message: 'PHP reported Error in line 9' }],
    ['$sum', 'Fatal error: something'],
    ['$sum', { kind: 'test' }],
  ]

  // Act
  const why = []
  for (const [path, answer] of asked)
    why.push(await pauseWith(answer).reader.at(path))

  // Assert
  assert.deepEqual(
    why,
    [
      'was not set at this stop',
      'could not be read: the step before it is no array',
      'could not be read: the step before it is no object',
      'could not be read: the step before it is no array',
      'could not be read: the step before it is a lazy object that the program has not initialized',
      'could not be read: a property hook computes it, and Codebook runs no code of the program',
      'could not be read: PHP reported Error in line 9',
      "could not be read: PHP gave no answer that Codebook's reader has",
      'could not be read: PHP answered another question',
    ].map((missing) => ({ missing })),
  )
})

// Value: protects=a chat with a question about a class that answers for its names by code asks at most a few times and never for a path no declaration takes; fails_when=the reader asks for a path of four members, goes on after it found the value, or tells the chat to look at a later line; no_claim=what stands in such an object (phpReaderObjects.test.ts)
test('a name that a class answers by code leads to the member that holds it, as far as a path may go', async () => {
  // Arrange
  const inModel = pauseWith(
    missing('answered-by-code', 1),
    missing('not-set', 2),
    valueOf(tea, [{}, {}]),
  )
  const tooDeep = pauseWith(missing('answered-by-code', 3))
  const pathsOf = ({ questions }: typeof inModel) =>
    questions.map(({ path }) => (path as unknown[]).length)

  // Act
  const found = await inModel.reader.at('$order->user')
  const none = await tooDeep.reader.at('$this->rows[0]->user')

  // Assert
  const why =
    'could not be read: the object has no such property, and its class answers for one by code of the program (__get), which Codebook does not run'
  assert.deepEqual(found, {
    missing: `${why}; $order->relations['user'] holds what it answers from, so name that path`,
  })
  assert.deepEqual(pathsOf(inModel), [2, 3, 3])
  assert.deepEqual(none, { missing: why })
  assert.deepEqual(pathsOf(tooDeep), [4])
})

// Value: protects=the learner from values of an earlier pause; fails_when=a reader whose process went on gives a value or a reason that sounds like one of the program's; no_claim=when the evaluator knows it
test('a reader of an earlier pause gives nothing', async () => {
  // Arrange
  const gone = (): Error => new Error('PHP went on.')
  const { reader } = pauseWith(gone(), gone(), gone())

  // Act / Assert
  await assert.rejects(reader.at('$sum'), /PHP went on/)
  await assert.rejects(reader.runningTest(), /PHP went on/)
  const [locals] = await reader.scopes(0)
  await assert.rejects(locals!.read(), /PHP went on/)
})

// Value: protects=setAttribute($key, $value) and its like, where the name of a secret stands in the variable beside it; fails_when=$value is shown because it was asked for alone, or every value of a pause costs two more questions; no_claim=variables of other names
test('`$value` is judged by the `$key` and `$name` of its function', async () => {
  // Arrange
  const secret = pauseWith(
    valueOf(tea),
    missing('not-set'),
    valueOf({ kind: 'string', size: 8, bytes: base64('password') }),
    valueOf(tea, [{}]),
  )
  const other = pauseWith(valueOf(tea))

  // Act
  const shown = [
    await secret.reader.at('$value'),
    // The names are known by now.
    await secret.reader.at("$value['raw']"),
    await other.reader.at('$title'),
  ]

  // Assert
  assert.deepEqual(shown, [
    { variable: { name: '$value', value: '[masked]', type: 'string' } },
    { variable: { name: "$value['raw']", value: '[masked]', type: 'string' } },
    { variable: { name: '$title', value: "'tea'", type: 'string' } },
  ])
  assert.deepEqual([secret.questions.length, other.questions.length], [4, 1])
})

// Value: protects=the answer to "why was this request sent away?" in PHP: the token is missing; fails_when=a variable or a declared path reads [masked] although nothing stands there, or a text that spells `null` passes for a missing one; no_claim=which names are secret
test('a pause shows that a value is missing also under the name of a secret', async () => {
  // Arrange
  const { reader } = pauseWith(
    {
      kind: 'variables',
      isCut: false,
      variables: [
        { name: base64('token'), value: { kind: 'null' } },
        {
          name: base64('password'),
          value: { kind: 'string', size: 0, bytes: '' },
        },
        { name: base64('session'), value: { kind: 'uninitialized' } },
        {
          name: base64('apiToken'),
          value: { kind: 'string', size: 4, bytes: base64('null') },
        },
        { name: base64('pinToken'), value: { kind: 'int', text: '4711' } },
      ],
    },
    valueOf({ kind: 'null' }, [{}]),
  )

  // Act
  const [locals] = await reader.scopes(0)
  const variables = await locals!.read()
  const declared = await reader.at("$user['remember_token']")

  // Assert
  assert.deepEqual(
    variables.map(({ name, value }) => `${name} = ${value}`),
    [
      '$token = null',
      "$password = ''",
      '$session = uninitialized',
      '$apiToken = [masked]',
      '$pinToken = [masked]',
    ],
  )
  assert.deepEqual(declared, {
    variable: { name: "$user['remember_token']", value: 'null', type: 'null' },
  })
})

// Value: protects=a secret in every place a name can stand; fails_when=a value named for a secret shows what it is or can be opened, or the name of a data set or a key carries a known secret; no_claim=the names isSecretName knows
test('a value named for a secret shows its type alone and cannot be opened', async () => {
  // Arrange
  const { reader } = pauseWith(
    {
      kind: 'variables',
      isCut: true,
      variables: [
        { name: base64('dbPassword'), value: tea },
        { name: base64('credentials'), value: { kind: 'array', count: 2 } },
        { name: base64('odd name'), value: { kind: 'int', text: '1' } },
        { name: base64('list'), value: { kind: 'array', count: 1 } },
      ],
    },
    valueOf({
      kind: 'array',
      count: 1,
      members: [{ name: { kind: 'key', name: base64('hunter2') }, value: tea }],
      naming: {},
    }),
    {
      kind: 'test',
      test: {
        className: base64('CartTest'),
        methodName: base64('testTotal'),
        dataSet: base64('for hunter2\n'),
      },
    },
  )

  // Act
  const [locals] = await reader.scopes(0)
  const variables = await locals!.read()
  const members = await variables[3]!.open!()
  const running = await reader.runningTest()

  // Assert
  assert.deepEqual(
    variables.map(({ name, value, type, open }) => [
      name,
      value,
      type,
      open !== undefined,
    ]),
    [
      ['$dbPassword', '[masked]', 'string', false],
      ['$credentials', '[masked]', 'array', false],
      ["${'odd name'}", '1', 'int', false],
      ['$list', 'array(1)', 'array', true],
      [
        'not listed',
        'Codebook reads at most 2,000 values and 1 MB at a time. Open one value to see more of it.',
        'text',
        false,
      ],
    ],
  )
  assert.deepEqual(
    members.map(({ name }) => name),
    ["['[masked]']"],
  )
  assert.deepEqual(running, {
    testClass: 'CartTest',
    testName: 'testTotal',
    dataSet: '"for [masked]\\n"',
  })
})

// Value: protects=the program that has nearly used up its memory: PHP reads the reader under the program's own limit, and running into it ends the program; fails_when=a look is tried although less than a megabyte is free, or is refused although a whole block can still be taken; no_claim=how much PHP needs, which the test with a real one shows
test('a program near its memory limit is not looked at, and the chat reads why', async () => {
  // Arrange
  const looked = async (memory: string): Promise<string> => {
    const reader = new PhpValueReader(
      {
        stack: [],
        evaluate: (expression) =>
          Promise.resolve(
            expression.startsWith("\\ini_get('memory_limit')")
              ? memory
              : JSON.stringify(valueOf({ kind: 'int', text: '480' })),
          ),
      },
      { mask: phpMaskOf() },
    )
    const inspection = await reader.at('$sum')
    return 'missing' in inspection
      ? inspection.missing
      : inspection.variable.value
  }

  // Act
  const seen = []
  for (const memory of [
    '-1 900000000 899999999',
    '128M 132120576 132000000',
    '1g 132120576 132000000',
    // No further block, but room in the last one.
    '128M 134217728 133000000',
    '128M 134217728 133500000',
    '134217728 134217728 133500000',
    'much 134217728 133500000',
  ])
    seen.push(await looked(memory))

  // Assert
  const refusal =
    'could not be read: the program has less than 1 MB left below its memory_limit, and a look would end it'
  assert.deepEqual(seen, [
    '480',
    '480',
    '480',
    '480',
    refusal,
    refusal,
    refusal,
  ])
})
