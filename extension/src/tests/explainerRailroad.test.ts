import assert from 'node:assert/strict'
import { test } from 'node:test'

import { outcomeOf } from './utils/explainerOutcomeOf'

/** A rule of the tracks: its name, its grammar, the piece of the line it cites, and what makes it reasoning. */
type Rule = [name: string, is: string, has: string, inferred?: string]

/** Draws tracks beside one line of source, or answers what is refused. */
const tracksBeside = async (
  line: string,
  rules: Rule[],
  samples: Record<string, boolean>,
): Promise<string> => {
  const outcome = await outcomeOf(
    [
      {
        id: 'form',
        kind: 'railroad-diagram',
        title: 'Which texts fit',
        point: 'One form.',
        rules: rules.map(([name, is, has, inferred]) => ({
          ...{ path: 'a.ts', line: 1, name, is, has },
          ...(inferred !== undefined && { inferred }),
        })),
        samples: Object.entries(samples).map(([text, fits]) => ({
          text,
          fits,
        })),
      },
    ],
    { version: 3, sources: { 'a.ts': [line] } },
  )
  if (!outcome.startsWith('<figure'))
    return outcome.split('\n- “form” ').slice(1).join('\n')
  return outcome.includes('Reasoning') ? 'drawn as Reasoning' : 'drawn'
}

/** A line that holds two expressions, as constants beside each other. */
const TWO_FORMS = 'const FIRST = /^a$/, LAST = /^b$/'
const ONLY_A = { a: true, c: false }

// Value: protects=the reader who takes the tracks for the expression a rule cites; fails_when=tracks pass because another expression of the same line takes the same; why_new=review of release 0.2.199; seam=none
test('tracks are compared with the expression a rule cites, and not with another one of its line', async () => {
  // Act
  const outcomes = {
    cited: await tracksBeside(TWO_FORMS, [['form', "'a'", '/^a$/']], ONLY_A),
    other: await tracksBeside(TWO_FORMS, [['form', "'a'", '/^b$/']], ONLY_A),
    byName: await tracksBeside(TWO_FORMS, [['form', "'a'", 'LAST =']], ONLY_A),
    further: await tracksBeside(
      TWO_FORMS,
      [
        ['form', 'part', '/^a$/'],
        ['part', "'a'", '/^b$/'],
      ],
      ONLY_A,
    ),
  }

  // Assert
  assert.deepEqual(outcomes, {
    cited: 'drawn',
    other:
      'rules: the tracks take “a”, but the regular expression on a.ts:1 does not. Correct the rules.',
    byName:
      'rules: the tracks take “a”, but the regular expression on a.ts:1 does not. Correct the rules.',
    further:
      'rules[1].is: the tracks take “a”, but the regular expression on a.ts:1 does not. Correct the rule, or copy into “has” the part of the expression it stands for.',
  })
})

// Value: protects=the chat that has to say which form it means; fails_when=a piece that holds two expressions passes because one of them fits; why_new=review of release 0.2.199; seam=none
test('a rule that cites two expressions has to say which one its tracks show', async () => {
  // Act
  const open = await tracksBeside(
    TWO_FORMS,
    [['form', "'a'", TWO_FORMS]],
    ONLY_A,
  )
  const reasoned = await tracksBeside(
    'const isEither = (one) => /^a$/.test(one) || /^b$/.test(one)',
    [['form', "'a' | 'b'", '/^a$/.test(one) || /^b$/', 'one of the two']],
    { a: true, b: true, c: false },
  )
  const same = await tracksBeside(
    'const isBoth = (one) => /^a$/.test(one) || /^[a]$/.test(one)',
    [['form', "'a'", '/^a$/.test(one) || /^[a]$/']],
    ONLY_A,
  )

  // Assert
  assert.match(
    open,
    /^rules\[0\]\.inferred: is missing\. a\.ts:1 holds 2 regular expressions, and “has” does not say which one the tracks show\./,
  )
  assert.equal(reasoned, 'drawn as Reasoning')
  assert.equal(same, 'drawn')
})

// Value: protects=the reader who types a sign such as 😀, which many expressions count as two; fails_when=tracks that count it as one are said to be proved by such an expression, or a sample with one fits against the source; why_new=review of release 0.2.199; seam=none
test('tracks are no proof of an expression that counts 😀 as two signs, and a sample with one is tried by the expression', async () => {
  // Arrange
  const withPair = { a: true, '😀': true, ab: false }

  // Act
  const outcomes = {
    asOne: await tracksBeside(
      'const ONE = /^.$/u',
      [['form', '.', 'const ONE']],
      withPair,
    ),
    anyNumber: await tracksBeside(
      'const SOME = /^[^,]+$/',
      [['form', '[^,]+', 'const SOME']],
      { a: true, '😀': true, ',': false },
    ),
    asTwo: await tracksBeside('const ONE = /^.$/', [['form', '.', 'ONE =']], {
      a: true,
      ab: false,
    }),
    sample: await tracksBeside(
      'const ONE = /^.$/',
      [['form', '.', 'const ONE', 'one sign of the keyboard']],
      withPair,
    ),
    reasoned: await tracksBeside(
      'const ONE = /^.$/',
      [['form', '.', 'const ONE', 'one sign of the keyboard']],
      { a: true, ab: false },
    ),
  }

  // Assert
  assert.equal(outcomes.asOne, 'drawn')
  assert.equal(outcomes.anyNumber, 'drawn')
  assert.match(
    outcomes.asTwo,
    /^rules\[0\]\.inferred: is missing\. The regular expression on a\.ts:1 counts a sign such as “😀” as two, and the tracks count it as one\./,
  )
  assert.equal(
    outcomes.sample,
    'samples[1].fits: is true, but the regular expression on a.ts:1 does not take “😀”: it counts a sign such as “😀” as two. Correct fits, or take a sample without such a sign.',
  )
  assert.equal(outcomes.reasoned, 'drawn as Reasoning')
})
