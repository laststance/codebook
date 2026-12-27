import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { PhpCall } from '../phpDebugTypes'
import { placesInPhpTrace } from '../utils/placesInPhpTrace'

/** Calls written as `name:line`. */
const callsOf = (...calls: string[]): PhpCall[] =>
  calls.map((call) => ({
    where: call.slice(0, call.lastIndexOf(':')),
    line: Number(call.slice(call.lastIndexOf(':') + 1)),
  }))

// Value: protects=the learner who reads the arguments of a calling frame; fails_when=a frame is counted by its number alone, so one more call in PHP's list gives it the arguments of its neighbour; no_claim=that PHP names its calls so, which the tests with a real PHP show
test('a frame is found among the calls of PHP by its name, however each of the two writes it', () => {
  // Act
  const places = [
    // PHP also lists the generator that yields from the paused one.
    placesInPhpTrace(
      callsOf('App\\leaf:3', 'App\\Mail->send:9', '{main}:20'),
      callsOf('App\\leaf:5', 'App\\parts:9', 'App\\Mail->send:20'),
      '3.5.3',
    ),
    placesInPhpTrace(
      callsOf(
        'App\\Cart->{closure:/shop/src/Cart.php:12-14}:13',
        'call_user_func:{/shop/src/Cart.php:8}:8',
        '{anonymous-class:/shop/src/a->b.php:3-9}->run:8',
        'App\\Cart->$total::get:4',
        'require:2',
      ),
      callsOf(
        'App\\Cart->{closure:App\\Cart::lines():12}:0',
        'call_user_func:8',
        'class@anonymous\0/shop/src/a->b.php:3$0->run:4',
        'App\\Cart->$total::get:2',
        'require:7',
      ),
      '3.5.3',
    ),
  ]

  // Assert
  assert.deepEqual(places, [
    [0, 2, 3],
    [0, 1, 2, 3, 4],
  ])
})

// Value: protects=the learner from arguments that belong to another call of the same function; fails_when=one of two possible calls is taken because it comes first, or a line that both lists know does not decide; no_claim=how often this happens
test('of two calls of one function the line decides, and where it does not the frame has no place', () => {
  // Arrange
  const stack = callsOf('walk:3', 'walk:11', '{main}:20')

  // Act
  const places = [
    placesInPhpTrace(stack, callsOf('walk:7', 'walk:11', 'walk:20'), '3.5.3'),
    placesInPhpTrace(stack, callsOf('walk:11', 'walk:11', 'walk:20'), '3.5.3'),
    // The lists do not belong together: only the paused call is certain.
    placesInPhpTrace(stack, callsOf('walk:7'), '3.5.3'),
  ]

  // Assert
  assert.deepEqual(places, [
    [0, 2, 3],
    [0, undefined, 3],
    [0, undefined, undefined],
  ])
})

// Value: protects=the frames of a fiber, whose stack ends where it was started, and those above `__call` under the Xdebug of Debian 12 and Ubuntu 24.04; fails_when=a call of the program that started the fiber is taken for one inside of it, or a call that this Xdebug counts twice moves the frames below it; no_claim=the frames below `__call` there, which nobody can tell
test('the stack of a fiber ends at its start, and an older Xdebug tells nothing below __call', () => {
  // Arrange
  const fiber = callsOf('stop:3', 'work:5', '{fiber:10D490040}:6')
  const standIn = callsOf(
    'stop:3',
    'Cart->__call:5',
    'Cart->sum:9',
    'total:9',
    '{main}:12',
  )
  const calls = callsOf('stop:5', 'Cart->__call:9', 'total:12')

  // Act
  const places = {
    fiber: placesInPhpTrace(
      fiber,
      callsOf('stop:5', 'work:0', 'Fiber->start:6', 'work:0', 'Fiber->start:9'),
      '3.5.3',
    ),
    older: placesInPhpTrace(standIn, calls, '3.2.0'),
    newer: placesInPhpTrace(standIn.toSpliced(2, 1), calls, '3.3.0'),
  }

  // Assert
  assert.deepEqual(places, {
    fiber: [0, 1, 2],
    older: [0, 1, undefined, undefined, undefined],
    newer: [0, 1, 2, 3],
  })
})
