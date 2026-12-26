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
    const [first] = list, later = 1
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
    'later',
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
    later: true,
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

// Protects from: the outer variable's value shown for a `var` that lives in the whole function, because the block, loop or pattern that declares it has ended; and a readable outer value refused for a name that did end.
test('a var counts behind the brackets that declare it, and let, const, class and the var of an ended function do not', () => {
  // Arrange
  const script = `function outer() {
    if (a) { var inIf = 1 }
    for (var inHead = 0, second = 1; b; ) { work() }
    for (var inLoop of list) work()
    try { work() } catch { var inCatch = 1 }
    switch (c) { case 1: { var { deep: [inPattern] } = d } }
    if (a) { let ofLet = 1, alsoLet = 2; const { x: ofConst } = d; class OfClass {} }
    for (let ofHead = 0; b; ) { work(ofHead) }
    for (const [ofPattern] of list) { work() }
    try { work() } catch ({ code: ofCaught }) { work() }
    function ended() { if (a) { var ofEnded = 1 } }
    const arrow = (e) => { var ofArrow = e }, method = { run() { var ofMethod = 1 } }
    class Store { static { var ofStatic = 1 } }
    list.map((ofShort) => ofShort.id)
    PAUSED
  }`
  const outlive = ['inIf', 'inHead', 'second', 'inLoop', 'inCatch', 'inPattern']
  const end = [
    'ofLet',
    'alsoLet',
    'ofConst',
    'OfClass',
    'ofHead',
    'ofPattern',
    'ofEnded',
    'ofArrow',
    'ofMethod',
    'ofStatic',
    'ofShort',
  ]
  // Act
  const seen = seenAtPause(script, [...outlive, ...end])
  // Assert
  assert.deepEqual(
    Object.keys(seen).filter((name) => seen[name]),
    outlive,
  )
})

// Protects from: the outer variable's value shown because a loop without braces, or an arrow function without a semicolon, was taken for longer or shorter than it is.
test('a body without braces ends with its statement, an else included', () => {
  // Arrange
  const inElse = 'for (const item of list) if (a) work(); else { PAUSED }'
  const behind = 'for (const item of list) work(item); PAUSED'
  const member = 'list.map((a) => Symbol.for(a, (item) => item)); PAUSED'
  const noSemicolon = `function outer() {
    const pick = (a) => a.id
    if (b) { var item = 1 }
    const c = 1
    PAUSED
  }`
  // Act
  const seen = [inElse, behind, member, noSemicolon].map(
    (script) => seenAtPause(script, ['item']).item,
  )
  // Assert
  assert.deepEqual(seen, [true, false, false, true])
})

// Protects from: a readable outer value refused because a block that ended uses its own variable of the same name.
test('the use of a name ends with the block that declares it, and one that no closed block declares counts', () => {
  // Arrange
  const script = `function outer() {
    work(plain)
    if (a) { work(inBlock) }
    if (a) { const own = 1; { work(own /* use */) } }
    for (const each of list) work(each /* use */);
    if (a) { const text = 1; work(\`<\${text /* use */}>\`) }
    promise.catch(handler)
    PAUSED
  }`
  const isAround = placesDeclaredAround(script, script.indexOf('PAUSED'))
  // Act
  const seen = [
    'plain',
    'inBlock',
    'handler',
    'own /* use',
    'each /* use',
    'text /* use',
  ].map((place) => isAround(script.indexOf(place)))
  // Assert
  assert.deepEqual(seen, [true, true, true, false, false, false])
})
