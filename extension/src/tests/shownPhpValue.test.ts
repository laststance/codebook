import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PhpMemberName, PhpValue } from '../phpReaderSchemas'
import { isReplayValueStandIn } from '../utils/isReplayValueStandIn'
import { phpMemberLabel } from '../utils/phpMemberLabel'
import { shownPhpValue } from '../utils/shownPhpValue'

import { phpMaskOf } from './utils/phpMaskOf'

const base64 = (text: string | Buffer): string =>
  Buffer.from(text).toString('base64')

/** A PHP text as the reader sends it. */
const textOf = (text: string | Buffer): PhpValue => ({
  kind: 'string',
  size: Buffer.byteLength(text),
  bytes: base64(text),
})

const shownOf = (value: PhpValue, ...secrets: string[]) =>
  shownPhpValue('$x', value, {
    mask: phpMaskOf(...secrets),
    open: () => Promise.resolve([]),
  })

// Value: protects=what a learner reads in the editor, the chat and the replay; fails_when=a value is written another way than PHP writes it: 2.0 as 2, null as undefined, an enum without its case, a lazy or a missing value as an ordinary one; no_claim=how the reader finds the value
test('a value reads as PHP writes it, with its type', () => {
  // Arrange
  const values: PhpValue[] = [
    { kind: 'null' },
    { kind: 'bool', value: true },
    { kind: 'int', text: '480' },
    { kind: 'float', text: '2.0' },
    { kind: 'float', text: '-0.0' },
    { kind: 'array', count: 2 },
    { kind: 'object', className: base64('App\\Models\\Order') },
    { kind: 'object', className: base64('App\\Repo'), isLazy: true },
    { kind: 'enum', className: base64('App\\Suit'), caseName: 'Hearts' },
    { kind: 'resource', type: 'resource (stream)' },
    { kind: 'uninitialized' },
    { kind: 'property-hook' },
    { kind: 'computed' },
    { kind: 'withheld', type: base64('SensitiveParameterValue') },
  ]

  // Act
  const shown = values.map((value) => {
    const { value: text, type, open } = shownOf(value)
    return [text, type, open ? 'opens' : 'whole']
  })

  // Assert
  assert.deepEqual(shown, [
    ['null', 'null', 'whole'],
    ['true', 'bool', 'whole'],
    ['480', 'int', 'whole'],
    ['2.0', 'float', 'whole'],
    ['-0.0', 'float', 'whole'],
    ['array(2)', 'array', 'opens'],
    ['App\\Models\\Order', 'App\\Models\\Order', 'opens'],
    ['App\\Repo [lazy, not initialized]', 'App\\Repo', 'whole'],
    ['App\\Suit::Hearts', 'App\\Suit', 'whole'],
    ['resource (stream)', 'resource', 'whole'],
    ['uninitialized', 'uninitialized', 'whole'],
    ['[computed by a property hook, not run]', 'property hook', 'whole'],
    ['[computed by PHP itself, not read]', 'computed', 'whole'],
    ['[masked]', 'SensitiveParameterValue', 'whole'],
  ])
})

// Value: protects=texts with quotes, control characters and broken encodings; fails_when=a text takes more than its line, cannot be told from its escapes, or a byte that is no UTF-8 is replaced by a sign that hides which one it was; no_claim=texts that need more than PHP's escapes to be told apart
test("a text stands in PHP's own quotes, and a byte that is no UTF-8 is written out", () => {
  // Act
  const shown = [
    'tea',
    "it's a \\ sign",
    'a\nb\t$c "d" \x1b[0m\0\u0085',
    '\u{1F375} über',
    Buffer.from([0x61, 0xff, 0xc3, 0x28, 0xe3, 0x81, 0x82]),
    '',
  ].map((text) => shownOf(textOf(text)).value)

  // Assert
  assert.deepEqual(shown, [
    "'tea'",
    "'it\\'s a \\\\ sign'",
    '"a\\nb\\t\\$c \\"d\\" \\e[0m\\x00\\u{85}"',
    "'\u{1F375} über'",
    '"a\\xff\\xc3(あ"',
    "''",
  ])
})

