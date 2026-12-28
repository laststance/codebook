import assert from 'node:assert/strict'
import { test } from 'node:test'

import { isHiddenFurther } from '../utils/isHiddenFurther'

/** What a later save may make of an earlier one. */
const HIDDEN: [string, unknown, unknown][] = [
  ['the same text', 'the token of a page', 'the token of a page'],
  [
    'a secret in a text',
    'the token Ob-7 of a page',
    'the token [masked] of a page',
  ],
  [
    'a second secret beside a hidden one',
    '[masked] and then Ob-7',
    '[masked] and then [masked]',
  ],
  ['a text that is a secret as a whole', 'Ob-7', '[masked]'],
  [
    'a text that the mask made too long',
    'Ob-7 and the rest of the text',
    '[masked] and the rest… [truncated]',
  ],
  ['a number', 12_345_678, '[masked]'],
  ['the mark of a type', { type: 'Ob-7' }, '[masked]'],
  [
    'a cited fact',
    { path: 'value:csrf', value: 'Ob-7' },
    { inspectionIndex: 0, redacted: true },
  ],
  [
    'one member of a list',
    { frames: ['store', 'Ob-7'], line: 3 },
    { frames: ['store', '[masked]'], line: 3 },
  ],
  [
    'the line of an object that is written from its members',
    { name: 'form', value: "{csrf: 'Ob…', …}", children: [1], line: 3 },
    { name: 'form', value: '{csrf: [masked], n: 1}', children: [1], line: 3 },
  ],
]
/** What it may never make of it. */
const REWRITTEN: [string, unknown, unknown][] = [
  ['another text', 'the token of a page', 'the token of a form'],
  ['a secret that is shown again', 'the token [masked]', 'the token Ob-7'],
  [
    'other words beside the mask',
    'the token Ob-7 of a page',
    'a token [masked] of a page',
  ],
  [
    'other words behind the mask',
    'the token Ob-7 of a page',
    'the token [masked] of a form',
  ],
  [
    'words in another order',
    'a tea and a cup of Ob-7',
    'a [masked] cup [masked] tea [masked] Ob-7',
  ],
  ['another number', 3, 4],
  ['a missing value', null, '[masked]'],
  ['a whole list', ['store'], '[masked]'],
  ['a whole source', { text: 'code', hash: 'f0' }, '[masked]'],
  ['a missing member', { line: 3, name: 'Ob-7' }, { name: '[masked]' }],
  ['a member of another name', { line: 3 }, { column: 3 }],
  ['a shorter list', ['a', 'b'], ['a']],
  [
    'the text of a variable without members',
    { name: 'title', value: "'Tea'", children: [] },
    { name: 'title', value: "'Cup'", children: [] },
  ],
]

// Value: protects=what the learner saved: a later save may hide a secret in it, and change nothing else; fails_when=a hidden pause is refused, so the study is not saved any more, or a save that words a value anew passes for one that hides; no_claim=which texts are secrets
test('a saved value may be hidden further and not be rewritten', () => {
  // Arrange / Act
  const verdicts = [...HIDDEN, ...REWRITTEN].map(([what, prior, next]) => [
    what,
    isHiddenFurther(prior, next),
  ])
  // Assert
  assert.deepEqual(verdicts, [
    ['the same text', true],
    ['a secret in a text', true],
    ['a second secret beside a hidden one', true],
    ['a text that is a secret as a whole', true],
    ['a text that the mask made too long', true],
    ['a number', true],
    ['the mark of a type', true],
    ['a cited fact', true],
    ['one member of a list', true],
    ['the line of an object that is written from its members', true],
    ['another text', false],
    ['a secret that is shown again', false],
    ['other words beside the mask', false],
    ['other words behind the mask', false],
    ['words in another order', false],
    ['another number', false],
    ['a missing value', false],
    ['a whole list', false],
    ['a whole source', false],
    ['a missing member', false],
    ['a member of another name', false],
    ['a shorter list', false],
    ['the text of a variable without members', false],
  ])
})
