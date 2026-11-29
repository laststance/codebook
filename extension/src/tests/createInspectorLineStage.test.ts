import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createInspectorLineStage } from '../utils/createInspectorLineStage'

// Value: protects=an inspector line split anywhere over writes (mid-word, between its `\r` and `\n`) is left out whole, while the lines around it come through in order; fails_when=a write releases the start of the live debugger's address before its line ends, or a split line is judged by a part; why_new=the stage is new (outside voice High: the history held the address); seam=none; no_claim=the capture's wiring of the stage (captureProcessOutput tests)
test('an inspector line split over writes is left out whole, and the lines around it come through in order', () => {
  // Arrange
  const stage = createInspectorLineStage()

  // Act
  const released = [
    stage.write('1 test collected\nDebugger list'),
    stage.write('ening on ws://127.0.0.1:52817/0f3c'),
    stage.write('-9a1d\r'),
    stage.write('\nFor help, see: https://nodejs.org/en/docs/inspector\nDebug'),
    stage.write('ger attached.\nexpect(received).toBe(expected)\n'),
    stage.end(),
  ]

  // Assert
  assert.deepEqual(released, [
    '1 test collected\n',
    '',
    '',
    '',
    'expect(received).toBe(expected)\n',
    '',
  ])
})

// Value: protects=a line that only begins like an inspector line is the program's own and comes through whole and in order, also one that grows past the hold limit without a line feed; fails_when=the stage drops or reorders the test's own `Debugger …` text, or holds an endless line without bound; why_new=the stage is new; seam=none; no_claim=wordings of later Node versions
test('a line that only begins like an inspector line comes through whole, and a long one is not held', () => {
  // Arrange
  const stage = createInspectorLineStage()
  const longWord = 'x'.repeat(1_100)

  // Act
  const released = [
    stage.write('Debugger listening on '),
    stage.write('port 3000 for requests\n'),
    stage.write('Debug'),
    stage.write('ging the cache\n'),
    stage.write(`Debugger listening on ${longWord}`),
    stage.write('\n'),
    stage.end(),
  ]

  // Assert
  assert.deepEqual(released, [
    '',
    'Debugger listening on port 3000 for requests\n',
    '',
    'Debugging the cache\n',
    `Debugger listening on ${longWord}`,
    '\n',
    '',
  ])
})

// Value: protects=at the channel's end a whole inspector line still held without its line feed is left out, while any other held start comes through; fails_when=the end releases a held `Debugger attached.` or address, or drops a test's unfinished `Debug`; why_new=the stage is new; seam=none; no_claim=none beyond protects
test('at the end a held whole inspector line is left out and any other held start comes through', () => {
  // Arrange
  const inspectorLineAtEnd = createInspectorLineStage()
  const ownTextAtEnd = createInspectorLineStage()

  // Act
  const released = [
    inspectorLineAtEnd.write('Debugger attached.'),
    inspectorLineAtEnd.end(),
    ownTextAtEnd.write('Debug'),
    ownTextAtEnd.end(),
  ]

  // Assert
  assert.deepEqual(released, ['', '', '', 'Debug'])
})