// Value: protects=long texts and their secrets; fails_when=a text that was not sent reads as empty or as a value, a part of a long one is shown, or a replay takes the words for the program's text; no_claim=the bound itself
test('a text that is too long is told by its size alone', () => {
  // Act
  const shown = [
    shownOf({ kind: 'string', size: 5_000 }),
    // Four thousand characters that need two signs each.
    shownOf(textOf('\n'.repeat(4_000))),
    shownOf(textOf('x'.repeat(4_094))),
  ].map(({ value }) => value)

  // Assert
  assert.deepEqual(shown, [
    '[not shown: 5,000 bytes]',
    '[not shown: 4,000 bytes]',
    `'${'x'.repeat(4_094)}'`,
  ])
  assert.deepEqual(
    [
      shown[0]!,
      '[computed by a property hook, not run]',
      '[computed by PHP itself, not read]',
      "'tea'",
    ].map((value) => isReplayValueStandIn({ value, type: 'string' })),
    [true, true, true, false],
  )
})

// Value: protects=the run's secrets in a text; fails_when=a secret is written with PHP's escapes before it is looked for, so one with a quote or a line in it is not found; no_claim=what the run's mask knows
test('a secret of the run is hidden in a text before PHP writes it, also one with a quote or a line in it', () => {
  // Act
  const { value } = shownOf(textOf("pw is hun'ter\n2!"), "hun'ter\n2")

  // Assert
  assert.equal(value, "'pw is [masked]!'")
})

// Value: protects=an object whose class is named as a setting is, and a setting that the program made a number of; fails_when=the object cannot be opened because its class reads [masked], a PIN is shown as a number, or a longer number with the same digits is hidden; no_claim=a number with a fraction
test('an object is opened by what it is, and a secret that became a number is hidden', () => {
  // Act
  const shown = [
    shownOf({ kind: 'object', className: base64('Warehouse') }, 'Warehouse'),
    shownOf({ kind: 'int', text: '12345678' }, '12345678'),
    shownOf({ kind: 'int', text: '9123456780' }, '12345678'),
  ]

  // Assert
  assert.deepEqual(
    shown.map(({ value, open }) => [value, open !== undefined]),
    [
      ['[masked]', true],
      ['[masked]', false],
      ['9123456780', false],
    ],
  )
})

/** The label of a member of `App\Cart`. */
const labelOf = (name: PhpMemberName, ...secrets: string[]): string =>
  phpMemberLabel(name, 'App\\Cart', phpMaskOf(...secrets).hide).label

// Value: protects=which property or key a learner looks at; fails_when=a private or protected property looks public, one of a parent class looks like the object's own, a file of an anonymous class shows, or a number and a text as keys look the same; no_claim=static properties, which are not listed
test('a member is named as PHP code reaches it, and says when it is not public', () => {
  // Arrange
  const member = (name: string): PhpMemberName => ({
    kind: 'member',
    name: base64(name),
  })
  const key = (name: string): PhpMemberName => ({
    kind: 'key',
    name: base64(name),
  })

  // Act
  const labels = [
    member('total'),
    member('\0*\0total'),
    member('\0App\\Cart\0total'),
    member('\0App\\Base\0total'),
    member('\0class@anonymous\0/Users/ann/Cart.php:3$0\0total'),
    member('odd name'),
    { kind: 'index', index: 0 } as const,
    key('tea'),
    key("it's"),
    key('a\nb'),
    // PHP keeps no such text as a key: it is a number, up to the size of one.
    key('9223372036854775807'),
    key('9223372036854775808'),
    key('007'),
    { kind: 'long-key', size: 5_000 } as const,
  ].map((name) => labelOf(name))

  // Assert
  assert.deepEqual(labels, [
    'total',
    'total:protected',
    'total:private',
    'total:App\\Base:private',
    'total:class@anonymous:private',
    "{'odd name'}",
    '[0]',
    "['tea']",
    "['it\\'s']",
    '["a\\nb"]',
    '[9223372036854775807]',
    "['9223372036854775808']",
    "['007']",
    '[key of 5,000 bytes]',
  ])
  assert.deepEqual(
    [
      labelOf(key('sid-hunter2'), 'hunter2'),
      labelOf({ kind: 'index', index: 12345678 }, '12345678'),
      labelOf({ kind: 'index', index: 123456780 }, '12345678'),
    ],
    ["['sid-[masked]']", '[[masked]]', '[123456780]'],
  )
})
