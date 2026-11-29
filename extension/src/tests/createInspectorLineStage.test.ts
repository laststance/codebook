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

// Value: protects=an inspector announcement that arrives while standard error's line is unfinished (another writer left `loading…` without a line feed) is left out with its line end, its help line too, while `loading…` and the text after the announcement come through in order; fails_when=the rest of a line released in part passes through verbatim, so the live debugger's `ws://` address reaches the output; why_new=pass 2 outside voice High: no test wrote an announcement after unfinished text, and the stage passed the rest of such a line through; seam=none; no_claim=which writer printed the unfinished text (the stage sees one channel)
test('an inspector announcement that follows unfinished text is left out with its help line, and that text comes through', () => {
  // Arrange
  const stage = createInspectorLineStage()

  // Act
  const released = [
    stage.write('loading…'),
    stage.write('Debugger listening on ws://127.0.0.1:52817/0f3c-9a1d\n'),
    stage.write(
      'For help, see: https://nodejs.org/learn/getting-started/debugging\n',
    ),
    stage.write(' done\n'),
    stage.end(),
  ]

  // Assert
  assert.deepEqual(released, ['loading…', '', '', ' done\n', ''])
})

// Value: protects=an inspector line after unfinished text is left out also when writes split it (mid-word, between its `\r` and `\n`) or one write carries the unfinished text and the whole announcement, and the text before it is released at once; fails_when=a write releases the start of the address that follows unfinished text, or a line that holds both is judged only from its start; why_new=pass 2 Codex structured P2: recognize the announcement across chunk boundaries after an ordinary prefix; seam=none; no_claim=none beyond protects
test('an inspector line after unfinished text is left out also when writes split it or one write carries both', () => {
  // Arrange
  const splitWrites = createInspectorLineStage()
  const oneWrite = createInspectorLineStage()

  // Act
  const released = {
    splitWrites: [
      splitWrites.write('loading…Debug'),
      splitWrites.write('ger listening on ws://127.0.0.1:52817/0f3c'),
      splitWrites.write('-9a1d\r'),
      splitWrites.write('\n done\n'),
      splitWrites.end(),
    ],
    oneWrite: [
      oneWrite.write(
        'loading…Debugger listening on ws://127.0.0.1:52817/0f3c-9a1d\n done\n',
      ),
      oneWrite.end(),
    ],
  }

  // Assert
  assert.deepEqual(released, {
    splitWrites: ['loading…', '', '', ' done\n', ''],
    oneWrite: ['loading… done\n', ''],
  })
})

// Value: protects=after unfinished text, text that only begins like an inspector line waits for the rest of its line and then comes through whole and in order, and a whole inspector line still held without its line feed at the channel's end is left out while the text before it stays; fails_when=the hold after unfinished text drops or reorders the test's own `Debug…` text, or the end releases a held `Debugger attached.` that followed unfinished text; why_new=pass 2: the stage now holds the end of a line released in part; seam=none; no_claim=none beyond protects
test('after unfinished text, text that only begins like an inspector line comes through whole, and a whole one held at the end is left out', () => {
  // Arrange
  const ownText = createInspectorLineStage()
  const inspectorLineAtEnd = createInspectorLineStage()

  // Act
  const released = {
    ownText: [
      ownText.write('progress: Debug'),
      ownText.write('ging the cache\n'),
      ownText.end(),
    ],
    inspectorLineAtEnd: [
      inspectorLineAtEnd.write('loading…Debugger attached.'),
      inspectorLineAtEnd.end(),
    ],
  }

  // Assert
  assert.deepEqual(released, {
    ownText: ['progress: ', 'Debugging the cache\n', ''],
    inspectorLineAtEnd: ['loading…', ''],
  })
})

// Value: protects=only the inspector's own help lines (Node's two help addresses) are left out, so a test's own `For help, see:` line naming another nodejs.org page comes through whole, also when a write splits it where it still reads like the help line; fails_when=any `For help, see: https://nodejs.org/…` line is dropped, so the terminal, the history and the result tail lose the test's diagnostic; why_new=pass 2 outside voice Medium: the help rule accepted any nodejs.org address; seam=none; no_claim=help addresses of Node releases after 26.13.1
test('a For help line that names another nodejs.org page comes through, while Node’s own help lines are left out', () => {
  // Arrange
  const stage = createInspectorLineStage()

  // Act
  const released = [
    stage.write('For help, see: https://nodejs.org/api/fs.html\n'),
    stage.write('For help, see: https://nodejs.org/'),
    stage.write('api/errors.html\n'),
    stage.write(
      'For help, see: https://nodejs.org/learn/getting-started/debugging\n',
    ),
    stage.write('For help, see: https://nodejs.org/en/docs/inspector\n'),
    stage.end(),
  ]

  // Assert
  assert.deepEqual(released, [
    'For help, see: https://nodejs.org/api/fs.html\n',
    '',
    'For help, see: https://nodejs.org/api/errors.html\n',
    '',
    '',
    '',
  ])
})
