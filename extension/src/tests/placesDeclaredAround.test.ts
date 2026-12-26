import assert from 'node:assert/strict'
import { test } from 'node:test'

import { placesDeclaredAround } from '../utils/placesDeclaredAround'

/** Tells for each name of a script whether its first place can declare a variable for the code at `PAUSED`. @example seenAtPause('f((a) => a); PAUSED', ['a']) // => { a: false } */
function seenAtPause(
  script: string,
  names: readonly string[],
): Record<string, boolean> {
  const isAround = placesDeclaredAround(script, script.indexOf('PAUSED'))
  return Object.fromEntries(
    names.map((name) => [name, isAround(script.indexOf(name))]),
  )
}

// Protects from: the value of an outer variable shown for one of an enclosing function that V8 does not list, or a readable value refused because an unrelated function hides the same name.
test('parameters, loops, patterns and a catch count only where the pause stands in what follows them', () => {
  // Arrange
  const script = `function outer({ parameter }) {
    const { taken } = store
    const [first] = list, later = { value }
    for (const ended of list) { work() }
    try { work() } catch (caught) { work() }
    function sibling(own) { work() }
    for (const [current] of list) {
      run((argument) => { PAUSED })
    }
    const after = 1
    run((behind) => { work() })
  }`
  // Act
  const seen = seenAtPause(script, [
    'parameter',
    'taken',
    'first',
    'value',
    'ended',
    'caught',
    'own',
    'current',
    'argument',
    'after',
    'behind',
  ])
  // Assert
  assert.deepEqual(seen, {
    parameter: true,
    taken: true,
    first: true,
    value: false,
    ended: false,
    caught: false,
    own: false,
    current: true,
    argument: true,
    after: true,
    behind: false,
  })
})

// Protects from: an arrow function without braces being overlooked, so its parameter is taken for nobody's while the pause stands in it.
test('the parameter of an arrow function without braces counts for a pause in its value and not behind it', () => {
  // Arrange
  const inside = 'list.map((item) => run(() => { PAUSED })); done()'
  const behind = 'list.map((item) => item.id); run(() => { PAUSED })'
  // Act
  const seen = [seenAtPause(inside, ['item']), seenAtPause(behind, ['item'])]
  // Assert
  assert.deepEqual(seen, [{ item: true }, { item: false }])
})
